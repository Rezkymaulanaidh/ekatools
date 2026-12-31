import type { TaskDiff } from "@ekatools/shared";
import { EkaError, isSafeRelativePath, newId, type ReviewCommentDto } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { isReviewCommentStale } from "../../review";
import type { Database } from "../schema";

interface ReviewCommentRow {
  id: string;
  taskId: string;
  filePath: string;
  hunkId: string | null;
  line: number | null;
  body: string;
  author: string;
  resolved: number;
  stale: number;
  createdAt: string;
  updatedAt: string;
}

function toDto(row: ReviewCommentRow): ReviewCommentDto {
  return {
    id: row.id,
    taskId: row.taskId,
    filePath: row.filePath,
    hunkId: row.hunkId,
    line: row.line,
    body: row.body,
    author: row.author,
    resolved: row.resolved === 1,
    stale: row.stale === 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export interface CreateReviewCommentInput {
  taskId: string;
  filePath: string;
  hunkId?: string | null;
  line?: number | null;
  body: string;
  author?: string;
  stale?: boolean;
}

export interface ListReviewCommentsOptions {
  includeResolved?: boolean;
}

export interface UpdateReviewCommentPatch {
  body?: string;
  resolved?: boolean;
  stale?: boolean;
}

function validationError(message: string, issues: string[]): never {
  throw new EkaError("VALIDATION_ERROR", message, { details: { issues } });
}

export async function listReviewComments(
  db: Kysely<Database>,
  taskId: string,
  options: ListReviewCommentsOptions = {},
): Promise<ReviewCommentDto[]> {
  let query = db
    .selectFrom("reviewComments")
    .selectAll()
    .where("taskId", "=", taskId)
    .orderBy("createdAt", "asc")
    .orderBy("id", "asc");
  if (options.includeResolved !== true) {
    query = query.where("resolved", "=", 0);
  }
  const rows = await query.execute();
  return rows.map((row) => toDto(row as ReviewCommentRow));
}

export async function getReviewCommentById(
  db: Kysely<Database>,
  id: string,
): Promise<ReviewCommentDto | undefined> {
  const row = await db
    .selectFrom("reviewComments")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? toDto(row as ReviewCommentRow) : undefined;
}

export async function createReviewComment(
  db: Kysely<Database>,
  input: CreateReviewCommentInput,
): Promise<ReviewCommentDto> {
  const filePath = input.filePath.trim();
  if (!isSafeRelativePath(filePath)) {
    validationError("Review comment filePath must be a safe relative path", [
      `filePath: ${input.filePath}`,
    ]);
  }
  const body = input.body.trim();
  if (body.length === 0) {
    validationError("Review comment body cannot be empty", ["body: must not be empty"]);
  }
  const author = input.author?.trim() || "user";
  const id = newId("cmd");
  const now = new Date().toISOString();
  await db
    .insertInto("reviewComments")
    .values({
      id,
      taskId: input.taskId,
      filePath,
      hunkId: input.hunkId ?? null,
      line: input.line ?? null,
      body,
      author,
      resolved: 0,
      stale: input.stale === true ? 1 : 0,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  const created = await getReviewCommentById(db, id);
  if (!created) throw new Error("Failed to create review comment");
  return created;
}

export async function updateReviewComment(
  db: Kysely<Database>,
  id: string,
  patch: UpdateReviewCommentPatch,
): Promise<ReviewCommentDto | undefined> {
  const existing = await getReviewCommentById(db, id);
  if (!existing) return undefined;
  const update: {
    body?: string;
    resolved?: number;
    stale?: number;
    updatedAt: string;
  } = { updatedAt: new Date().toISOString() };
  if (patch.body !== undefined) {
    const body = patch.body.trim();
    if (body.length === 0) {
      validationError("Review comment body cannot be empty", ["body: must not be empty"]);
    }
    update.body = body;
  }
  if (patch.resolved !== undefined) update.resolved = patch.resolved ? 1 : 0;
  if (patch.stale !== undefined) update.stale = patch.stale ? 1 : 0;
  await db.updateTable("reviewComments").set(update).where("id", "=", id).execute();
  return getReviewCommentById(db, id);
}

export async function deleteReviewComment(db: Kysely<Database>, id: string): Promise<boolean> {
  const result = await db.deleteFrom("reviewComments").where("id", "=", id).executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

/**
 * Recompute the persisted stale flag for each saved comment against the current diff.
 * Returns the refreshed comment list.
 */
export async function syncReviewCommentStaleness(
  db: Kysely<Database>,
  taskId: string,
  diff: TaskDiff,
): Promise<ReviewCommentDto[]> {
  const comments = await listReviewComments(db, taskId, { includeResolved: true });
  const now = new Date().toISOString();
  for (const comment of comments) {
    const stale = isReviewCommentStale(diff, comment);
    if (stale !== comment.stale) {
      await db
        .updateTable("reviewComments")
        .set({ stale: stale ? 1 : 0, updatedAt: now })
        .where("id", "=", comment.id)
        .execute();
    }
  }
  return listReviewComments(db, taskId, { includeResolved: true });
}
