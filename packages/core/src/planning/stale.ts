import type { PrdArtifact, TaskDto } from "@ekatools/shared";

export interface RequirementDiff {
  added: string[];
  removed: string[];
  changed: string[];
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

export function diffRequirementIds(
  oldPrd: PrdArtifact | null,
  newPrd: PrdArtifact,
): RequirementDiff {
  const oldById = new Map(
    (oldPrd?.requirements ?? []).map((requirement) => [requirement.id, requirement]),
  );
  const newById = new Map(newPrd.requirements.map((requirement) => [requirement.id, requirement]));

  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  for (const [id, requirement] of newById) {
    const oldRequirement = oldById.get(id);
    if (!oldRequirement) {
      added.push(id);
    } else if (stableStringify(oldRequirement) !== stableStringify(requirement)) {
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
