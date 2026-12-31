import { newId, type TaskDto, type TaskStatus } from "@ekatools/shared";
import type { Kysely, Transaction } from "kysely";
import type { Database } from "../schema";

type DbExecutor = Kysely<Database> | Transaction<Database>;

export type ReplaceTaskInput = Omit<
  TaskDto,
  | "projectId"
  | "status"
  | "createdAt"
  | "updatedAt"
  | "branch"
  | "worktreePath"
  | "baseSha"
  | "stale"
> & { status?: TaskStatus };

export type CreateTaskInput = Omit<
  TaskDto,
  | "id"
  | "projectId"
  | "status"
  | "createdAt"
  | "updatedAt"
  | "branch"
  | "worktreePath"
  | "baseSha"
  | "stale"
> & { id?: string };

export type UpdateTaskPatch = Partial<
  Pick<
    TaskDto,
    | "title"
    | "description"
    | "acceptance"
    | "priority"
    | "estimateRuns"
    | "requirementIds"
    | "filesHint"
    | "dependsOn"
    | "status"
    | "stale"
    | "branch"
    | "worktreePath"
    | "baseSha"
    | "risk"
    | "complexity"
  >
>;

interface TaskRow {
  id: string;
  projectId: string;
  title: string;
  description: string;
  acceptance: string;
  status: TaskStatus;
  priority: number;
  estimateRuns: number;
  requirementIds: string;
  filesHint: string;
  branch: string | null;
  worktreePath: string | null;
  baseSha: string | null;
  stale: number;
  risk: "low" | "medium" | "high" | null;
  complexity: "low" | "medium" | "high" | null;
  createdAt: string;
  updatedAt: string;
}

function parseStringArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

async function hydrateTasks(executor: DbExecutor, rows: TaskRow[]): Promise<TaskDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const dependencies = await executor
    .selectFrom("taskDependencies")
    .select(["taskId", "dependsOnId"])
    .where("taskId", "in", ids)
    .execute();

  const dependenciesByTask = new Map<string, string[]>();
  for (const dependency of dependencies) {
    const list = dependenciesByTask.get(dependency.taskId) ?? [];
    list.push(dependency.dependsOnId);
    dependenciesByTask.set(dependency.taskId, list);
  }

  return rows.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    description: row.description,
    acceptance: parseStringArray(row.acceptance),
    status: row.status,
    priority: Number(row.priority),
    estimateRuns: Number(row.estimateRuns),
    requirementIds: parseStringArray(row.requirementIds),
    filesHint: parseStringArray(row.filesHint),
    dependsOn: (dependenciesByTask.get(row.id) ?? []).sort(),
    branch: row.branch,
    worktreePath: row.worktreePath,
    baseSha: row.baseSha,
    stale: Boolean(row.stale),
    risk: row.risk ?? null,
    complexity: row.complexity ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

export async function listTasks(db: Kysely<Database>, projectId: string): Promise<TaskDto[]> {
  const rows = await db
    .selectFrom("tasks")
    .selectAll()
    .where("projectId", "=", projectId)
    .orderBy("id", "asc")
    .execute();
  return hydrateTasks(db, rows);
}

export async function getTaskById(db: Kysely<Database>, id: string): Promise<TaskDto | undefined> {
  const row = await db.selectFrom("tasks").selectAll().where("id", "=", id).executeTakeFirst();
  if (!row) return undefined;
  const [task] = await hydrateTasks(db, [row]);
  return task;
}

export async function replaceTasksForProject(
  db: Kysely<Database>,
  projectId: string,
  tasks: ReplaceTaskInput[],
): Promise<TaskDto[]> {
  const now = new Date().toISOString();

  await db.transaction().execute(async (trx) => {
    const existingRows = await trx
      .selectFrom("tasks")
      .selectAll()
      .where("projectId", "=", projectId)
      .execute();
    const existingById = new Map(existingRows.map((row) => [row.id, row]));
    const incomingIds = new Set(tasks.map((task) => task.id));

    const removedIds = existingRows.filter((row) => !incomingIds.has(row.id)).map((row) => row.id);
    if (removedIds.length > 0) {
      await trx.deleteFrom("tasks").where("id", "in", removedIds).execute();
    }

    if (tasks.length > 0) {
      await trx
        .deleteFrom("taskDependencies")
        .where(
          "taskId",
          "in",
          tasks.map((task) => task.id),
        )
        .execute();
    }

    for (const task of tasks) {
      const existing = existingById.get(task.id);
      const status: TaskStatus = task.status ?? existing?.status ?? "backlog";
      if (existing) {
        await trx
          .updateTable("tasks")
          .set({
            title: task.title,
            description: task.description,
            acceptance: JSON.stringify(task.acceptance),
            status,
            priority: task.priority,
            estimateRuns: task.estimateRuns,
            requirementIds: JSON.stringify(task.requirementIds),
            filesHint: JSON.stringify(task.filesHint),
            stale: 0,
            risk: task.risk !== undefined ? task.risk : (existing?.risk ?? null),
            complexity:
              task.complexity !== undefined ? task.complexity : (existing?.complexity ?? null),
            updatedAt: now,
          })
          .where("id", "=", task.id)
          .execute();
      } else {
        await trx
          .insertInto("tasks")
          .values({
            id: task.id,
            projectId,
            title: task.title,
            description: task.description,
            acceptance: JSON.stringify(task.acceptance),
            status,
            priority: task.priority,
            estimateRuns: task.estimateRuns,
            requirementIds: JSON.stringify(task.requirementIds),
            filesHint: JSON.stringify(task.filesHint),
            branch: null,
            worktreePath: null,
            baseSha: null,
            stale: 0,
            risk: task.risk ?? null,
            complexity: task.complexity ?? null,
            createdAt: now,
            updatedAt: now,
          })
          .execute();
      }
    }

    const dependencies: Array<{ taskId: string; dependsOnId: string }> = [];
    for (const task of tasks) {
      for (const dependency of task.dependsOn) {
        dependencies.push({ taskId: task.id, dependsOnId: dependency });
      }
    }
    if (dependencies.length > 0) {
      await trx.insertInto("taskDependencies").values(dependencies).execute();
    }
  });

  return listTasks(db, projectId);
}

