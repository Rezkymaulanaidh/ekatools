import {
  newId,
  type TaskCheckDto,
  type TaskCheckStatus,
  type TaskDto,
  type TaskVerificationSummary,
  type VerificationEvidenceDto,
  type VerificationRunDto,
  type VerificationRunStatus,
  type VerificationStatus,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "../schema";

interface VerificationRunRow {
  id: string;
  projectId: string;
  taskId: string;
  runId: string | null;
  status: VerificationRunStatus;
  coverage: string | null;
  changedFilesCount: number;
  additions: number;
  deletions: number;
  summary: string;
  createdAt: string;
}

interface VerificationEvidenceRow {
  id: string;
  projectId: string;
  taskId: string;
  runId: string | null;
  verificationRunId: string | null;
  kind: string;
  command: string | null;
  status: VerificationStatus;
  exitCode: number | null;
  durationMs: number | null;
  summary: string;
  output: string;
  createdAt: string;
}

interface TaskCheckRow {
  id: string;
  taskId: string;
  requirementId: string | null;
  criterion: string;
  checkKind: string;
  command: string | null;
  status: TaskCheckStatus;
  lastEvidenceId: string | null;
  createdAt: string;
  updatedAt: string;
}

function toRunDto(row: VerificationRunRow): VerificationRunDto {
  let coverage: unknown | null = null;
  if (row.coverage !== null) {
    try {
      coverage = JSON.parse(row.coverage);
    } catch {
      coverage = row.coverage;
    }
  }
  return {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId,
    runId: row.runId,
    status: row.status,
    coverage,
    changedFilesCount: row.changedFilesCount,
    additions: row.additions,
    deletions: row.deletions,
    summary: row.summary,
    createdAt: row.createdAt,
  };
}

function toEvidenceDto(row: VerificationEvidenceRow): VerificationEvidenceDto {
  return { ...row };
}

function toTaskCheckDto(row: TaskCheckRow): TaskCheckDto {
  return { ...row };
}

export interface CreateVerificationRunInput {
  projectId: string;
  taskId: string;
  runId?: string | null;
  status?: VerificationRunStatus;
  coverage?: unknown;
  changedFilesCount?: number;
  additions?: number;
  deletions?: number;
  summary?: string;
  createdAt?: string;
}

export async function createVerificationRun(
  db: Kysely<Database>,
  input: CreateVerificationRunInput,
): Promise<VerificationRunDto> {
  const id = newId("ver");
  const coverage =
    input.coverage === undefined || input.coverage === null ? null : JSON.stringify(input.coverage);
  const createdAt = input.createdAt ?? new Date().toISOString();
  await db
    .insertInto("verificationRuns")
    .values({
      id,
      projectId: input.projectId,
      taskId: input.taskId,
      runId: input.runId ?? null,
      status: input.status ?? "pending",
      coverage,
      changedFilesCount: input.changedFilesCount ?? 0,
      additions: input.additions ?? 0,
      deletions: input.deletions ?? 0,
      summary: input.summary ?? "",
      createdAt,
    })
    .execute();
  const run = await getVerificationRunById(db, id);
  if (!run) throw new Error("Failed to create verification run");
  return run;
}

export async function getVerificationRunById(
  db: Kysely<Database>,
  id: string,
): Promise<VerificationRunDto | undefined> {
  const row = await db
    .selectFrom("verificationRuns")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? toRunDto(row as VerificationRunRow) : undefined;
}

export interface UpdateVerificationRunPatch {
  status?: VerificationRunStatus;
  coverage?: unknown;
  changedFilesCount?: number;
  additions?: number;
  deletions?: number;
  summary?: string;
}

export async function updateVerificationRun(
  db: Kysely<Database>,
  id: string,
  patch: UpdateVerificationRunPatch,
): Promise<VerificationRunDto | undefined> {
  const update: Record<string, unknown> = {};
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.coverage !== undefined) {
    update.coverage = patch.coverage === null ? null : JSON.stringify(patch.coverage);
  }
  if (patch.changedFilesCount !== undefined) update.changedFilesCount = patch.changedFilesCount;
  if (patch.additions !== undefined) update.additions = patch.additions;
  if (patch.deletions !== undefined) update.deletions = patch.deletions;
  if (patch.summary !== undefined) update.summary = patch.summary;
  if (Object.keys(update).length > 0) {
    await db.updateTable("verificationRuns").set(update).where("id", "=", id).execute();
  }
  return getVerificationRunById(db, id);
}

