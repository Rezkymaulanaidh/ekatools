import { EkaError, type TaskArtifact } from "@ekatools/shared";

export interface TaskGraphIssue {
  code:
    | "duplicate_id"
    | "unknown_dependency"
    | "self_dependency"
    | "cycle"
    | "unknown_requirement"
    | "uncovered_requirement";
  message: string;
  taskId?: string;
  requirementId?: string;
}

function findCycles(tasks: TaskArtifact[], ids: ReadonlySet<string>): string[][] {
  const sortedIds = [...ids].sort();
  const adjacency = new Map<string, string[]>();
  const seenTask = new Set<string>();
  for (const id of sortedIds) adjacency.set(id, []);
  for (const task of tasks) {
    if (seenTask.has(task.id)) continue;
    seenTask.add(task.id);
    const list = adjacency.get(task.id);
    if (!list) continue;
    for (const dependency of task.dependsOn) {
      if (dependency !== task.id && ids.has(dependency)) list.push(dependency);
    }
    list.sort();
  }

  const color = new Map<string, number>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const cycleKeys = new Set<string>();

  const visit = (id: string): void => {
    color.set(id, 1);
    stack.push(id);
    for (const dependency of adjacency.get(id) ?? []) {
      const dependencyColor = color.get(dependency) ?? 0;
      if (dependencyColor === 0) {
        visit(dependency);
      } else if (dependencyColor === 1) {
        const startIndex = stack.indexOf(dependency);
        if (startIndex !== -1) {
          const cycle = [...stack.slice(startIndex), dependency];
          const body = cycle.slice(0, -1);
          let minIndex = 0;
          for (let index = 1; index < body.length; index += 1) {
            if ((body[index] ?? "") < (body[minIndex] ?? "")) minIndex = index;
          }
          const canonical = [...body.slice(minIndex), ...body.slice(0, minIndex)].join("->");
          if (!cycleKeys.has(canonical)) {
            cycleKeys.add(canonical);
            cycles.push(cycle);
          }
        }
      }
    }
    stack.pop();
    color.set(id, 2);
  };

  for (const id of sortedIds) {
    if ((color.get(id) ?? 0) === 0) visit(id);
  }
  return cycles;
}

export function validateTaskGraph(
  tasks: TaskArtifact[],
  requirementIds: string[],
): TaskGraphIssue[] {
  const issues: TaskGraphIssue[] = [];
  const ids = new Set<string>();
  const reportedDuplicates = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id) && !reportedDuplicates.has(task.id)) {
      reportedDuplicates.add(task.id);
      issues.push({
        code: "duplicate_id",
        message: `Duplicate task id: ${task.id}`,
        taskId: task.id,
      });
    }
    ids.add(task.id);
  }

  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.id) {
        issues.push({
          code: "self_dependency",
          message: `Task ${task.id} cannot depend on itself`,
          taskId: task.id,
        });
      } else if (!ids.has(dependency)) {
        issues.push({
          code: "unknown_dependency",
          message: `Task ${task.id} depends on unknown task ${dependency}`,
          taskId: task.id,
        });
      }
    }
  }

  for (const cycle of findCycles(tasks, ids)) {
    issues.push({
      code: "cycle",
      message: `Cycle detected: ${cycle.join(" -> ")}`,
      taskId: cycle[0],
    });
  }

  const knownRequirements = new Set(requirementIds);
  const coveredRequirements = new Set<string>();
  const reportedUnknownRequirements = new Set<string>();
  for (const task of tasks) {
    for (const requirementId of task.requirementIds) {
      coveredRequirements.add(requirementId);
      if (!knownRequirements.has(requirementId)) {
        const key = `${task.id}:${requirementId}`;
        if (!reportedUnknownRequirements.has(key)) {
          reportedUnknownRequirements.add(key);
          issues.push({
            code: "unknown_requirement",
            message: `Task ${task.id} references unknown requirement ${requirementId}`,
            taskId: task.id,
            requirementId,
          });
        }
      }
    }
  }

  for (const requirementId of requirementIds) {
    if (!coveredRequirements.has(requirementId)) {
      issues.push({
        code: "uncovered_requirement",
        message: `Requirement ${requirementId} is not covered by any task`,
        requirementId,
      });
    }
  }

  return issues;
}

export function topologicalOrder(tasks: Pick<TaskArtifact, "id" | "dependsOn">[]): string[] {
  const byId = new Map<string, Pick<TaskArtifact, "id" | "dependsOn">>();
  for (const task of tasks) {
    if (!byId.has(task.id)) byId.set(task.id, task);
  }
  const ids = [...byId.keys()];
  const idSet = new Set(ids);
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const id of ids) {
    indegree.set(id, 0);
    dependents.set(id, []);
  }

  for (const task of byId.values()) {
    const uniqueDependencies = new Set(
      task.dependsOn.filter((dependency) => idSet.has(dependency)),
    );
    indegree.set(task.id, uniqueDependencies.size);
    for (const dependency of uniqueDependencies) {
      const list = dependents.get(dependency) ?? [];
      list.push(task.id);
      dependents.set(dependency, list);
    }
  }

  const ready = ids.filter((id) => (indegree.get(id) ?? 0) === 0).sort();
  const order: string[] = [];
  while (ready.length > 0) {
    const next = ready.shift() as string;
    order.push(next);
    for (const dependent of (dependents.get(next) ?? []).sort()) {
      const remaining = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, remaining);
      if (remaining === 0) {
        ready.push(dependent);
        ready.sort();
      }
    }
  }

  if (order.length !== ids.length) {
    throw new EkaError("VALIDATION_ERROR", "Task graph contains a cycle", {
      remediation: "Update task dependencies so the graph is acyclic.",
    });
  }
  return order;
}

function mermaidNodeId(id: string): string {
  return id.replace(/[^A-Za-z0-9_]/g, "_");
}

export function taskGraphMermaid(tasks: TaskArtifact[]): string {
  const lines = ["flowchart TD"];
  for (const task of tasks) {
    const title = task.title
      .replace(/\r?\n|\r/g, " ")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"');
    lines.push(`  ${mermaidNodeId(task.id)}["${task.id}: ${title}"]`);
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      lines.push(`  ${mermaidNodeId(task.id)} --> ${mermaidNodeId(dependency)}`);
    }
  }
  return lines.join("\n");
}
