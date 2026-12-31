import { type MergeQueueItemDto, type MergeQueueStatus, newId } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "../schema";

interface MergeQueueRow {
  id: string;
  projectId: string;
  taskId: string;
  status: MergeQueueStatus;
  position: number;
  strategy: string;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

function toDto(row: MergeQueueRow): MergeQueueItemDto {
  return { ...row };
}

export async function listMergeQueue(
  db: Kysely<Database>,
  projectId: string,
): Promise<MergeQueueItemDto[]> {
  const rows = await db
    .selectFrom("mergeQueue")
    .selectAll()
    .where("projectId", "=", projectId)
    .orderBy("position", "asc")
    .orderBy(sql`rowid`, "asc")
    .execute();
  return (rows as MergeQueueRow[]).map(toDto);
}

export async function getMergeQueueItem(
  db: Kysely<Database>,
  id: string,
): Promise<MergeQueueItemDto | undefined> {
  const row = await db.selectFrom("mergeQueue").selectAll().where("id", "=", id).executeTakeFirst();
  return row ? toDto(row as MergeQueueRow) : undefined;
}

export interface EnqueueMergeInput {
  projectId: string;
  taskId: string;
  strategy?: string;
  now?: string;
}

export async function enqueueMerge(
  db: Kysely<Database>,
  input: EnqueueMergeInput,
): Promise<MergeQueueItemDto> {
  const existing = await db
    .selectFrom("mergeQueue")
    .selectAll()
    .where("projectId", "=", input.projectId)
    .where("taskId", "=", input.taskId)
    .where("status", "in", ["queued", "running"])
    .executeTakeFirst();
  if (existing) return toDto(existing as MergeQueueRow);

  const now = input.now ?? new Date().toISOString();
  const last = await db
    .selectFrom("mergeQueue")
    .select("position")
    .where("projectId", "=", input.projectId)
    .orderBy("position", "desc")
    .executeTakeFirst();
  const id = newId("mq");
  await db
    .insertInto("mergeQueue")
    .values({
      id,
      projectId: input.projectId,
      taskId: input.taskId,
      status: "queued",
      position: (last?.position ?? 0) + 1,
      strategy: input.strategy ?? "squash",
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      error: null,
    })
    .execute();
  const item = await getMergeQueueItem(db, id);
  if (!item) throw new Error("Failed to enqueue merge");
  return item;
}

export async function nextQueuedMerge(
  db: Kysely<Database>,
  projectId: string,
): Promise<MergeQueueItemDto | undefined> {
  const row = await db
    .selectFrom("mergeQueue")
    .selectAll()
    .where("projectId", "=", projectId)
    .where("status", "=", "queued")
    .orderBy("position", "asc")
    .orderBy(sql`rowid`, "asc")
    .executeTakeFirst();
  return row ? toDto(row as MergeQueueRow) : undefined;
}

export interface UpdateMergeQueuePatch {
  status?: MergeQueueStatus;
  strategy?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  error?: string | null;
  updatedAt?: string;
}

export async function updateMergeQueueItem(
  db: Kysely<Database>,
  id: string,
  patch: UpdateMergeQueuePatch,
): Promise<MergeQueueItemDto | undefined> {
  const update: Record<string, unknown> = {
    updatedAt: patch.updatedAt ?? new Date().toISOString(),
  };
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.strategy !== undefined) update.strategy = patch.strategy;
  if (patch.startedAt !== undefined) update.startedAt = patch.startedAt;
  if (patch.finishedAt !== undefined) update.finishedAt = patch.finishedAt;
  if (patch.error !== undefined) update.error = patch.error;
  await db.updateTable("mergeQueue").set(update).where("id", "=", id).execute();
  return getMergeQueueItem(db, id);
}
