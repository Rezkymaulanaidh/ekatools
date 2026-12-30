import { extractPrdRequirements, type TaskDto } from "@ekatools/shared";

export interface RequirementDiff {
  added: string[];
  removed: string[];
  changed: string[];
}

function requirementMap(content: unknown): Map<string, string> {
  return new Map(
    extractPrdRequirements(content).map((requirement) => [requirement.id, requirement.text]),
  );
}

export function diffRequirementIds(oldPrd: unknown | null, newPrd: unknown): RequirementDiff {
  const oldById = requirementMap(oldPrd);
  const newById = requirementMap(newPrd);

  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  for (const [id, text] of newById) {
    const oldText = oldById.get(id);
    if (oldText === undefined) {
      added.push(id);
    } else if (oldText !== text) {
      changed.push(id);
    }
  }
  for (const id of oldById.keys()) {
    if (!newById.has(id)) removed.push(id);
  }

  return {
    added: added.sort(),
    removed: removed.sort(),
    changed: changed.sort(),
  };
}

export function computeStaleTaskIds(
  tasks: TaskDto[],
  change: { added: string[]; removed: string[]; changed: string[] },
): string[] {
  if (change.added.length > 0 || change.removed.length > 0) {
    return [...new Set(tasks.map((task) => task.id))].sort();
  }
  if (change.changed.length === 0) return [];
  const changedRequirements = new Set(change.changed);
  const stale = new Set<string>();
  for (const task of tasks) {
    if (task.requirementIds.some((id) => changedRequirements.has(id))) {
      stale.add(task.id);
    }
  }
  return [...stale].sort();
}
