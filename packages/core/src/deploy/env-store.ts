import { randomUUID } from "node:crypto";
import type { Kysely, Selectable } from "kysely";
import type { Database, EnvVarsTable } from "../db/schema";
import { decryptSecret, encryptSecret, loadOrCreateMachineKey, maskValue } from "./secrets";

export interface EnvVarRecord {
  id: string;
  projectId: string;
  key: string;
  provider: string | null;
  environment: string | null;
  maskedValue: string;
  createdAt: string;
  updatedAt: string;
}
export interface SetEnvVarInput {
  projectId: string;
  key: string;
  value: string;
  provider?: string;
  environment?: string;
}
export interface EnvVarFilter {
  provider?: string;
  environment?: string;
}
export interface EnvStoreOptions {
  /** Overrides `~` when locating the machine key (tests). */
  homeDir?: string;
}

function toRecord(row: Selectable<EnvVarsTable>, plaintext: string): EnvVarRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    key: row.key,
    provider: row.provider,
    environment: row.environment,
    maskedValue: maskValue(plaintext),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function findRow(
  db: Kysely<Database>,
  input: { projectId: string; key: string; provider: string | null; environment: string | null },
): Promise<Selectable<EnvVarsTable> | undefined> {
  let query = db
    .selectFrom("envVars")
    .selectAll()
    .where("projectId", "=", input.projectId)
    .where("key", "=", input.key);
  query =
    input.provider === null
      ? query.where("provider", "is", null)
      : query.where("provider", "=", input.provider);
  query =
    input.environment === null
      ? query.where("environment", "is", null)
      : query.where("environment", "=", input.environment);
  return query.executeTakeFirst();
}

async function listRows(
  db: Kysely<Database>,
  projectId: string,
  filter?: EnvVarFilter,
): Promise<Selectable<EnvVarsTable>[]> {
  let query = db.selectFrom("envVars").selectAll().where("projectId", "=", projectId);
  if (filter?.provider !== undefined) {
    query = query.where("provider", "=", filter.provider);
  }
  if (filter?.environment !== undefined) {
    query = query.where("environment", "=", filter.environment);
  }
  return query.orderBy("key", "asc").orderBy("id", "asc").execute();
}

/**
 * Upsert an env var scoped by projectId + key + provider + environment
 * (§21.4). The value is encrypted at rest; plaintext never reaches the
 * database or the returned record. NULL scopes are matched explicitly because
 * SQLite treats NULLs as distinct in UNIQUE constraints.
 */
export async function setEnvVar(
  db: Kysely<Database>,
  input: SetEnvVarInput,
  opts?: EnvStoreOptions,
): Promise<EnvVarRecord> {
  const key = input.key.trim();
  if (key.length === 0) {
    throw new Error("Env var key must not be empty");
  }
  const valueEnc = encryptSecret(input.value, loadOrCreateMachineKey(opts));
  const now = new Date().toISOString();
  const provider = input.provider ?? null;
  const environment = input.environment ?? null;
  const existing = await findRow(db, { projectId: input.projectId, key, provider, environment });
  if (existing !== undefined) {
    await db
      .updateTable("envVars")
      .set({ valueEnc, updatedAt: now })
      .where("id", "=", existing.id)
      .execute();
    return toRecord({ ...existing, valueEnc, updatedAt: now }, input.value);
  }
  const row: Selectable<EnvVarsTable> = {
    id: `env_${randomUUID()}`,
    projectId: input.projectId,
    key,
    valueEnc,
    scope: "deploy",
    provider,
    environment,
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("envVars").values(row).execute();
  return toRecord(row, input.value);
}

/** List env vars for a project, optionally scoped. Returns masked values only. */
export async function listEnvVars(
  db: Kysely<Database>,
  projectId: string,
  filter?: EnvVarFilter,
  opts?: EnvStoreOptions,
): Promise<EnvVarRecord[]> {
  const rows = await listRows(db, projectId, filter);
  if (rows.length === 0) return [];
  const machineKey = loadOrCreateMachineKey(opts);
  return rows.map((row) => toRecord(row, decryptSecret(row.valueEnc, machineKey)));
}

/**
 * Decrypt stored env values for deploy-time injection. Internal: the caller
 * must never log or persist the returned plaintext.
 */
export async function getEnvValues(
  db: Kysely<Database>,
  filter: EnvVarFilter & { projectId: string },
  opts?: EnvStoreOptions,
): Promise<Record<string, string>> {
  const rows = await listRows(db, filter.projectId, filter);
  if (rows.length === 0) return {};
  const machineKey = loadOrCreateMachineKey(opts);
  // Later rows win: a value scoped to a provider and/or environment overrides
  // the project-wide default with the same key. A deploy always filters by
  // provider + environment, so only exact-scope rows are injected there.
  const specificity = (row: Selectable<EnvVarsTable>): number =>
    Number(row.provider !== null) + Number(row.environment !== null);
  const ordered = [...rows].sort((left, right) => specificity(left) - specificity(right));
  const values: Record<string, string> = {};
  for (const row of ordered) {
    values[row.key] = decryptSecret(row.valueEnc, machineKey);
  }
  return values;
}

/** Delete an env var by id; returns false when it did not exist. */
export async function deleteEnvVar(db: Kysely<Database>, id: string): Promise<boolean> {
  const result = await db.deleteFrom("envVars").where("id", "=", id).executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

/** `.env.example` content: one `KEY=` line per distinct key, no values. */
export async function generateEnvExample(db: Kysely<Database>, projectId: string): Promise<string> {
  const rows = await db
    .selectFrom("envVars")
    .select("key")
    .where("projectId", "=", projectId)
    .orderBy("key", "asc")
    .execute();
  const keys = [...new Set(rows.map((row) => row.key))];
  if (keys.length === 0) return "";
  return `${keys.map((key) => `${key}=`).join("\n")}\n`;
}

/** Required keys that are absent or empty from the resolved values. */
export function requiredEnvMissing(
  _projectId: string,
  requiredKeys: readonly string[],
  values: Record<string, string>,
): string[] {
  return requiredKeys.filter((key) => (values[key] ?? "").length === 0);
}
