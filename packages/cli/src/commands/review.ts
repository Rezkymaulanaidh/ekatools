import {
  approveTaskChanges,
  computeTaskDiff,
  getLatestVerificationRun,
  getTaskById,
  listVerificationEvidenceByRun,
  rejectTaskChanges,
  requestTaskChanges,
} from "@ekatools/core";
import { EkaError, mergeStrategySchema, type TaskDiff } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";
import { formatDiffHuman } from "../render/review";

interface ReviewOptions {
  approve?: boolean;
  decisions?: string;
  strategy?: string;
  createPr?: boolean;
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
    .option(
      "--create-pr",
      "open a GitHub pull request from the task branch after full approval (requires gh)",
    )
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

        const withVerification = async (diff: TaskDiff) => {
          const run = await getLatestVerificationRun(db, id);
          if (!run) return diff;
          const evidence = await listVerificationEvidenceByRun(db, run.id);
          return {
            ...diff,
            verification: {
              status: run.status,
              summary: run.summary,
              passed: evidence.filter((item) => item.status === "passed").length,
              failed: evidence.filter((item) => item.status === "failed" || item.status === "error")
                .length,
              total: evidence.length,
              evidence: evidence.map((item) => ({
                kind: item.kind,
                command: item.command,
                status: item.status,
                exitCode: item.exitCode,
                summary: item.summary,
              })),
            },
          };
        };
        const printDiffWithVerification = async (diff: TaskDiff): Promise<void> => {
          writeHuman(ctx, formatDiffHuman(diff));
          const run = await getLatestVerificationRun(db, id);
          if (!run) return;
          const evidence = await listVerificationEvidenceByRun(db, run.id);
          writeHuman(ctx, "");
          writeHuman(ctx, `Verification: ${run.status}${run.summary ? ` (${run.summary})` : ""}`);
          for (const item of evidence) {
            const mark = item.status === "passed" ? pc.green("✓") : pc.red("✗");
            const suffix = item.summary ? ` — ${item.summary}` : "";
            writeHuman(
              ctx,
              `  ${mark} ${item.kind}: ${item.command ?? ""} [${item.status}]${suffix}`,
            );
          }
        };
        const hasAction =
          opts.approve === true || opts.reject === true || opts.requestChanges !== undefined;
        let interactiveDecisions: unknown;
        if (!hasAction && opts.interactive === true) {
          const diff = await computeTaskDiff({ db, project, task });
          if (ctx.json || !process.stdin.isTTY || !process.stdout.isTTY) {
            if (ctx.json) {
              writeJson(ctx, await withVerification(diff));
            } else {
              await printDiffWithVerification(diff);
              if (!process.stdin.isTTY || !process.stdout.isTTY) {
                writeHuman(
                  ctx,
                  pc.dim(
                    "Non-interactive terminal: showing the diff summary instead of hunk selection.",
                  ),
                );
              }
            }
            return;
          }
          interactiveDecisions = await pickHunksInteractively(ctx, diff);
          if (Array.isArray(interactiveDecisions) && interactiveDecisions.length === 0) {
            throw new EkaError("VALIDATION_ERROR", "No hunks selected", {
              remediation:
                "Select at least one hunk or run `eka review <taskId>` without --interactive.",
            });
          }
        } else if (!hasAction) {
          const diff = await computeTaskDiff({ db, project, task });
          if (ctx.json) {
            writeJson(ctx, await withVerification(diff));
          } else {
            await printDiffWithVerification(diff);
          }
          return;
        }
        if (opts.approve === true || interactiveDecisions !== undefined) {
          let decisions: unknown;
          if (opts.decisions !== undefined) {
            decisions = parseDecisions(opts.decisions);
          } else if (interactiveDecisions !== undefined) {
            decisions = interactiveDecisions;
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
              ...(opts.createPr ? { createPullRequest: true } : {}),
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

async function pickHunksInteractively(
  ctx: CliContext,
  diff: TaskDiff,
): Promise<Array<{ path: string; hunks: "all" | string[] }>> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const decisions: Array<{ path: string; hunks: "all" | string[] }> = [];
  try {
    for (const file of diff.files) {
      writeHuman(ctx, "");
      writeHuman(ctx, pc.bold(`${file.path} (${file.change})`));
      if (file.binary || file.hunks.length === 0) {
        const answer = await rl.question(`Approve binary file ${file.path}? [y/N] `);
        if (answer.trim().toLowerCase() === "y") {
          decisions.push({ path: file.path, hunks: "all" });
        }
        continue;
      }
      const selected: string[] = [];
      for (const hunk of file.hunks) {
        writeHuman(ctx, pc.cyan(hunk.header));
        for (const line of hunk.lines) {
          if (line.startsWith("+")) writeHuman(ctx, pc.green(line));
          else if (line.startsWith("-")) writeHuman(ctx, pc.red(line));
          else writeHuman(ctx, line);
        }
        const answer = await rl.question(`Approve hunk ${hunk.id}? [y/N] `);
        if (answer.trim().toLowerCase() === "y") selected.push(hunk.id);
      }
      if (selected.length > 0) {
        decisions.push({
          path: file.path,
          hunks: selected.length === file.hunks.length ? "all" : selected,
        });
      }
    }
  } finally {
    rl.close();
  }
  return decisions;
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
  pullRequest?: {
    number: number;
    url: string;
    alreadyExisted?: boolean;
  };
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
  if (response.pullRequest) {
    const label = response.pullRequest.alreadyExisted ? "Existing PR" : "Pull request";
    lines.push(`  ${label}: #${response.pullRequest.number} ${response.pullRequest.url}`);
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
