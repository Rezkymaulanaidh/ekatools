import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import type { EnvVarDtoLike } from "../lib/api";
import { requireApiClient } from "./build";

const EKATOOLS_DIR = ".ekatools";
const PROJECT_JSON = "project.json";
const ENV_SCOPES = ["production", "preview", "development"] as const;

export interface EnvSetOptions {
  provider?: string;
  scope?: string;
}

export interface EnvListOptions {
  project?: string;
}

export interface EnvUnsetOptions {
  yes?: boolean;
  project?: string;
}

function readProjectId(ctx: CliContext, explicit: string | undefined): string {
  if (explicit !== undefined && explicit.trim().length > 0) return explicit.trim();
  const path = join(ctx.io.cwd, EKATOOLS_DIR, PROJECT_JSON);
  if (!existsSync(path)) {
    throw new EkaError("VALIDATION_ERROR", "No project id: run `eka init` or pass --project", {
      remediation: "Run `eka init` first, or pass the project id with --project.",
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new EkaError("VALIDATION_ERROR", `Invalid ${EKATOOLS_DIR}/${PROJECT_JSON}`, {
      remediation: "Fix the project config or pass the project id with --project.",
    });
  }
  const id =
    typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>).id
      : undefined;
  if (typeof id !== "string" || id.length === 0) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Missing project id in ${EKATOOLS_DIR}/${PROJECT_JSON}`,
      {
        remediation: "Fix the project config or pass the project id with --project.",
      },
    );
  }
  return id;
}

function parseScope(raw: string | undefined): "production" | "preview" | "development" | undefined {
  if (raw === undefined) return undefined;
  if (!(ENV_SCOPES as readonly string[]).includes(raw)) {
    throw new EkaError("VALIDATION_ERROR", `Unknown env scope "${raw}"`, {
      details: { supportedScopes: ENV_SCOPES },
      remediation: `Use one of: ${ENV_SCOPES.join(", ")}.`,
    });
  }
  return raw as "production" | "preview" | "development";
}

async function confirmAction(prompt: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new EkaError(
      "CONFIRMATION_REQUIRED",
      "This action requires confirmation; pass --yes to confirm non-interactively",
      { remediation: "Re-run with --yes after checking the variable above." },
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

function formatEnvVarsTable(rows: EnvVarDtoLike[]): string {
  const header = ["KEY", "PROVIDER", "ENV", "VALUE", "ID"];
  const cells = rows.map((row) => [
    row.key,
    row.provider ?? "-",
    row.environment ?? "-",
    row.maskedValue,
    row.id,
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

export function registerEnvCommand(program: Command, ctx: CliContext): void {
  const env = program.command("env").description("Manage deploy environment variables");

  env
    .command("set <KEY> <VALUE>")
    .description("Set an environment variable for a provider and scope")
    .option("--provider <provider>", "deploy provider the var applies to")
    .option("--scope <environment>", "environment scope: production, preview or development")
    .action(async (key: string, value: string, opts: EnvSetOptions) => {
      const projectId = readProjectId(ctx, undefined);
      const scope = parseScope(opts.scope);
      const client = requireApiClient(ctx);
      const { envVar } = await client.setEnvVar(projectId, {
        key,
        value,
        ...(opts.provider !== undefined ? { provider: opts.provider } : {}),
        ...(scope !== undefined ? { environment: scope } : {}),
      });
      if (ctx.json) {
        writeJson(ctx, envVar);
      } else {
        writeHuman(ctx, `${pc.green("✓")} Set ${envVar.key} = ${envVar.maskedValue}`);
      }
    });

  env
    .command("list")
    .description("List environment variables (masked values only)")
    .option("--project <id>", "project id (default from .ekatools/project.json)")
    .action(async (opts: EnvListOptions) => {
      const projectId = readProjectId(ctx, opts.project);
      const client = requireApiClient(ctx);
      const { envVars } = await client.listEnvVars(projectId);
      if (ctx.json) {
        writeJson(ctx, { envVars });
        return;
      }
      if (envVars.length === 0) {
        writeHuman(ctx, "No environment variables.");
        return;
      }
      writeHuman(ctx, formatEnvVarsTable(envVars));
    });

  env
    .command("unset <KEY|id>")
    .description("Delete an environment variable by key or id")
    .option("--yes", "skip the interactive confirmation (CI)", false)
    .option("--project <id>", "project id (default from .ekatools/project.json)")
    .action(async (keyOrId: string, opts: EnvUnsetOptions) => {
      const projectId = readProjectId(ctx, opts.project);
      const client = requireApiClient(ctx);
      const { envVars } = await client.listEnvVars(projectId);
      const target =
        envVars.find((entry) => entry.id === keyOrId) ??
        envVars.find((entry) => entry.key === keyOrId);
      if (target === undefined) {
        throw new EkaError("NOT_FOUND", `No environment variable ${keyOrId}`, {
          remediation: "Run `eka env list` to see the stored keys and ids.",
        });
      }
      if (opts.yes !== true) {
        const confirmed = await confirmAction(`Delete ${target.key} (${target.maskedValue})?`);
        if (!confirmed) {
          throw new EkaError("CANCELLED", "Delete cancelled", { exitCode: 3 });
        }
      }
      await client.deleteEnvVar(target.id);
      if (ctx.json) {
        writeJson(ctx, { id: target.id, key: target.key, deleted: true });
      } else {
        writeHuman(ctx, `${pc.green("✓")} Deleted env var ${target.id} (${target.key})`);
      }
    });
}
