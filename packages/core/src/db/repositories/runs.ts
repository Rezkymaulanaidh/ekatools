import type { RunDto, RunEvent, RunStatus } from "@ekatools/shared";
import { newId } from "@ekatools/shared";
import type { Kysely, Selectable } from "kysely";
import type { Database, RunEventsTable, RunsTable } from "../schema";

export type { RunDto, RunEvent, RunStatus };

export type RunQueueSource = "manual" | "continuous";
export type RunCancelReason = "user" | "continuous_stop";

export interface CreateRunInput {
  taskId: string;
  agent: string;
  model?: string;
  budgetTokens?: number;
  queueSource?: RunQueueSource;
  parentRunId?: string;
  attempt?: number;
  now?: string;
}

export interface UpdateRunPatch {
  status?: RunStatus;
  promptTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  steps?: number;
  exitCode?: number | null;
  error?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  cancelReason?: RunCancelReason | null;
}

export interface RunsFilter {
  taskId?: string;
  status?: RunStatus;
  queueSource?: RunQueueSource;
}

export interface RunExecution {
  runId: string;
  taskId: string;
  agent: string;
  model: string | null;
  budgetTokens: number | null;
  queueSource: RunQueueSource;
  status: RunStatus;
  createdAt: string;
}

function toRunDto(row: Selectable<RunsTable>): RunDto {
  return {
    id: row.id,
    taskId: row.taskId,
    agent: row.agent,
    model: row.model,
    status: row.status,
    attempt: row.attempt,
    parentRunId: row.parentRunId,
    promptTokens: row.promptTokens,
    outputTokens: row.outputTokens,
    costUsd: row.costUsd,
    steps: row.steps,
    exitCode: row.exitCode,
    error: row.error,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
    queueSource: row.queueSource,
    cancelReason: row.cancelReason,
  };
}

function toRunExecution(row: Selectable<RunsTable>): RunExecution {
  return {
    runId: row.id,
    taskId: row.taskId,
    agent: row.agent,
    model: row.model,
    budgetTokens: row.budgetTokens,
    queueSource: row.queueSource,
    status: row.status,
    createdAt: row.createdAt,
  };
}

export async function createRun(db: Kysely<Database>, input: CreateRunInput): Promise<RunDto> {
  const id = newId("run");
  const createdAt = input.now ?? new Date().toISOString();
  await db
    .insertInto("runs")
    .values({
      id,
      taskId: input.taskId,
      agent: input.agent,
      model: input.model ?? null,
      status: "queued",
      budgetTokens: input.budgetTokens ?? null,
      queueSource: input.queueSource ?? "manual",
      parentRunId: input.parentRunId ?? null,
      ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
      createdAt,
    })
    .execute();
  const row = await db
    .selectFrom("runs")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  return toRunDto(row);
}

export async function getRunById(db: Kysely<Database>, id: string): Promise<RunDto | null> {
  const row = await db.selectFrom("runs").selectAll().where("id", "=", id).executeTakeFirst();
  return row ? toRunDto(row) : null;
}

export async function listRuns(db: Kysely<Database>, filter?: RunsFilter): Promise<RunDto[]> {
  let query = db.selectFrom("runs").selectAll();
  if (filter?.taskId !== undefined) {
    query = query.where("taskId", "=", filter.taskId);
  }
  if (filter?.status !== undefined) {
    query = query.where("status", "=", filter.status);
  }
  if (filter?.queueSource !== undefined) {
    query = query.where("queueSource", "=", filter.queueSource);
  }
  const rows = await query.orderBy("createdAt", "asc").orderBy("id", "asc").execute();
  return rows.map(toRunDto);
}

export async function listRunsByTask(db: Kysely<Database>, taskId: string): Promise<RunDto[]> {
  return listRuns(db, { taskId });
}

export async function getRunExecution(
  db: Kysely<Database>,
  runId: string,
): Promise<RunExecution | null> {
  const row = await db.selectFrom("runs").selectAll().where("id", "=", runId).executeTakeFirst();
  return row ? toRunExecution(row) : null;
}

export async function listQueuedRuns(db: Kysely<Database>): Promise<RunExecution[]> {
  const rows = await db
    .selectFrom("runs")
    .selectAll()
    .where("status", "=", "queued")
    .orderBy("createdAt", "asc")
    .orderBy("id", "asc")
    .execute();
  return rows.map(toRunExecution);
}

export async function hasQueuedRunForTask(db: Kysely<Database>, taskId: string): Promise<boolean> {
  const row = await db
    .selectFrom("runs")
    .select("id")
    .where("taskId", "=", taskId)
    .where("status", "=", "queued")
    .executeTakeFirst();
  return row !== undefined;
}

