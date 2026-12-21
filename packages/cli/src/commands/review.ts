import {
  approveTaskChanges,
  computeTaskDiff,
  getTaskById,
  rejectTaskChanges,
  requestTaskChanges,
} from "@ekatools/core";
import { EkaError, mergeStrategySchema } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";
import { formatDiffHuman } from "../render/review";

interface ReviewOptions {
  approve?: boolean;
  decisions?: string;
  strategy?: string;
  reject?: boolean;
  requestChanges?: string;
  interactive?: boolean;
  noDeleteWorktree?: boolean;
  keepBranch?: boolean;
}

function resolveTaskId(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new EkaError("VALIDATION_ERROR", "task id is required", {});
  }
  return trimmed;
}

function parseDecisions(raw: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new EkaError(
      "VALIDATION_ERROR",
      "--decisions must be a JSON array of {path, hunks} objects",
      {
        details: { field: "decisions", reason: "invalid_json" },
        remediation:
          'Pass decisions as JSON, e.g. --decisions \'[{"path":"src/a.ts","hunks":"all"}]\'',
      },
    );
  }
  if (!Array.isArray(parsed)) {
    throw new EkaError(
      "VALIDATION_ERROR",
      "--decisions must be a JSON array of {path, hunks} objects",
      {
        details: { field: "decisions", reason: "expected_array" },
        remediation:
          'Pass decisions as JSON, e.g. --decisions \'[{"path":"src/a.ts","hunks":"all"}]\'',
      },
    );
  }
  return parsed;
}

export function registerReviewCommand(program: Command, ctx: CliContext): void {
  program
    .command("review <taskId>")
    .description("Show the task diff and approve, reject or request changes")
    .option("--approve", "approve all changes (or the selected hunks via --decisions)")
    .option("--decisions <json>", "JSON array of {path, hunks} approval decisions")
    .option("--strategy <strategy>", "merge strategy: squash, merge, rebase or patch-only")
    .option("--reject", "reject the task, cancel it and remove worktree and branch")
    .option("--request-changes <note>", "request changes with a review note")
    .option("--interactive", "interactively pick hunks (TTY only; falls back to summary)")
    .option("--no-delete-worktree", "keep the worktree after approval")
    .option("--keep-branch", "keep the task branch after approval")
    .action(async (taskId: string, opts: ReviewOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const id = resolveTaskId(taskId);
        const db = opened.project.dbHandle.db;
        const project = opened.project.project;
        const task = await getTaskById(db, id);
        if (!task || task.projectId !== project.id) {
          throw new EkaError("NOT_FOUND", `Task ${id} not found in this project`, {
            remediation: "List tasks with `eka task list` and use an existing task id.",
          });
        }

        const hasAction =
          opts.approve === true || opts.reject === true || opts.requestChanges !== undefined;

        if (!hasAction) {
          const diff = await computeTaskDiff({ db, project, task });
          if (ctx.json) {
            writeJson(ctx, diff);
          } else {
            writeHuman(ctx, formatDiffHuman(diff));
          }
          return;
        }

        if (opts.approve === true) {
          let decisions: unknown;
          if (opts.decisions !== undefined) {
            decisions = parseDecisions(opts.decisions);
          }
          let strategy: string | undefined;
          if (opts.strategy !== undefined) {
            const parsedStrategy = mergeStrategySchema.safeParse(opts.strategy);
            if (!parsedStrategy.success) {
              throw new EkaError("VALIDATION_ERROR", `Unknown merge strategy "${opts.strategy}"`, {
                details: { field: "strategy", value: opts.strategy },
                remediation: "Use one of: squash, merge, rebase, patch-only.",
              });
            }
            strategy = parsedStrategy.data;
          }
          const response = await approveTaskChanges({
            db,
            project,
            taskId: id,
            request: {
              ...(decisions !== undefined ? { decisions: decisions as never } : {}),
              ...(strategy !== undefined ? { mergeStrategy: strategy as never } : {}),
              ...(opts.noDeleteWorktree ? { deleteWorktree: false } : {}),
              ...(opts.keepBranch ? { deleteBranch: false } : {}),
            },
          });
          if (ctx.json) {
            writeJson(ctx, response);
          } else {
            writeHuman(ctx, formatApproveHuman(response));
          }
          return;
        }

        if (opts.reject) {
          const response = await rejectTaskChanges({
            db,
            project,
            taskId: id,
            request: {},
          });
          if (ctx.json) {
            writeJson(ctx, response);
          } else {
            writeHuman(
              ctx,
              [
                `✓ Rejected ${response.taskId}`,
                `  Status: ${response.status}`,
                `  Worktree removed: ${response.worktreeRemoved}`,
                `  Branch deleted: ${response.branchDeleted}`,
              ].join("\n"),
            );
          }
          return;
        }

        const note = opts.requestChanges;
        if (typeof note !== "string" || note.trim().length === 0) {
          throw new EkaError("VALIDATION_ERROR", "--request-changes requires a non-empty note", {
            details: { field: "requestChanges" },
            remediation: 'Provide a note, e.g. `eka review T-01 --request-changes "Fix typo"`.',
          });
        }
        const response = await requestTaskChanges({
          db,
          project,
          taskId: id,
          request: { notes: [note.trim()] },
        });
        if (ctx.json) {
          writeJson(ctx, response);
        } else {
          writeHuman(
            ctx,
            [
              `✓ Requested changes for ${response.taskId}`,
              `  Iteration: ${response.iteration}`,
              `  Notes: ${response.notes.join("; ")}`,
            ].join("\n"),
          );
        }
      } finally {
        opened.close();
      }
    });
}

interface ApproveResponseLike {
  taskId: string;
  status: string;
  mergeSha: string | null;
  rejected: string[];
  strategy: string;
  branchDeleted: boolean;
  worktreeRemoved: boolean;
  patchPath?: string;
  alreadyApproved?: boolean;
}

function formatApproveHuman(response: ApproveResponseLike): string {
  const lines = [
    `✓ Approved ${response.taskId}`,
    `  Status: ${pc.bold(response.status)}`,
    `  Strategy: ${response.strategy}`,
  ];
  if (response.mergeSha) {
    lines.push(`  Merge SHA: ${response.mergeSha}`);
  }
  if (response.patchPath) {
    lines.push(`  Patch: ${response.patchPath}`);
  }
  lines.push(
    `  Rejected files: ${response.rejected.length > 0 ? response.rejected.join(", ") : "none"}`,
  );
  lines.push(`  Worktree removed: ${response.worktreeRemoved}`);
  lines.push(`  Branch deleted: ${response.branchDeleted}`);
  if (response.alreadyApproved) {
    lines.push("  Already approved: true (idempotent replay)");
  }
  return lines.join("\n");
}
