import {
  buildGitHubSyncDefinitions,
  buildPullRequestDescription,
  getTaskById,
  importGitHubIssue,
} from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

interface GithubIssueOptions {
  repo?: string;
}

interface GithubPrBodyOptions {
  title?: string;
  draft?: boolean;
}

interface GithubSyncOptions {
  task?: string;
}

export function registerGithubCommand(program: Command, ctx: CliContext): void {
  const github = program
    .command("github")
    .description("GitHub issue import, pull request descriptions, and sync definitions");

  github
    .command("issue <reference>")
    .description("Import a GitHub issue as a task")
    .option("--repo <owner/repo>", "override the configured GitHub repository")
    .action(async (reference: string, opts: GithubIssueOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const result = await importGitHubIssue({
          db: opened.project.dbHandle.db,
          project: opened.project.project,
          config: opened.project.config.github,
          reference,
          ...(opts.repo !== undefined ? { repository: opts.repo } : {}),
        });
        if (ctx.json) {
          writeJson(ctx, result);
        } else {
          writeHuman(
            ctx,
            `✓ Imported ${result.issue.repository}#${result.issue.number} as ${result.task.id}: ${result.task.title}`,
          );
        }
      } finally {
        opened.close();
      }
    });

  github
    .command("pr-body <taskId>")
    .description("Build a pull request title and description from a task")
    .option("--title <title>", "override the pull request title")
    .option("--draft", "mark the generated pull request definition as draft", false)
    .action(async (taskId: string, opts: GithubPrBodyOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const task = await getTaskById(opened.project.dbHandle.db, taskId);
        if (!task || task.projectId !== opened.project.project.id) {
          throw new EkaError("NOT_FOUND", `Task ${taskId} not found in this project`, {
            remediation: "List tasks with `eka task list` and use an existing task id.",
          });
        }
        const defs = buildGitHubSyncDefinitions(opened.project.config.github, task, {
          ...(opts.title !== undefined ? { title: opts.title } : {}),
          ...(opts.draft === true ? { draft: true } : {}),
        });
        const pullRequest = defs.pullRequest ?? {
          title: opts.title?.trim() || `${task.id}: ${task.title}`,
          body: buildPullRequestDescription(task),
          draft: opts.draft === true,
        };
        if (ctx.json) {
          writeJson(ctx, { taskId: task.id, ...pullRequest });
        } else {
          writeHuman(ctx, `${pullRequest.title}\n\n${pullRequest.body}`);
        }
      } finally {
        opened.close();
      }
    });

  github
    .command("sync-definitions")
    .description("Show GitHub checks, review-comment, and auto-PR sync definitions")
    .option("--task <taskId>", "include a generated pull request definition for a task")
    .action(async (opts: GithubSyncOptions) => {
      const opened = openProjectContext(ctx);
      try {
        let task: Awaited<ReturnType<typeof getTaskById>>;
        if (opts.task !== undefined && opts.task.trim().length > 0) {
          task = await getTaskById(opened.project.dbHandle.db, opts.task.trim());
          if (!task || task.projectId !== opened.project.project.id) {
            throw new EkaError("NOT_FOUND", `Task ${opts.task} not found in this project`, {
              remediation: "List tasks with `eka task list` and use an existing task id.",
            });
          }
        }
        const defs = buildGitHubSyncDefinitions(opened.project.config.github, task ?? undefined);
        if (ctx.json) {
          writeJson(ctx, defs);
        } else {
          const lines = [
            `Repository: ${defs.repository ?? "not configured"}`,
            `Auto pull request: ${defs.autoPullRequest ? "on" : "off"}`,
            `Issue import: ${defs.issueImport ? "on" : "off"}`,
            `Checks sync: ${defs.checks.enabled ? defs.checks.provider : "off"}`,
            `Review comment sync: ${defs.reviews.enabled ? defs.reviews.provider : "off"}`,
          ];
          if (task) lines.push(`Pull request: ${task.id} (${task.title})`);
          writeHuman(ctx, lines.join("\n"));
        }
      } finally {
        opened.close();
      }
    });
}
