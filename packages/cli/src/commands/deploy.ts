import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { createDefaultRegistry, type DeployProviderSpec } from "@ekatools/core";
import type { DeployProvider, StartDeploymentRequest } from "@ekatools/shared";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import type { ApiClient, DeploymentDtoLike, DeployPreflightDtoLike } from "../lib/api";
import { SseParser } from "../lib/sse";
import { requireApiClient } from "./build";

const DEPLOY_ENVIRONMENTS = ["production", "preview", "development"] as const;
const EKATOOLS_DIR = ".ekatools";
const PROJECT_JSON = "project.json";
const MAX_FOLLOW_FRAMES = 10_000;

export interface DeployOptions {
  provider?: string;
  env?: string;
  yes?: boolean;
  buildCommand?: string;
  outDir?: string;
  project?: string;
}

export interface DeployListOptions {
  project?: string;
}

export interface DeployLogOptions {
  lines?: string;
  follow?: boolean;
}

async function requireProvider(
  ctx: CliContext,
  raw: string | undefined,
): Promise<{ id: DeployProvider; spec: DeployProviderSpec }> {
  const provider = raw?.trim() ?? "";
  const registry = await createDefaultRegistry({
    homeDir: ctx.io.homeDir,
    env: ctx.io.env,
  });
  let spec: DeployProviderSpec;
  try {
    spec = registry.requireDeployProvider(provider);
  } catch (error) {
    if (error instanceof EkaError && error.code === "VALIDATION_ERROR") {
      const supported = registry.listDeployProviders().map((item) => item.id);
      throw new EkaError("VALIDATION_ERROR", `Unknown provider "${provider}"`, {
        details: { supportedProviders: supported },
        remediation: `Use one of: ${supported.join(", ")}.`,
      });
    }
    throw error;
  }
  return { id: spec.id, spec };
}

function requireEnvironment(raw: string | undefined): "production" | "preview" | "development" {
  const environment = raw?.trim() ?? "production";
  if (!(DEPLOY_ENVIRONMENTS as readonly string[]).includes(environment)) {
    throw new EkaError("VALIDATION_ERROR", `Unknown deploy environment "${environment}"`, {
      details: { supportedEnvironments: DEPLOY_ENVIRONMENTS },
      remediation: `Use one of: ${DEPLOY_ENVIRONMENTS.join(", ")}.`,
    });
  }
  return environment as "production" | "preview" | "development";
}

interface ProjectMeta {
  id: string;
  name: string;
}

function readProjectMeta(ctx: CliContext, explicitId: string | undefined): ProjectMeta {
  let id = explicitId?.trim() ?? "";
  let name = "";
  const path = join(ctx.io.cwd, EKATOOLS_DIR, PROJECT_JSON);
  if (existsSync(path)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new EkaError("VALIDATION_ERROR", `Invalid ${EKATOOLS_DIR}/${PROJECT_JSON}`, {
        remediation: "Fix the project config or pass the project id with --project.",
      });
    }
    if (typeof parsed === "object" && parsed !== null) {
      const record = parsed as Record<string, unknown>;
      if (id.length === 0 && typeof record.id === "string") id = record.id;
      if (typeof record.name === "string") name = record.name;
    }
  }
  if (id.length === 0) {
    throw new EkaError("VALIDATION_ERROR", "No project id: run `eka init` or pass --project", {
      remediation: "Run `eka init` first, or pass the project id with --project.",
    });
  }
  return { id, name: name.length > 0 ? name : id };
}

function requireProjectId(ctx: CliContext, explicit: string | undefined): string {
  return readProjectMeta(ctx, explicit).id;
}

function formatPreflightLine(
  projectName: string,
  preflight: DeployPreflightDtoLike,
  environment: string,
  providerLabel: string,
): string[] {
  const lines = [
    `Deploy ${projectName} to ${providerLabel}?`,
    `  Branch   ${preflight.branch}`,
    `  Commit   ${preflight.commitSha}`,
    `  Env      ${environment}`,
    `  Build    ${preflight.buildCommand.join(" ")} → ${preflight.outputDir}/`,
  ];
  if (preflight.tokenMasked !== null) lines.push(`  Token    ${preflight.tokenMasked}`);
  if (preflight.dirtyTree) lines.push(pc.yellow("! working tree has uncommitted changes"));
  if (preflight.missingEnvKeys.length > 0) {
    lines.push(pc.yellow(`! missing env: ${preflight.missingEnvKeys.join(", ")}`));
  }
  for (const warning of preflight.warnings) lines.push(pc.yellow(`! ${warning}`));
  if (!preflight.cliAvailable) lines.push(pc.yellow("! provider CLI not installed locally"));
  return lines;
}

