import { EkaError, type TaskLockDto } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "../schema";

interface TaskLockRow {
  taskId: string;
  owner: string;
  runId: string | null;
  acquiredAt: string;
  expiresAt: string;
}

function toTaskLockDto(row: TaskLockRow): TaskLockDto {
  return { ...row };
}

export function listTaskLocks(db: Kysely<Database>): Promise<TaskLockDto[]> {
  return db
    .selectFrom("taskLocks")
    .selectAll()
    .orderBy(sql`rowid`, "asc")
    .execute()
    .then((rows) => (rows as TaskLockRow[]).map(toTaskLockDto));
}

export async function getTaskLock(
  db: Kysely<Database>,
  taskId: string,
): Promise<TaskLockDto | undefined> {
  const row = await db
    .selectFrom("taskLocks")
    .selectAll()
    .where("taskId", "=", taskId)
    .executeTakeFirst();
  return row ? toTaskLockDto(row as TaskLockRow) : undefined;
}

export interface AcquireTaskLockInput {
  taskId: string;
  owner: string;
  runId?: string | null;
  ttlMinutes?: number;
  now?: Date;
}

export async function acquireTaskLock(
  db: Kysely<Database>,
  input: AcquireTaskLockInput,
): Promise<TaskLockDto> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const ttlMs = (input.ttlMinutes ?? 120) * 60_000;
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  const existing = await getTaskLock(db, input.taskId);
  if (
    existing &&
    existing.owner !== input.owner &&
    Date.parse(existing.expiresAt) > now.getTime()
  ) {
    throw new EkaError(
      "CONFLICT_TASK_LOCKED",
      `Task ${input.taskId} is locked by ${existing.owner} until ${existing.expiresAt}`,
      {
        details: { taskId: input.taskId, owner: existing.owner, expiresAt: existing.expiresAt },
        remediation:
          "Wait for the active run to finish, release the lock after verifying it is stale, or retry later.",
      },
    );
  }

  await db.transaction().execute(async (trx) => {
    await trx.deleteFrom("taskLocks").where("taskId", "=", input.taskId).execute();
    await trx
      .insertInto("taskLocks")
      .values({
        taskId: input.taskId,
        owner: input.owner,
        runId: input.runId ?? null,
        acquiredAt: nowIso,
        expiresAt,
      })
      .execute();
  });
  const lock = await getTaskLock(db, input.taskId);
  if (!lock) throw new Error("Failed to acquire task lock");
  return lock;
}

export async function releaseTaskLock(
  db: Kysely<Database>,
  taskId: string,
  owner?: string,
): Promise<boolean> {
  let query = db.deleteFrom("taskLocks").where("taskId", "=", taskId);
  if (owner !== undefined) query = query.where("owner", "=", owner);
  const result = await query.executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

export async function releaseExpiredLocks(
  db: Kysely<Database>,
  now: Date = new Date(),
): Promise<number> {
  const result = await db
    .deleteFrom("taskLocks")
    .where("expiresAt", "<=", now.toISOString())
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}