export async function reconcileInterruptedRuns(
  db: Kysely<Database>,
  now: string,
): Promise<{ runIds: string[]; taskIds: string[] }> {
  return db.transaction().execute(async (trx) => {
    const running = await trx
      .selectFrom("runs")
      .select(["id", "taskId"])
      .where("status", "=", "running")
      .orderBy("id", "asc")
      .execute();
    if (running.length === 0) return { runIds: [], taskIds: [] };
    const runIds = running.map((row) => row.id);
    await trx
      .updateTable("runs")
      .set({
        status: "interrupted",
        finishedAt: now,
        error: "Server restarted while run was active",
      })
      .where("id", "in", runIds)
      .execute();
    const candidateTaskIds = [...new Set(running.map((row) => row.taskId))].sort();
    const runningTasks = await trx
      .selectFrom("tasks")
      .select("id")
      .where("id", "in", candidateTaskIds)
      .where("status", "=", "running")
      .orderBy("id", "asc")
      .execute();
    const taskIds = runningTasks.map((row) => row.id);
    if (taskIds.length > 0) {
      await trx
        .updateTable("tasks")
        .set({ status: "failed", updatedAt: now })
        .where("id", "in", taskIds)
        .execute();
    }
    return { runIds, taskIds };
  });
}

export async function updateRunStatus(
  db: Kysely<Database>,
  id: string,
  patch: UpdateRunPatch,
): Promise<RunDto | null> {
  const now = new Date().toISOString();
  await db
    .updateTable("runs")
    .set({
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.promptTokens !== undefined ? { promptTokens: patch.promptTokens } : {}),
      ...(patch.outputTokens !== undefined ? { outputTokens: patch.outputTokens } : {}),
      ...(patch.costUsd !== undefined ? { costUsd: patch.costUsd } : {}),
      ...(patch.steps !== undefined ? { steps: patch.steps } : {}),
      ...(patch.exitCode !== undefined ? { exitCode: patch.exitCode } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(patch.startedAt !== undefined ? { startedAt: patch.startedAt } : {}),
      ...(patch.finishedAt !== undefined ? { finishedAt: patch.finishedAt } : {}),
      ...(patch.cancelReason !== undefined ? { cancelReason: patch.cancelReason } : {}),
    })
    .where("id", "=", id)
    .execute();
  const current = await getRunById(db, id);
  if (current && patch.status !== undefined && current.status !== "queued") {
    // status was already set explicitly; keep timestamps from the patch when given
  }
  if (
    current &&
    patch.startedAt === undefined &&
    current.status !== "queued" &&
    !current.startedAt
  ) {
    await db.updateTable("runs").set({ startedAt: now }).where("id", "=", id).execute();
  }
  if (
    current &&
    patch.finishedAt === undefined &&
    ["succeeded", "failed", "cancelled", "interrupted"].includes(current.status) &&
    !current.finishedAt
  ) {
    await db.updateTable("runs").set({ finishedAt: now }).where("id", "=", id).execute();
  }
  return getRunById(db, id);
}

export async function appendRunEvent(
  db: Kysely<Database>,
  runId: string,
  event: RunEvent,
  now?: string,
): Promise<void> {
  await db
    .insertInto("runEvents")
    .values({
      runId,
      seq: event.seq,
      type: event.type,
      payload: JSON.stringify(event),
      createdAt: now ?? new Date().toISOString(),
    })
    .execute();
}

export interface RunEventDto {
  runId: string;
  seq: number;
  type: string;
  event: RunEvent;
  createdAt: string;
}

function toRunEventDto(row: Selectable<RunEventsTable>): RunEventDto {
  let event: RunEvent;
  try {
    event = JSON.parse(row.payload) as RunEvent;
  } catch {
    throw new Error(`Corrupted run event payload for run ${row.runId} seq ${row.seq}`);
  }
  return {
    runId: row.runId,
    seq: row.seq,
    type: row.type,
    event,
    createdAt: row.createdAt,
  };
}

export async function listRunEvents(
  db: Kysely<Database>,
  runId: string,
  afterSeq?: number,
): Promise<RunEventDto[]> {
  let query = db.selectFrom("runEvents").selectAll().where("runId", "=", runId);
  if (afterSeq !== undefined) {
    query = query.where("seq", ">", afterSeq);
  }
  const rows = await query.orderBy("seq", "asc").execute();
  return rows.map(toRunEventDto);
}