async function confirmAction(prompt: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new EkaError(
      "CONFIRMATION_REQUIRED",
      "This action requires confirmation; pass --yes to confirm non-interactively",
      { remediation: "Re-run with --yes after checking the target above." },
    );
  }
  const rl = createInterface({ input: process.stdin });
  try {
    const answer = await rl.question(`${prompt} [y/N] `);
    return answer.trim().toLowerCase() === "y";
  } finally {
    rl.close();
  }
}

interface DeploymentEventPayload {
  status?: string;
  line?: string;
  deploymentId?: string;
  url?: string;
}

async function followDeployment(
  ctx: CliContext,
  client: ApiClient,
  deploymentId: string,
  started: DeploymentDtoLike,
): Promise<DeploymentDtoLike> {
  const response = await client.streamDeploymentEvents(deploymentId);
  if (!response.ok || response.body === null) {
    throw new EkaError(
      "STREAM_FAILED",
      `Deployment event stream failed with status ${response.status}`,
      {},
    );
  }
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let current = started;
  let frames = 0;
  const handleFrame = (frame: { data: string }): void => {
    let payload: DeploymentEventPayload;
    try {
      payload = JSON.parse(frame.data) as DeploymentEventPayload;
    } catch {
      return;
    }
    if (typeof payload.line === "string" && !ctx.json) writeHuman(ctx, payload.line);
    if (
      typeof payload.status === "string" &&
      ["queued", "building", "ready", "failed", "cancelled"].includes(payload.status)
    ) {
      current = { ...current, status: payload.status as DeploymentDtoLike["status"] };
    }
    if (typeof payload.url === "string") current = { ...current, url: payload.url };
    frames += 1;
    if (frames >= MAX_FOLLOW_FRAMES) {
      void reader.cancel().catch(() => {});
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done || frames >= MAX_FOLLOW_FRAMES) break;
    for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
      handleFrame(frame);
    }
    if (current.status !== "queued" && current.status !== "building") break;
  }
  const tail = parser.end();
  if (tail !== null) handleFrame(tail);
  // The stream only carries status/log events; the stored row is the source of
  // truth for the final url, log path and provider id.
  if (current.status !== "queued") {
    try {
      current = (await client.getDeployment(deploymentId)).deployment;
    } catch {
      // Keep the stream-derived state when the follow-up fetch fails.
    }
  }
  return current;
}

function finalLine(ctx: CliContext, deployment: DeploymentDtoLike): void {
  if (ctx.json) {
    writeJson(ctx, deployment);
    return;
  }
  if (deployment.status === "ready" && deployment.url !== null) {
    writeHuman(ctx, `${pc.green("✓")} Deployed: ${deployment.url}`);
    return;
  }
  if (deployment.status === "failed") {
    writeHuman(
      ctx,
      `${pc.red("✗")} Deployment failed (log: ${deployment.logPath ?? "unavailable"})`,
    );
    return;
  }
  if (deployment.status === "cancelled") {
    writeHuman(ctx, `${pc.red("✗")} Deployment cancelled (log: ${deployment.logPath ?? "n/a"})`);
    return;
  }
  writeHuman(ctx, `${pc.yellow("!")} Deployment ${deployment.status} (${deployment.id})`);
}

