import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  detectAllAdapters,
  getProviderSpecs,
  listProviderKeyStatus,
  readProjectConfig,
} from "@ekatools/core";
import {
  APP_VERSION,
  type DoctorCheck,
  type DoctorReport,
  EKATOOLS_DIR,
  EkaError,
} from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, CliExitError, writeHuman, writeJson } from "../context";
import { formatDoctorHuman } from "../render/output";

export interface DoctorOptions {
  projectRoot: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  fetchImpl?: typeof fetch;
  adapterDetector?: () => Promise<
    Array<{
      id: string;
      binary: string;
      available: boolean;
      version: string | null;
      installHint: string;
    }>
  >;
}

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? ""
  );
}

function parseVersion(version: string): [number, number] {
  const match = /(\d+)\.(\d+)/.exec(version);
  if (!match) return [0, 0];
  return [Number.parseInt(match[1] ?? "0", 10), Number.parseInt(match[2] ?? "0", 10)];
}

function atLeast(version: string, major: number, minor: number): boolean {
  const [actualMajor, actualMinor] = parseVersion(version);
  if (actualMajor > major) return true;
  if (actualMajor < major) return false;
  return actualMinor >= minor;
}

function checkBun(): DoctorCheck {
  const version = process.versions.bun ?? Bun.version ?? "0.0.0";
  if (atLeast(version, 1, 5)) {
    return {
      id: "bun",
      label: "Bun",
      status: "ok",
      detail: `Bun ${version} (>= 1.5 required)`,
    };
  }
  return {
    id: "bun",
    label: "Bun",
    status: "fail",
    detail: `Bun ${version} is older than 1.5`,
    remediation: "Upgrade Bun to 1.5 or newer: bun upgrade",
  };
}

function checkGit(): DoctorCheck {
  try {
    const result = Bun.spawnSync(["git", "--version"], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 2000,
    });
    const output = firstLine(result.stdout.toString()) || firstLine(result.stderr.toString());
    if (result.exitCode !== 0) {
      return {
        id: "git",
        label: "Git",
        status: "fail",
        detail: output || "git --version failed",
        remediation: "Install Git 2.30 or newer.",
      };
    }
    const version = output.replace(/^git version\s+/i, "");
    if (atLeast(version, 2, 30)) {
      return { id: "git", label: "Git", status: "ok", detail: output };
    }
    return {
      id: "git",
      label: "Git",
      status: "fail",
      detail: `${output} (2.30 or newer required)`,
      remediation: "Upgrade Git to 2.30 or newer.",
    };
  } catch (error) {
    return {
      id: "git",
      label: "Git",
      status: "fail",
      detail: error instanceof Error ? error.message : "git not found",
      remediation: "Install Git 2.30 or newer.",
    };
  }
}

function checkProject(projectRoot: string): DoctorCheck {
  const configPath = join(projectRoot, EKATOOLS_DIR, "project.json");
  if (!existsSync(configPath)) {
    return {
      id: "project",
      label: "Project",
      status: "warn",
      detail: "Project is not initialized in this directory",
      remediation: "Run `eka init` to initialize the project.",
    };
  }
  try {
    const config = readProjectConfig(projectRoot);
    return {
      id: "project",
      label: "Project",
      status: "ok",
      detail: `Initialized project ${config.name} (${config.id})`,
    };
  } catch (error) {
    return {
      id: "project",
      label: "Project",
      status: "fail",
      detail: error instanceof EkaError ? error.message : "Invalid project.json",
      remediation: "Fix .ekatools/project.json or re-initialize the project.",
    };
  }
}

function checkProviders(
  projectRoot: string,
  env: Record<string, string | undefined>,
  homeDir: string | undefined,
): DoctorCheck[] {
  const statuses = listProviderKeyStatus({
    projectRoot,
    env,
    ...(homeDir !== undefined ? { homeDir } : {}),
  });
  const specs = getProviderSpecs(homeDir ?? homedir());
  return statuses.map((status) => {
    const spec = specs[status.provider];
    if (!spec) {
      return {
        id: `provider:${status.provider}`,
        label: `${status.provider} API key`,
        status: "warn" as const,
        detail: `${status.envKey} configuration could not be inspected`,
      };
    }
    if (status.configured) {
      return {
        id: `provider:${status.provider}`,
        label: `${spec.label} API key`,
        status: "ok",
        detail: `${status.envKey} configured (${status.masked}, source ${status.source})`,
      };
    }
    return {
      id: `provider:${status.provider}`,
      label: `${spec.label} API key`,
      status: "warn",
      detail: `${status.envKey} missing`,
      remediation: `Run \`eka config set-key ${status.provider}\` or export ${status.envKey}.`,
    };
  });
}

