import type { TaskBoard, TaskBoardItem, TaskDto, TaskStatus } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { recordAuditEvent } from "../db/repositories/audit";
import { listTasks, updateTask } from "../db/repositories/tasks";
import { getVerificationSummaries } from "../db/repositories/verification";
import type { Database } from "../db/schema";

function emptyCounts(): Record<TaskStatus, number> {
  return {
    backlog: 0,
    ready: 0,
    running: 0,
    review: 0,
    changes: 0,
    done: 0,
    blocked: 0,
    failed: 0,
    cancelled: 0,
  };
}

function blockingDependencies(
  task: TaskDto,
  byId: Map<string, TaskDto>,
): Array<{ id: string; title: string; status: TaskStatus }> {
  const blocking: Array<{ id: string; title: string; status: TaskStatus }> = [];
  for (const dependencyId of task.dependsOn) {
    const dependency = byId.get(dependencyId);
    if (!dependency) {
      blocking.push({ id: dependencyId, title: dependencyId, status: "blocked" });
    } else if (dependency.status !== "done") {
      blocking.push({ id: dependency.id, title: dependency.title, status: dependency.status });
    }
  }
  return blocking;
}

function deriveBoardStatus(task: TaskDto, blocked: boolean): TaskStatus {
  if (task.status === "backlog") return blocked ? "blocked" : "ready";
  if (task.status === "ready" && blocked) return "blocked";
  return task.status;
}

export async function buildTaskBoard(db: Kysely<Database>, projectId: string): Promise<TaskBoard> {
  const tasks = await listTasks(db, projectId);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const verificationSummaries = await getVerificationSummaries(db, projectId);
  const counts = emptyCounts();
  const items: TaskBoardItem[] = [];

  for (const task of tasks) {
    const blockedBy = blockingDependencies(task, byId);
    const boardStatus = deriveBoardStatus(task, blockedBy.length > 0);
    counts[boardStatus] += 1;
    items.push({
      ...task,
      boardStatus,
      blockedBy,
      verification: verificationSummaries[task.id] ?? null,
    });
  }

  const total = items.length;
  const done = counts.done;
  return {
    projectId,
    counts,
    progress: {
      done,
      total,
      percent: total === 0 ? 0 : Math.floor((done / total) * 100),
    },
    tasks: items,
  };
}

export async function promoteReadyTasks(
  db: Kysely<Database>,
  projectId: string,
): Promise<string[]> {
  const tasks = await listTasks(db, projectId);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const promoted: string[] = [];
  for (const task of tasks) {
    if (task.status !== "backlog") continue;
    const blocked = task.dependsOn.some((dependencyId) => {
      const dependency = byId.get(dependencyId);
      return dependency?.status !== "done";
    });
    if (blocked) continue;
    const updated = await updateTask(db, task.id, { status: "ready" });
    if (!updated) continue;
    await recordAuditEvent(db, {
      projectId,
      taskId: task.id,
      type: "task.status_changed",
      payload: {
        taskId: task.id,
        from: "backlog",
        to: "ready",
        reason: "dependencies_satisfied",
      },
    });
    promoted.push(task.id);
  }
  return promoted;
}
