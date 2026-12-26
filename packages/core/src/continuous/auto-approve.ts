import { EkaError } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { recordAuditEvent } from "../db/repositories/audit";
import type { ProjectRow } from "../db/repositories/projects";
import { getTaskById } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import { approveTaskChanges } from "../workspace/approval";
import { computeTaskDiff } from "../workspace/diff";

const EXCLUDED_FILES = new Set([
  "package.json",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);

function decodeAutoApprovePath(path: string): string[] | null {
  if (path.length === 0) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  for (const candidate of [path, decoded]) {
    if (
      candidate.length === 0 ||
      candidate.includes("\\") ||
      candidate.includes("\0") ||
      candidate.startsWith("/") ||
      /^[A-Za-z]:/.test(candidate)
    ) {
      return null;
    }
  }
  const segments = decoded.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    return null;
  }
  return segments;
}

/**
 * Guarded auto-approval allowlist: docs, markdown notes, and test fixtures only.
 * Secrets, package manifests, lockfiles, and CI configuration are always excluded.
 */
export function isAutoApprovablePath(path: string): boolean {
  const segments = decodeAutoApprovePath(path);
  if (!segments) return false;
  const lower = segments.map((segment) => segment.toLowerCase());
  const basename = lower[lower.length - 1];
  if (basename === undefined) return false;

  if (EXCLUDED_FILES.has(basename)) return false;
  if (basename === ".env" || basename.startsWith(".env.")) return false;
  if (basename === ".gitlab-ci.yml" || basename === ".travis.yml") return false;
  if (lower.some((segment) => segment === ".github" || segment === ".circleci")) return false;
  if (lower.length === 1 && (basename.endsWith(".yml") || basename.endsWith(".yaml"))) {
    return false;
  }

  if (lower[0] === "docs") return true;
  if (basename.endsWith(".md")) return true;
  if (lower[0] === "tests" && lower[1] === "fixtures") return true;
  if (lower[0] === "test" && lower[1] === "fixtures") return true;
  if (lower[0] === "__fixtures__") return true;
  return false;
}

export interface TryAutoApproveInput {
  db: Kysely<Database>;
  project: ProjectRow;
  taskId: string;
}

export type AutoApproveOutcome = "approved" | "skipped" | "failed";

export async function tryAutoApproveTaskChanges(
  input: TryAutoApproveInput,
): Promise<AutoApproveOutcome> {
  const { db, project, taskId } = input;
  const task = await getTaskById(db, taskId);
  if (!task || task.status !== "review") return "skipped";

  let files: string[];
  try {
    const diff = await computeTaskDiff({ db, project, task });
    files = diff.files.map((file) => file.path);
  } catch (error) {
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId,
      type: "continuous.auto_approve_failed",
      payload: {
        taskId,
        stage: "diff",
        code: error instanceof EkaError ? error.code : "UNKNOWN_ERROR",
        message: error instanceof Error ? error.message : String(error),
      },
    });
    return "failed";
  }

  if (files.length === 0) {
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId,
      type: "continuous.auto_approve_skipped",
      payload: { taskId, reason: "empty_diff", files },
    });
    return "skipped";
  }

  const disallowedFiles = files.filter((path) => !isAutoApprovablePath(path));
  if (disallowedFiles.length > 0) {
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId,
      type: "continuous.auto_approve_skipped",
      payload: { taskId, reason: "disallowed_files", files, disallowedFiles },
    });
    return "skipped";
  }

  try {
    const approval = await approveTaskChanges({
      db,
      project,
      taskId,
      request: { mergeStrategy: "squash" },
    });
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId,
      type: "continuous.auto_approved",
      payload: {
        taskId,
        strategy: "squash",
        mergeSha: approval.mergeSha,
        files,
      },
    });
    return "approved";
  } catch (error) {
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId,
      type: "continuous.auto_approve_failed",
      payload: {
        taskId,
        stage: "approve",
        code: error instanceof EkaError ? error.code : "UNKNOWN_ERROR",
        message: error instanceof Error ? error.message : String(error),
      },
    });
    return "failed";
  }
}
