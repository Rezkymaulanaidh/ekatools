import { EkaError } from "@ekatools/shared";
import type { Kysely } from "kysely";
import type { Database } from "../db/schema";
import { isGitRepository, listLocalBranches } from "./git";

export const MAX_SLUG_LENGTH = 40;
const SAFE_TASK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export function makeTaskSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "");
  return slug.length > 0 ? slug : "task";
}

export function assertSafeTaskId(taskId: string): void {
  if (!SAFE_TASK_ID.test(taskId)) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Invalid task id "${taskId}" for branch/worktree naming`,
      {
        details: { taskId },
        remediation:
          "Use a task id made of letters, digits, dashes and underscores (no path separators).",
      },
    );
  }
}

export async function makeTaskBranchName(
  db: Kysely<Database>,
  projectId: string,
  taskId: string,
  title: string,
  rootPath?: string,
): Promise<string> {
  assertSafeTaskId(taskId);
  const base = `eka/${taskId}-${makeTaskSlug(title)}`;
  const used = new Set<string>();

  const rows = await db
    .selectFrom("tasks")
    .select("branch")
    .where("projectId", "=", projectId)
    .execute();
  for (const row of rows) {
    if (row.branch) used.add(row.branch);
  }
  if (rootPath !== undefined && isGitRepository(rootPath)) {
    for (const branch of listLocalBranches(rootPath)) used.add(branch);
  }

  for (let suffix = 1; suffix <= 1000; suffix += 1) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new EkaError("INTERNAL_ERROR", `Could not allocate a unique branch name for ${taskId}`, {
    details: { taskId, base },
    remediation: "Delete unused eka/* branches and retry.",
  });
}
