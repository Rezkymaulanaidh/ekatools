import { type CheckpointDto, newId } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "../schema";

interface CheckpointRow {
  id: string;
  projectId: string;
  taskId: string | null;
  runId: string | null;
  label: string;
  kind: string;
  ref: string;
  metadata: string;
  createdAt: string;
}

function toDto(row: CheckpointRow): CheckpointDto {
  return { ...row };
}

export interface CreateCheckpointInput {
  projectId: string;
  taskId?: string | null;
  runId?: string | null;
  label: string;
  kind?: string;
  ref: string;
  metadata?: string;
}

export async function listCheckpointRecords(
  db: Kysely<Database>,
  projectId: string,
  taskId?: string,
): Promise<CheckpointDto[]> {
  let query = db.selectFrom("checkpoints").selectAll().where("projectId", "=", projectId);
  if (taskId !== undefined) query = query.where("taskId", "=", taskId);
  const rows = await query.orderBy(sql`rowid`, "desc").execute();
  return rows.map((row) => toDto(row as CheckpointRow));
}

export async function getCheckpointById(
  db: Kysely<Database>,
  id: string,
): Promise<CheckpointDto | undefined> {
  const row = await db
    .selectFrom("checkpoints")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? toDto(row as CheckpointRow) : undefined;
}

export async function insertCheckpointRecord(
  db: Kysely<Database>,
  input: CreateCheckpointInput,
): Promise<CheckpointDto> {
  const id = newId("chp");
  const now = new Date().toISOString();
  await db
    .insertInto("checkpoints")
    .values({
      id,
      projectId: input.projectId,
      taskId: input.taskId ?? null,
      runId: input.runId ?? null,
      label: input.label.trim() || "checkpoint",
      kind: input.kind?.trim() || "git-ref",
      ref: input.ref,
      metadata: input.metadata ?? "{}",
      createdAt: now,
    })
    .execute();
  const created = await getCheckpointById(db, id);
  if (!created) throw new Error("Failed to create checkpoint");
  return created;
}
