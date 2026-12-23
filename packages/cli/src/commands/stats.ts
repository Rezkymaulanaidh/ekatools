import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

function rate(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : Math.round((numerator / denominator) * 1000) / 1000;
}

export function registerStatsCommand(program: Command, ctx: CliContext): void {
  program
    .command("stats")
    .description("Show local usage and funnel metrics from the project database")
    .action(async () => {
      const opened = openProjectContext(ctx);
      try {
        const db = opened.project.dbHandle.db;
        const project = opened.project.project;
        const [tasks, artifacts, allRuns, approvals, previews, deployments] = await Promise.all([
          db
            .selectFrom("tasks")
            .select(["id", "status"])
            .where("projectId", "=", project.id)
            .execute(),
          db.selectFrom("artifacts").select(["kind"]).where("projectId", "=", project.id).execute(),
          db.selectFrom("runs").selectAll().execute(),
          db.selectFrom("approvals").selectAll().execute(),
          db.selectFrom("previews").select(["id"]).where("projectId", "=", project.id).execute(),
          db
            .selectFrom("deployments")
            .select(["id", "status"])
            .where("projectId", "=", project.id)
            .execute(),
        ]);

        const taskIds = new Set(tasks.map((task) => task.id));
        const runs = allRuns.filter((run) => taskIds.has(run.taskId));
        const projectApprovals = approvals.filter((approval) => taskIds.has(approval.taskId));
        const statusCounts: Record<string, number> = {};
        for (const task of tasks) {
          statusCounts[task.status] = (statusCounts[task.status] ?? 0) + 1;
        }
        const runStatusCounts: Record<string, number> = {};
        let promptTokens = 0;
        let outputTokens = 0;
        let costUsd = 0;
        let steps = 0;
        const runsByTask = new Map<string, number>();
        for (const run of runs) {
          runStatusCounts[run.status] = (runStatusCounts[run.status] ?? 0) + 1;
          promptTokens += Number(run.promptTokens);
          outputTokens += Number(run.outputTokens);
          costUsd += Number(run.costUsd);
          steps += Number(run.steps);
          runsByTask.set(run.taskId, (runsByTask.get(run.taskId) ?? 0) + 1);
        }
        const approvedApprovals = projectApprovals.filter((a) => a.decision === "approved").length;
        const rejectedApprovals = projectApprovals.filter((a) => a.decision === "rejected").length;
        const partialApprovals = projectApprovals.filter((a) => a.decision === "partial").length;
        const reviewedTasks = new Set(projectApprovals.map((a) => a.taskId)).size;
        const approvedTasks = new Set(
          projectApprovals.filter((a) => a.decision === "approved").map((a) => a.taskId),
        ).size;
        const tasksWithRuns = [...runsByTask.keys()].length;
        const reworkedTasks = [...runsByTask.values()].filter((count) => count > 1).length;
        const succeededRuns = runStatusCounts.succeeded ?? 0;

        const result = {
          projectId: project.id,
          generatedAt: new Date().toISOString(),
          tasks: {
            total: tasks.length,
            done: statusCounts.done ?? 0,
            byStatus: statusCounts,
          },
          plan: {
            artifacts: artifacts.length,
            hasPrd: artifacts.some((a) => a.kind === "prd"),
            hasStack: artifacts.some((a) => a.kind === "stack"),
            hasTasks: artifacts.some((a) => a.kind === "tasks"),
          },
          usage: {
            runs: runs.length,
            byStatus: runStatusCounts,
            promptTokens,
            outputTokens,
            totalTokens: promptTokens + outputTokens,
            costUsd,
            steps,
            averageSteps: runs.length === 0 ? 0 : Math.round((steps / runs.length) * 100) / 100,
          },
          quality: {
            runSuccessRate: rate(succeededRuns, runs.length),
            approvalRate: rate(approvedTasks, reviewedTasks),
            reworkRate: rate(reworkedTasks, tasksWithRuns),
            policyDenialRate: 0,
          },
          funnel: {
            init: true,
            plan: artifacts.length > 0,
            build: runs.length > 0,
            review: projectApprovals.length > 0,
            preview: previews.length > 0,
            deploy: deployments.length > 0,
          },
          approvals: {
            total: projectApprovals.length,
            approved: approvedApprovals,
            rejected: rejectedApprovals,
            partial: partialApprovals,
          },
          previews: previews.length,
          deployments: {
            total: deployments.length,
            ready: deployments.filter((deployment) => deployment.status === "ready").length,
          },
        };

        if (ctx.json) {
          writeJson(ctx, result);
          return;
        }
        const lines = [
          `Project ${project.id}`,
          `  Tasks: ${result.tasks.total} total, ${result.tasks.done} done`,
          `  Plan: ${result.plan.artifacts} artifact(s)${result.plan.hasPrd && result.plan.hasStack && result.plan.hasTasks ? " (complete)" : ""}`,
          `  Runs: ${result.usage.runs} (${
            Object.entries(result.usage.byStatus)
              .map(([k, v]) => `${k}:${v}`)
              .join(", ") || "none"
          })`,
          `  Usage: ${result.usage.totalTokens} tokens, $${result.usage.costUsd.toFixed(4)}, ${result.usage.steps} steps`,
          `  Run success: ${Math.round(result.quality.runSuccessRate * 100)}%`,
          `  Approvals: ${result.approvals.approved} approved / ${result.approvals.total} decisions (${Math.round(result.quality.approvalRate * 100)}%)`,
          `  Rework: ${Math.round(result.quality.reworkRate * 100)}% of built tasks`,
          `  Previews: ${result.previews} · Deployments: ${result.deployments.ready} ready / ${result.deployments.total}`,
        ];
        writeHuman(ctx, lines.join("\n"));
      } finally {
        opened.close();
      }
    });
}