export async function listVerificationRunsForTask(
  db: Kysely<Database>,
  taskId: string,
  limit = 20,
): Promise<VerificationRunDto[]> {
  const rows = await db
    .selectFrom("verificationRuns")
    .selectAll()
    .where("taskId", "=", taskId)
    .orderBy(sql`rowid`, "desc")
    .limit(limit)
    .execute();
  return rows.map((row) => toRunDto(row as VerificationRunRow));
}

export async function getLatestVerificationRun(
  db: Kysely<Database>,
  taskId: string,
): Promise<VerificationRunDto | undefined> {
  const row = await db
    .selectFrom("verificationRuns")
    .selectAll()
    .where("taskId", "=", taskId)
    .orderBy(sql`rowid`, "desc")
    .executeTakeFirst();
  return row ? toRunDto(row as VerificationRunRow) : undefined;
}

export interface InsertVerificationEvidenceInput {
  id?: string;
  projectId: string;
  taskId: string;
  runId?: string | null;
  verificationRunId?: string | null;
  kind: string;
  command?: string | null;
  status: VerificationStatus;
  exitCode?: number | null;
  durationMs?: number | null;
  summary?: string;
  output?: string;
  createdAt?: string;
}

export async function insertVerificationEvidence(
  db: Kysely<Database>,
  input: InsertVerificationEvidenceInput,
): Promise<VerificationEvidenceDto> {
  const id = input.id ?? newId("evd");
  const createdAt = input.createdAt ?? new Date().toISOString();
  await db
    .insertInto("verificationEvidence")
    .values({
      id,
      projectId: input.projectId,
      taskId: input.taskId,
      runId: input.runId ?? null,
      verificationRunId: input.verificationRunId ?? null,
      kind: input.kind,
      command: input.command ?? null,
      status: input.status,
      exitCode: input.exitCode ?? null,
      durationMs: input.durationMs ?? null,
      summary: input.summary ?? "",
      output: input.output ?? "",
      createdAt,
    })
    .execute();
  const evidence = await db
    .selectFrom("verificationEvidence")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!evidence) throw new Error("Failed to insert verification evidence");
  return toEvidenceDto(evidence as VerificationEvidenceRow);
}

export async function listVerificationEvidenceByRun(
  db: Kysely<Database>,
  verificationRunId: string,
): Promise<VerificationEvidenceDto[]> {
  const rows = await db
    .selectFrom("verificationEvidence")
    .selectAll()
    .where("verificationRunId", "=", verificationRunId)
    .orderBy(sql`rowid`, "asc")
    .execute();
  return rows.map((row) => toEvidenceDto(row as VerificationEvidenceRow));
}

export async function listVerificationEvidenceForTask(
  db: Kysely<Database>,
  taskId: string,
  limit = 50,
): Promise<VerificationEvidenceDto[]> {
  const rows = await db
    .selectFrom("verificationEvidence")
    .selectAll()
    .where("taskId", "=", taskId)
    .orderBy(sql`rowid`, "desc")
    .limit(limit)
    .execute();
  return rows.map((row) => toEvidenceDto(row as VerificationEvidenceRow));
}

export async function listTaskChecks(
  db: Kysely<Database>,
  taskId: string,
): Promise<TaskCheckDto[]> {
  const rows = await db
    .selectFrom("taskChecks")
    .selectAll()
    .where("taskId", "=", taskId)
    .orderBy(sql`rowid`, "asc")
    .execute();
  return rows.map((row) => toTaskCheckDto(row as TaskCheckRow));
}

