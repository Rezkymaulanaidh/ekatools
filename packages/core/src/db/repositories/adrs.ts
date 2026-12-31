import { type AdrDto, type AdrStatus, newId } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "../schema";

interface AdrRow {
  id: string;
  projectId: string;
  title: string;
  status: AdrStatus;
  context: string;
  decision: string;
  consequences: string;
  taskId: string | null;
  createdAt: string;
  updatedAt: string;
}

function toDto(row: AdrRow): AdrDto {
  return { ...row };
}

export interface CreateAdrInput {
  projectId: string;
  title: string;
  status?: AdrStatus;
  context?: string;
  decision: string;
  consequences?: string;
  taskId?: string | null;
}

export async function listAdrs(db: Kysely<Database>, projectId: string): Promise<AdrDto[]> {
  const rows = await db
    .selectFrom("adrs")
    .selectAll()
    .where("projectId", "=", projectId)
    .orderBy(sql`rowid`, "asc")
    .execute();
  return rows.map((row) => toDto(row as AdrRow));
}

export async function getAdrById(db: Kysely<Database>, id: string): Promise<AdrDto | undefined> {
  const row = await db.selectFrom("adrs").selectAll().where("id", "=", id).executeTakeFirst();
  return row ? toDto(row as AdrRow) : undefined;
}

export async function createAdr(db: Kysely<Database>, input: CreateAdrInput): Promise<AdrDto> {
  const id = newId("adr");
  const now = new Date().toISOString();
  await db
    .insertInto("adrs")
    .values({
      id,
      projectId: input.projectId,
      title: input.title.trim(),
      status: input.status ?? "proposed",
      context: input.context ?? "",
      decision: input.decision,
      consequences: input.consequences ?? "",
      taskId: input.taskId ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  const created = await getAdrById(db, id);
  if (!created) throw new Error("Failed to create ADR");
  return created;
}

export async function updateAdrStatus(
  db: Kysely<Database>,
  id: string,
  status: AdrStatus,
): Promise<AdrDto | undefined> {
  await db
    .updateTable("adrs")
    .set({ status, updatedAt: new Date().toISOString() })
    .where("id", "=", id)
    .execute();
  return getAdrById(db, id);
}