export function registerDeployCommand(program: Command, ctx: CliContext): void {
  const deploy = program
    .command("deploy")
    .description("Deploy a project to a built-in or plugin deploy provider");

  deploy
    .description("Deploy the current project after preflight and confirmation")
    .option("--provider <provider>", "deploy provider id (for example vercel, netlify, cloudflare)")
    .option("--env <environment>", "deploy environment (default production)")
    .option("--yes", "skip the interactive confirmation (CI); the target is still printed", false)
    .option("--build-command <command>", "override the build command (space-separated)")
    .option("--out-dir <dir>", "override the build output directory")
    .option("--project <id>", "project id (default from .ekatools/project.json)")
    .action(async (opts: DeployOptions) => {
      const { id: provider, spec: providerSpec } = await requireProvider(ctx, opts.provider);
      const environment = requireEnvironment(opts.env);
      const project = readProjectMeta(ctx, opts.project);
      const client = requireApiClient(ctx);
      const preflight = await client.deployPreflight(project.id, provider);
      if (!ctx.json) {
        writeHuman(
          ctx,
          formatPreflightLine(project.name, preflight, environment, providerSpec.label).join("\n"),
        );
      }
      let confirmed = opts.yes === true;
      if (!confirmed) {
        confirmed = await confirmAction(`Deploy ${project.name} to ${providerSpec.label}?`);
        if (!confirmed) {
          throw new EkaError("DEPLOY_CANCELLED", "Deployment cancelled", { exitCode: 3 });
        }
      }
      const request: StartDeploymentRequest = {
        provider,
        environment,
        confirm: true,
        ...(opts.buildCommand !== undefined
          ? {
              buildCommand: opts.buildCommand
                .trim()
                .split(/\s+/)
                .filter((part) => part.length > 0),
            }
          : {}),
        ...(opts.outDir !== undefined ? { outputDir: opts.outDir } : {}),
      };
      const { deployment: started } = await client.startDeployment(project.id, request);
      const final = await followDeployment(ctx, client, started.id, started);
      finalLine(ctx, final);
      if (final.status !== "ready") {
        throw new EkaError("DEPLOY_FAILED", `Deployment ${final.status}`, { exitCode: 1 });
      }
    });

  const listDeployments = async (opts: DeployListOptions): Promise<void> => {
    const projectId = requireProjectId(ctx, opts.project);
    const client = requireApiClient(ctx);
    const { deployments } = await client.listDeployments(projectId);
    if (ctx.json) {
      writeJson(ctx, { deployments });
      return;
    }
    if (deployments.length === 0) {
      writeHuman(ctx, "No deployments yet.");
      return;
    }
    writeHuman(ctx, formatDeploymentsTable(deployments));
  };

  deploy
    .command("list")
    .alias("history")
    .description("List deployments")
    .option("--project <id>", "project id (default from .ekatools/project.json)")
    .action(listDeployments);

  deploy
    .command("status <deploymentId>")
    .description("Show a single deployment")
    .action(async (deploymentId: string) => {
      const client = requireApiClient(ctx);
      const { deployment } = await client.getDeployment(deploymentId);
      if (ctx.json) {
        writeJson(ctx, deployment);
        return;
      }
      writeHuman(
        ctx,
        [
          `ID        ${deployment.id}`,
          `Provider  ${deployment.provider}`,
          `Env       ${deployment.environment}`,
          `Status    ${deployment.status}`,
          `Branch    ${deployment.branch}`,
          `Commit    ${deployment.commitSha}`,
          `URL       ${deployment.url ?? "-"}`,
          `Created   ${deployment.createdAt}`,
        ].join("\n"),
      );
    });

  deploy
    .command("log <deploymentId>")
    .description("Print a deployment log, optionally following it")
    .option("--lines <n>", "number of trailing lines to show")
    .option("--follow", "stream deployment events as they happen", false)
    .action(async (deploymentId: string, opts: DeployLogOptions) => {
      const client = requireApiClient(ctx);
      const log = await client.deploymentLog(deploymentId, opts.lines);
      if (ctx.json) {
        writeJson(ctx, { deploymentId, log });
      } else if (log.length > 0) {
        writeHuman(ctx, log.replace(/\n$/, ""));
      }
      if (opts.follow === true) {
        const { deployment } = await client.getDeployment(deploymentId);
        await followDeployment(ctx, client, deploymentId, deployment);
      }
    });

  deploy
    .command("cancel <deploymentId>")
    .description("Cancel a running deployment")
    .action(async (deploymentId: string) => {
      const client = requireApiClient(ctx);
      const { deployment } = await client.cancelDeployment(deploymentId);
      if (ctx.json) {
        writeJson(ctx, deployment);
        return;
      }
      writeHuman(ctx, `${pc.green("✓")} Deployment ${deployment.id} ${deployment.status}`);
    });

  deploy
    .command("rollback <deploymentId>")
    .description("Roll back to a previous deployment (confirmed)")
    .option("--yes", "skip the interactive confirmation (CI)", false)
    .action(async (deploymentId: string, opts: { yes?: boolean }, command: Command) => {
      const yes = opts.yes === true || command.parent?.opts<{ yes?: boolean }>().yes === true;
      if (!yes) {
        const confirmed = await confirmAction(`Roll back ${deploymentId}?`);
        if (!confirmed) {
          throw new EkaError("DEPLOY_CANCELLED", "Rollback cancelled", { exitCode: 3 });
        }
      }
      const client = requireApiClient(ctx);
      const { deployment } = await client.rollbackDeployment(deploymentId);
      if (ctx.json) {
        writeJson(ctx, deployment);
        return;
      }
      writeHuman(
        ctx,
        [
          `Rolled back ${deploymentId}:`,
          `${pc.green("✓")} Rolled back: ${deployment.id} ${deployment.status}`,
        ].join("\n"),
      );
    });
}

function formatDeploymentsTable(rows: DeploymentDtoLike[]): string {
  const header = ["ID", "PROVIDER", "ENV", "STATUS", "BRANCH", "URL"];
  const cells = rows.map((row) => [
    row.id,
    row.provider,
    row.environment,
    row.status,
    row.branch,
    row.url ?? "-",
  ]);
  const widths = header.map((column, index) =>
    Math.max(column.length, ...cells.map((row) => row[index]?.length ?? 0)),
  );
  const line = (values: string[]): string =>
    values
      .map((value, index) => value.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();
  const lines = [line(header), widths.map((width) => "-".repeat(width)).join("  ")];
  for (const row of cells) lines.push(line(row));
  return lines.join("\n");
}