export async function markTasksStale(
  db: Kysely<Database>,
  projectId: string,
  ids: string[] | "all",
): Promise<string[]> {
  const now = new Date().toISOString();

  if (ids === "all") {
    const rows = await db
      .selectFrom("tasks")
      .select("id")
      .where("projectId", "=", projectId)
      .orderBy("id", "asc")
      .execute();
    if (rows.length === 0) return [];
    await db
      .updateTable("tasks")
      .set({ stale: 1, updatedAt: now })
      .where("projectId", "=", projectId)
      .execute();
    return rows.map((row) => row.id);
  }

  if (ids.length === 0) return [];
  const rows = await db
    .selectFrom("tasks")
    .select("id")
    .where("projectId", "=", projectId)
    .where("id", "in", ids)
    .where("status", "!=", "done")
    .orderBy("id", "asc")
    .execute();
  const affected = rows.map((row) => row.id);
  if (affected.length > 0) {
    await db
      .updateTable("tasks")
      .set({ stale: 1, updatedAt: now })
      .where("id", "in", affected)
      .execute();
  }
  return affected;
}

export async function updateTask(
  db: Kysely<Database>,
  id: string,
  patch: UpdateTaskPatch,
): Promise<TaskDto | undefined> {
  const existing = await db
    .selectFrom("tasks")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!existing) return undefined;

  const now = new Date().toISOString();
  await db.transaction().execute(async (trx) => {
    const update: {
      title?: string;
      description?: string;
      acceptance?: string;
      priority?: number;
      estimateRuns?: number;
      requirementIds?: string;
      filesHint?: string;
      status?: TaskStatus;
      stale?: number;
      branch?: string | null;
      worktreePath?: string | null;
      baseSha?: string | null;
      risk?: "low" | "medium" | "high" | null;
      complexity?: "low" | "medium" | "high" | null;
      updatedAt: string;
    } = { updatedAt: now };

    if (patch.title !== undefined) update.title = patch.title;
    if (patch.description !== undefined) update.description = patch.description;
    if (patch.acceptance !== undefined) update.acceptance = JSON.stringify(patch.acceptance);
    if (patch.priority !== undefined) update.priority = patch.priority;
    if (patch.estimateRuns !== undefined) update.estimateRuns = patch.estimateRuns;
    if (patch.requirementIds !== undefined) {
      update.requirementIds = JSON.stringify(patch.requirementIds);
    }
    if (patch.filesHint !== undefined) update.filesHint = JSON.stringify(patch.filesHint);
    if (patch.status !== undefined) update.status = patch.status;
    if (patch.stale !== undefined) update.stale = patch.stale ? 1 : 0;
    if (patch.branch !== undefined) update.branch = patch.branch;
    if (patch.worktreePath !== undefined) update.worktreePath = patch.worktreePath;
    if (patch.baseSha !== undefined) update.baseSha = patch.baseSha;
    if (patch.risk !== undefined) update.risk = patch.risk;
    if (patch.complexity !== undefined) update.complexity = patch.complexity;

    await trx.updateTable("tasks").set(update).where("id", "=", id).execute();

    if (patch.dependsOn !== undefined) {
      await trx.deleteFrom("taskDependencies").where("taskId", "=", id).execute();
      if (patch.dependsOn.length > 0) {
        await trx
          .insertInto("taskDependencies")
          .values(patch.dependsOn.map((dependsOnId) => ({ taskId: id, dependsOnId })))
          .execute();
      }
    }
  });

  return getTaskById(db, id);
}

export async function createTask(
  db: Kysely<Database>,
  projectId: string,
  task: CreateTaskInput,
): Promise<TaskDto> {
  const id = task.id ?? newId("tsk");
  const now = new Date().toISOString();

  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto("tasks")
      .values({
        id,
        projectId,
        title: task.title,
        description: task.description,
        acceptance: JSON.stringify(task.acceptance),
        status: "backlog",
        priority: task.priority,
        estimateRuns: task.estimateRuns,
        requirementIds: JSON.stringify(task.requirementIds),
        filesHint: JSON.stringify(task.filesHint),
        branch: null,
        worktreePath: null,
        baseSha: null,
        stale: 0,
        risk: task.risk ?? null,
        complexity: task.complexity ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .execute();

    if (task.dependsOn.length > 0) {
      await trx
        .insertInto("taskDependencies")
        .values(task.dependsOn.map((dependsOnId) => ({ taskId: id, dependsOnId })))
        .execute();
    }
  });

  const created = await getTaskById(db, id);
  if (!created) throw new Error(`Failed to create task ${id}`);
  return created;
}
