import { type ContinuousStatusDto, EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { ApiError } from "../lib/api";
import { openProjectContext } from "../project";
import { requireApiClient } from "./build";

type ContinuousAction = "start" | "pause" | "resume" | "stop";
type ContinuousCommandAction = "status" | ContinuousAction;

function resolveCurrentProjectId(ctx: CliContext): string {
  const opened = openProjectContext(ctx);
  try {
    return opened.project.project.id;
  } finally {
    opened.close();
  }
}

function writeStatus(ctx: CliContext, status: ContinuousStatusDto): void {
  if (ctx.json) {
    writeJson(ctx, { status });
    return;
  }
  writeHuman(
    ctx,
    [
      `Continuous: ${status.state}`,
      `Project: ${status.projectId}`,
      `Enabled: ${status.enabled}`,
      `Paused: ${status.paused}`,
      `Auto-approve: ${status.autoApprove}`,
      `Active: ${status.activeRunIds.length}`,
      `Queued: ${status.queuedRunIds.length}`,
      `Ready: ${status.readyTaskIds.length}`,
    ].join("\n"),
  );
}

async function executeContinuousCommand(
  ctx: CliContext,
  action: ContinuousCommandAction,
): Promise<void> {
  const client = requireApiClient(ctx);
  const projectId = resolveCurrentProjectId(ctx);
  try {
    const response =
      action === "status"
        ? await client.getContinuousStatus(projectId)
        : await client.continuousAction(projectId, action);
    writeStatus(ctx, response.status);
  } catch (error) {
    if (error instanceof ApiError) {
      throw new EkaError(error.code, error.message, { httpStatus: error.status });
    }
    throw error;
  }
}

export function registerContinuousCommand(program: Command, ctx: CliContext): void {
  const continuous = program
    .command("continuous")
    .description("Inspect and control continuous task execution through the studio daemon");

  continuous
    .command("status")
    .description("Show continuous execution status for the current project")
    .action(async () => {
      await executeContinuousCommand(ctx, "status");
    });

  const actions: Array<{ action: ContinuousAction; description: string }> = [
    { action: "start", description: "Start continuous execution for the current project" },
    { action: "pause", description: "Pause continuous dispatch while keeping active runs" },
    { action: "resume", description: "Resume continuous execution for the current project" },
    { action: "stop", description: "Stop continuous execution and cancel queued continuous runs" },
  ];
  for (const { action, description } of actions) {
    continuous
      .command(action)
      .description(description)
      .action(async () => {
        await executeContinuousCommand(ctx, action);
      });
  }
}
