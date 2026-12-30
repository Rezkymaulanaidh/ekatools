import {
  type ArtifactDto,
  type ArtifactKind,
  type ArtifactVersionMeta,
  newId,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import type { Database } from "../schema";

export interface SaveArtifactVersionInput {
  projectId: string;
  kind: ArtifactKind;
  content: unknown;
  source: "model" | "user" | "import";
  model?: string | null;
  promptHash?: string | null;
}

interface VersionRow {
  id: string;
  artifactId: string;
  version: number;
  source: "model" | "user" | "import";
  model: string | null;
  promptHash: string | null;
  createdAt: string;
}

function toVersionMeta(row: VersionRow): ArtifactVersionMeta {
  return {
    id: row.id,
    artifactId: row.artifactId,
    version: row.version,
    source: row.source,
    model: row.model,
    promptHash: row.promptHash,
    createdAt: row.createdAt,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function getArtifactById(
  db: Kysely<Database>,
  id: string,
): Promise<ArtifactDto | undefined> {
  const row = await db.selectFrom("artifacts").selectAll().where("id", "=", id).executeTakeFirst();
  if (!row) return undefined;

  const version = await db
    .selectFrom("artifactVersions")
    .select("content")
    .where("artifactId", "=", id)
    .where("version", "=", row.currentVersion)
    .executeTakeFirst();

  return {
    id: row.id,
    projectId: row.projectId,
    kind: row.kind,
    currentVersion: Number(row.currentVersion),
    content: version ? JSON.parse(version.content) : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function getArtifactByKind(
  db: Kysely<Database>,
  projectId: string,
  kind: ArtifactKind,
): Promise<ArtifactDto | undefined> {
  const row = await db
    .selectFrom("artifacts")
    .select("id")
    .where("projectId", "=", projectId)
    .where("kind", "=", kind)
    .executeTakeFirst();
  if (!row) return undefined;
  return getArtifactById(db, row.id);
}

export async function listArtifacts(
  db: Kysely<Database>,
  projectId: string,
): Promise<ArtifactDto[]> {
  const rows = await db
    .selectFrom("artifacts")
    .select("id")
    .where("projectId", "=", projectId)
    .orderBy("kind", "asc")
    .execute();

  const artifacts: ArtifactDto[] = [];
  for (const row of rows) {
    const artifact = await getArtifactById(db, row.id);
    if (artifact) artifacts.push(artifact);
  }
  return artifacts;
}

export async function listArtifactVersions(
  db: Kysely<Database>,
  artifactId: string,
): Promise<ArtifactVersionMeta[]> {
  const rows = await db
    .selectFrom("artifactVersions")
    .select(["id", "artifactId", "version", "source", "model", "promptHash", "createdAt"])
    .where("artifactId", "=", artifactId)
    .orderBy("version", "desc")
    .execute();
  return rows.map(toVersionMeta);
}

export async function getArtifactVersion(
  db: Kysely<Database>,
  artifactId: string,
  version: number,
): Promise<{ meta: ArtifactVersionMeta; content: unknown } | undefined> {
  const row = await db
    .selectFrom("artifactVersions")
    .select([
      "id",
      "artifactId",
      "version",
      "content",
      "source",
      "model",
      "promptHash",
      "createdAt",
    ])
    .where("artifactId", "=", artifactId)
    .where("version", "=", version)
    .executeTakeFirst();
  if (!row) return undefined;
  return { meta: toVersionMeta(row), content: JSON.parse(row.content) };
}

export async function saveArtifactVersion(
  db: Kysely<Database>,
  input: SaveArtifactVersionInput,
): Promise<ArtifactDto> {
  return db.transaction().execute(async (trx) => {
    const now = new Date().toISOString();
    const existing = await trx
      .selectFrom("artifacts")
      .selectAll()
      .where("projectId", "=", input.projectId)
      .where("kind", "=", input.kind)
      .executeTakeFirst();

    let artifactId: string;
    let nextVersion: number;
    if (existing) {
      artifactId = existing.id;
      nextVersion = Number(existing.currentVersion) + 1;
    } else {
      artifactId = newId("art");
      nextVersion = 1;
      await trx
        .insertInto("artifacts")
        .values({
          id: artifactId,
          projectId: input.projectId,
          kind: input.kind,
          currentVersion: 0,
          createdAt: now,
          updatedAt: now,
        })
        .execute();
    }

    const storedContent =
      typeof input.content === "string"
        ? input.content
        : { ...(isRecord(input.content) ? input.content : {}), version: nextVersion };

    await trx
      .insertInto("artifactVersions")
      .values({
        id: newId("art"),
        artifactId,
        version: nextVersion,
        content: JSON.stringify(storedContent),
        source: input.source,
        model: input.model ?? null,
        promptHash: input.promptHash ?? null,
        createdAt: now,
      })
      .execute();

    await trx
      .updateTable("artifacts")
      .set({ currentVersion: nextVersion, updatedAt: now })
      .where("id", "=", artifactId)
      .execute();

    return {
      id: artifactId,
      projectId: input.projectId,
      kind: input.kind,
      currentVersion: nextVersion,
      content: storedContent,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  });
}