export async function syncTaskChecks(
  db: Kysely<Database>,
  task: TaskDto,
  now: Date = new Date(),
): Promise<TaskCheckDto[]> {
  const existing = await listTaskChecks(db, task.id);
  const existingByCriterion = new Map(existing.map((check) => [check.criterion, check]));
  const wanted = new Set(task.acceptance);
  const timestamp = now.toISOString();
  for (const check of existing) {
    if (!wanted.has(check.criterion)) {
      await db.deleteFrom("taskChecks").where("id", "=", check.id).execute();
    }
  }
  for (const [index, criterion] of task.acceptance.entries()) {
    if (existingByCriterion.has(criterion)) continue;
    const requirementId = task.requirementIds[index] ?? task.requirementIds[0] ?? null;
    await db
      .insertInto("taskChecks")
      .values({
        id: newId("chk"),
        taskId: task.id,
        requirementId,
        criterion,
        checkKind: "manual",
        command: null,
        status: "pending",
        lastEvidenceId: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .execute();
  }
  return listTaskChecks(db, task.id);
}

export interface UpdateTaskCheckPatch {
  requirementId?: string | null;
  checkKind?: string;
  command?: string | null;
  status?: TaskCheckStatus;
  lastEvidenceId?: string | null;
}

export async function updateTaskCheck(
  db: Kysely<Database>,
  id: string,
  patch: UpdateTaskCheckPatch,
): Promise<TaskCheckDto | undefined> {
  const update: Record<string, unknown> = { updatedAt: new Date().toISOString() };
  if (patch.requirementId !== undefined) update.requirementId = patch.requirementId;
  if (patch.checkKind !== undefined) update.checkKind = patch.checkKind;
  if (patch.command !== undefined) update.command = patch.command;
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.lastEvidenceId !== undefined) update.lastEvidenceId = patch.lastEvidenceId;
  await db.updateTable("taskChecks").set(update).where("id", "=", id).execute();
  const row = await db.selectFrom("taskChecks").selectAll().where("id", "=", id).executeTakeFirst();
  return row ? toTaskCheckDto(row as TaskCheckRow) : undefined;
}

export async function getVerificationSummaries(
  db: Kysely<Database>,
  projectId: string,
): Promise<Record<string, TaskVerificationSummary>> {
  const runs = await db
    .selectFrom("verificationRuns")
    .selectAll()
    .where("projectId", "=", projectId)
    .orderBy(sql`rowid`, "asc")
    .execute();
  const latestByTask = new Map<string, VerificationRunRow>();
  for (const row of runs) {
    latestByTask.set(row.taskId, row as VerificationRunRow);
  }
  if (latestByTask.size === 0) return {};
  const runIds = [...latestByTask.values()].map((row) => row.id);
  const evidence = await db
    .selectFrom("verificationEvidence")
    .select(["verificationRunId", "status"])
    .where("verificationRunId", "in", runIds)
    .execute();
  const counts = new Map<string, { passed: number; failed: number; total: number }>();
  for (const item of evidence) {
    if (!item.verificationRunId) continue;
    const entry = counts.get(item.verificationRunId) ?? { passed: 0, failed: 0, total: 0 };
    entry.total += 1;
    if (item.status === "passed") entry.passed += 1;
    else entry.failed += 1;
    counts.set(item.verificationRunId, entry);
  }
  const summaries: Record<string, TaskVerificationSummary> = {};
  for (const [taskId, row] of latestByTask) {
    const entry = counts.get(row.id) ?? { passed: 0, failed: 0, total: 0 };
    summaries[taskId] = {
      runId: row.id,
      status: row.status,
      passed: entry.passed,
      failed: entry.failed,
      total: entry.total,
      dodOk: row.status === "passed",
      updatedAt: row.createdAt,
    };
  }
  return summaries;
}
