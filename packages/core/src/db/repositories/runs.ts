import type { RunDto, RunEvent, RunStatus } from "@ekatools/shared";
import { newId } from "@ekatools/shared";
import type { Kysely, Selectable } from "kysely";
import type { Database, RunEventsTable, RunsTable } from "../schema";

export type { RunDto, RunEvent, RunStatus };

export interface CreateRunInput {
  taskId: string;
  agent: string;
  model?: string;
  budgetTokens?: number;
  parentRunId?: string;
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
}

export interface RunsFilter {
  taskId?: string;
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
    queueSource: "manual",
    cancelReason: null,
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
      parentRunId: input.parentRunId ?? null,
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
  const rows = await query.orderBy("createdAt", "asc").orderBy("id", "asc").execute();
  return rows.map(toRunDto);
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
