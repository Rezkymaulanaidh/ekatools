import { EkaError } from "@ekatools/shared";
import type { Kysely } from "kysely";
import type { Database } from "../schema";

export interface ProjectRow {
  id: string;
  name: string;
  rootPath: string;
  baseBranch: string;
  outputLanguage: "en" | "id";
  agentDefault: string;
  modelDefault: string | null;
  budgetTokens: number;
  autoApprove: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type NewProjectRow = Omit<ProjectRow, "createdAt" | "updatedAt" | "archivedAt"> & {
  archivedAt?: string | null;
};

interface ProjectDbRow {
  id: string;
  name: string;
  rootPath: string;
  baseBranch: string;
  outputLanguage: string;
  agentDefault: string;
  modelDefault: string | null;
  budgetTokens: number;
  autoApprove: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function toProjectRow(row: ProjectDbRow): ProjectRow {
  return {
    id: row.id,
    name: row.name,
    rootPath: row.rootPath,
    baseBranch: row.baseBranch,
    outputLanguage: row.outputLanguage === "id" ? "id" : "en",
    agentDefault: row.agentDefault,
    modelDefault: row.modelDefault,
    budgetTokens: Number(row.budgetTokens),
    autoApprove: Boolean(row.autoApprove),
    archivedAt: row.archivedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("UNIQUE constraint failed");
}

export async function insertProject(db: Kysely<Database>, row: NewProjectRow): Promise<ProjectRow> {
  const now = new Date().toISOString();
  try {
    await db
      .insertInto("projects")
      .values({
        id: row.id,
        name: row.name,
        rootPath: row.rootPath,
        baseBranch: row.baseBranch,
        outputLanguage: row.outputLanguage,
        agentDefault: row.agentDefault,
        modelDefault: row.modelDefault,
        budgetTokens: row.budgetTokens,
        autoApprove: row.autoApprove ? 1 : 0,
        archivedAt: row.archivedAt ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .execute();
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new EkaError("CONFLICT_ALREADY_EXISTS", `Project already exists at ${row.rootPath}`, {
        remediation: "Use a different project path or open the existing project.",
        cause: error,
      });
    }
    throw error;
  }
  return { ...row, archivedAt: row.archivedAt ?? null, createdAt: now, updatedAt: now };
}

export async function getProjectById(
  db: Kysely<Database>,
  id: string,
): Promise<ProjectRow | undefined> {
  const row = await db.selectFrom("projects").selectAll().where("id", "=", id).executeTakeFirst();
  return row ? toProjectRow(row) : undefined;
}

export async function getProjectByRootPath(
  db: Kysely<Database>,
  rootPath: string,
): Promise<ProjectRow | undefined> {
  const row = await db
    .selectFrom("projects")
    .selectAll()
    .where("rootPath", "=", rootPath)
    .executeTakeFirst();
  return row ? toProjectRow(row) : undefined;
}

export async function listProjects(
  db: Kysely<Database>,
  opts: { includeArchived?: boolean } = {},
): Promise<ProjectRow[]> {
  let query = db.selectFrom("projects").selectAll();
  if (opts.includeArchived !== true) query = query.where("archivedAt", "is", null);
  const rows = await query.orderBy("createdAt", "asc").orderBy("id", "asc").execute();
  return rows.map(toProjectRow);
}

export async function listArchivedProjects(db: Kysely<Database>): Promise<ProjectRow[]> {
  const rows = await db
    .selectFrom("projects")
    .selectAll()
    .where("archivedAt", "is not", null)
    .orderBy("createdAt", "asc")
    .orderBy("id", "asc")
    .execute();
  return rows.map(toProjectRow);
}

export async function archiveProject(
  db: Kysely<Database>,
  id: string,
): Promise<ProjectRow | undefined> {
  const now = new Date().toISOString();
  const result = await db
    .updateTable("projects")
    .set({ archivedAt: now, updatedAt: now })
    .where("id", "=", id)
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return undefined;
  return getProjectById(db, id);
}

export async function restoreProject(
  db: Kysely<Database>,
  id: string,
): Promise<ProjectRow | undefined> {
  const result = await db
    .updateTable("projects")
    .set({ archivedAt: null, updatedAt: new Date().toISOString() })
    .where("id", "=", id)
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return undefined;
  return getProjectById(db, id);
}

export type UpdateProjectPatch = Partial<
  Pick<
    ProjectRow,
    | "name"
    | "baseBranch"
    | "outputLanguage"
    | "agentDefault"
    | "modelDefault"
    | "budgetTokens"
    | "autoApprove"
  >
>;

export async function updateProject(
  db: Kysely<Database>,
  id: string,
  patch: UpdateProjectPatch,
): Promise<ProjectRow | undefined> {
  const update: {
    name?: string;
    baseBranch?: string;
    outputLanguage?: string;
    agentDefault?: string;
    modelDefault?: string | null;
    budgetTokens?: number;
    autoApprove?: number;
    updatedAt: string;
  } = { updatedAt: new Date().toISOString() };

  if (patch.name !== undefined) update.name = patch.name;
  if (patch.baseBranch !== undefined) update.baseBranch = patch.baseBranch;
  if (patch.outputLanguage !== undefined) update.outputLanguage = patch.outputLanguage;
  if (patch.agentDefault !== undefined) update.agentDefault = patch.agentDefault;
  if (patch.modelDefault !== undefined) update.modelDefault = patch.modelDefault;
  if (patch.budgetTokens !== undefined) update.budgetTokens = patch.budgetTokens;
  if (patch.autoApprove !== undefined) update.autoApprove = patch.autoApprove ? 1 : 0;

  const result = await db
    .updateTable("projects")
    .set(update)
    .where("id", "=", id)
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return undefined;
  return getProjectById(db, id);
}

/** Remove a project from the registry. Files on disk are never touched. */
export async function deleteProject(db: Kysely<Database>, id: string): Promise<boolean> {
  const result = await db.deleteFrom("projects").where("id", "=", id).executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}