async function checkOllama(fetchImpl: typeof fetch | undefined): Promise<DoctorCheck> {
  const url = "http://127.0.0.1:11434/api/tags";
  try {
    const fetcher = fetchImpl ?? fetch;
    const response = await fetcher(url, { signal: AbortSignal.timeout(1000) });
    if (response.ok) {
      return {
        id: "ollama",
        label: "Ollama",
        status: "ok",
        detail: `Ollama reachable at ${url}`,
      };
    }
    return {
      id: "ollama",
      label: "Ollama",
      status: "warn",
      detail: `Ollama returned HTTP ${response.status}`,
      remediation: "Start Ollama with `ollama serve` or use a cloud provider.",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    return {
      id: "ollama",
      label: "Ollama",
      status: "warn",
      detail: `Ollama not reachable (${message})`,
      remediation: "Start Ollama with `ollama serve` to enable local models.",
    };
  }
}

type AdapterStatus = {
  id: string;
  binary: string;
  available: boolean;
  version: string | null;
  installHint: string;
};

function adapterChecks(adapters: AdapterStatus[]): DoctorCheck[] {
  return adapters.map((adapter) => {
    if (adapter.available) {
      return {
        id: `adapter:${adapter.id}`,
        label: `Adapter ${adapter.id}`,
        status: "ok" as const,
        detail: `${adapter.binary} ${adapter.version ?? "unknown"}`,
      };
    }
    return {
      id: `adapter:${adapter.id}`,
      label: `Adapter ${adapter.id}`,
      status: "warn" as const,
      detail: `${adapter.binary} not found on PATH`,
      remediation: `Install ${adapter.id} with \`${adapter.installHint}\`, or use the built-in engine.`,
    };
  });
}

const AGENT_CLIS: Array<{ id: string; command: string }> = [
  { id: "opencode", command: "opencode" },
  { id: "claude", command: "claude" },
  { id: "cursor-agent", command: "cursor-agent" },
  { id: "aider", command: "aider" },
];

function checkAgentClis(): DoctorCheck[] {
  return AGENT_CLIS.map((agent) => {
    try {
      const result = Bun.spawnSync([agent.command, "--version"], {
        stdout: "pipe",
        stderr: "pipe",
        timeout: 2000,
      });
      if (result.exitCode === 0) {
        const detail = firstLine(result.stdout.toString()) || `${agent.command} detected`;
        return {
          id: `agent:${agent.id}`,
          label: `Agent ${agent.id}`,
          status: "ok",
          detail,
        };
      }
    } catch {
      // Missing binaries are reported as warnings below.
    }
    return {
      id: `agent:${agent.id}`,
      label: `Agent ${agent.id}`,
      status: "warn",
      detail: `${agent.command} not found on PATH`,
      remediation: `Install ${agent.id} to enable agent runs, or ignore for CLI-only usage.`,
    };
  });
}

function checkDeployTokens(env: Record<string, string | undefined>): DoctorCheck {
  const tokens = ["VERCEL_TOKEN", "NETLIFY_AUTH_TOKEN", "CLOUDFLARE_API_TOKEN"];
  const present = tokens.filter((name) => (env[name] ?? "").length > 0);
  if (present.length > 0) {
    return {
      id: "deploy",
      label: "Deploy tokens",
      status: "ok",
      detail: `Configured: ${present.join(", ")}`,
    };
  }
  return {
    id: "deploy",
    label: "Deploy tokens",
    status: "warn",
    detail: "No deploy tokens configured",
    remediation: "Set VERCEL_TOKEN or NETLIFY_AUTH_TOKEN when you are ready to deploy.",
  };
}

export async function runDoctor(opts: DoctorOptions): Promise<DoctorReport> {
  const env = opts.env ?? process.env;
  const adapters = await (opts.adapterDetector ? opts.adapterDetector() : detectAllAdapters());
  const checks: DoctorCheck[] = [
    checkBun(),
    checkGit(),
    checkProject(opts.projectRoot),
    ...checkProviders(opts.projectRoot, env, opts.homeDir),
    await checkOllama(opts.fetchImpl),
    ...checkAgentClis(),
    ...adapterChecks(adapters),
    checkDeployTokens(env),
  ];
  return {
    ok: checks.every((check) => check.status !== "fail"),
    version: APP_VERSION,
    checks,
  };
}

export function registerDoctorCommand(program: Command, ctx: CliContext): void {
  program
    .command("doctor")
    .description("Check runtime, project, providers, and agent CLIs")
    .action(async () => {
      const report = await runDoctor({
        projectRoot: ctx.io.cwd,
        env: ctx.io.env,
        homeDir: ctx.io.homeDir,
        ...(ctx.io.fetchImpl ? { fetchImpl: ctx.io.fetchImpl } : {}),
      });
      if (ctx.json) {
        writeJson(ctx, report);
      } else {
        writeHuman(ctx, formatDoctorHuman(report));
      }
      if (!report.ok) {
        throw new CliExitError(1, "Doctor found failing checks");
      }
    });
}
