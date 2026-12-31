import { isCancel, password } from "@clack/prompts";
import {
  getProviderSpecs,
  listProviderKeyStatus,
  type ProviderId,
  readProjectConfig,
  removeProviderKey,
  setProviderKey,
  writeProjectConfig,
} from "@ekatools/core";
import { EkaError, type ProjectConfig, projectConfigSchema } from "@ekatools/shared";
import type { Command } from "commander";
import type { CliContext } from "../context";
import { writeHuman, writeJson } from "../context";
import { formatProviderStatusHuman } from "../render/output";

function requireProvider(raw: string, homeDir: string): ProviderId {
  const specs = getProviderSpecs(homeDir);
  if (!(raw in specs)) {
    throw new EkaError("VALIDATION_ERROR", `Unknown provider "${raw}"`, {
      details: { supportedProviders: Object.keys(specs) },
      remediation: `Supported providers: ${Object.keys(specs).join(", ")}.`,
    });
  }
  return raw;
}

function formatIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): string[] {
  return issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
}

function parseConfigValue(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function getAtPath(config: ProjectConfig, dotPath: string | undefined): unknown {
  if (dotPath === undefined || dotPath.length === 0) return config;
  const segments = dotPath.split(".");
  let current: unknown = config;
  for (const segment of segments) {
    if (segment.length === 0) {
      throw new EkaError("VALIDATION_ERROR", `Invalid config path "${dotPath}"`, {
        remediation: "Use a dot path such as model.planner or budget.tokensPerRun.",
      });
    }
    if (typeof current !== "object" || current === null || !(segment in current)) {
      throw new EkaError("NOT_FOUND", `Unknown config path "${dotPath}"`, {
        details: { path: dotPath },
        remediation: "Run `eka config get` to inspect available fields.",
      });
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function setAtPath(config: ProjectConfig, dotPath: string, value: unknown): ProjectConfig {
  const segments = dotPath.split(".");
  if (segments.some((segment) => segment.length === 0)) {
    throw new EkaError("VALIDATION_ERROR", `Invalid config path "${dotPath}"`, {
      remediation: "Use a dot path such as model.planner or budget.tokensPerRun.",
    });
  }
  const clone = structuredClone(config) as unknown as Record<string, unknown>;
  let current: Record<string, unknown> = clone;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index] ?? "";
    const next = current[segment];
    if (typeof next !== "object" || next === null || Array.isArray(next)) {
      throw new EkaError("VALIDATION_ERROR", `Unknown config path "${dotPath}"`, {
        details: { path: dotPath },
        remediation: "Run `eka config get` to inspect available fields.",
      });
    }
    current = next as Record<string, unknown>;
  }
  const leaf = segments[segments.length - 1] ?? "";
  current[leaf] = value;
  const parsed = projectConfigSchema.safeParse(clone);
  if (!parsed.success) {
    throw new EkaError("VALIDATION_ERROR", "Invalid project configuration", {
      details: { issues: formatIssues(parsed.error.issues) },
      remediation: "Run `eka config get` to inspect valid fields and values.",
    });
  }
  return parsed.data;
}

async function resolveKeyInput(
  provider: ProviderId,
  keyArg: string | undefined,
  ctx: CliContext,
): Promise<string> {
  if (keyArg !== undefined) return keyArg;
  const fromEnv = ctx.io.env.EKA_KEY;
  if (fromEnv !== undefined && fromEnv.trim().length > 0) return fromEnv;
  if (process.stdin.isTTY) {
    const answer = await password({
      message: `Enter the API key for ${provider}`,
    });
    if (isCancel(answer)) {
      throw new EkaError("CANCELLED", "API key entry cancelled", { exitCode: 3 });
    }
    return answer;
  }
  const stdinText = await Bun.stdin.text();
  return stdinText.split(/\r?\n/)[0] ?? "";
}

export function registerConfigCommand(program: Command, ctx: CliContext): void {
  const config = program.command("config").description("Manage project config and provider keys");

  const showConfig = (dotPath: string | undefined) => {
    const current = readProjectConfig(ctx.io.cwd);
    const value = getAtPath(current, dotPath);
    if (ctx.json) {
      writeJson(ctx, value);
    } else if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      writeHuman(ctx, String(value));
    } else {
      writeHuman(ctx, JSON.stringify(value, null, 2));
    }
  };

  config
    .command("get [dotPath]")
    .description("Print the project config or a nested value")
    .action((dotPath: string | undefined) => {
      showConfig(dotPath);
    });

  config
    .command("list [dotPath]")
    .description("Alias of config get")
    .action((dotPath: string | undefined) => {
      showConfig(dotPath);
    });

  config
    .command("set <dotPath> <value>")
    .description("Set a config value and validate the merged config")
    .action((dotPath: string, rawValue: string) => {
      const current = readProjectConfig(ctx.io.cwd);
      const updated = setAtPath(current, dotPath, parseConfigValue(rawValue));
      writeProjectConfig(ctx.io.cwd, updated);
      if (ctx.json) {
        writeJson(ctx, updated);
      } else {
        writeHuman(ctx, `✓ Updated ${dotPath}`);
      }
    });

  config
    .command("set-key <provider> [key]")
    .description("Store a provider API key in the OS keychain or .ekatools/.env.local")
    .action(async (providerArg: string, keyArg: string | undefined) => {
      const provider = requireProvider(providerArg, ctx.io.homeDir);
      readProjectConfig(ctx.io.cwd);
      const key = await resolveKeyInput(provider, keyArg, ctx);
      const result = setProviderKey(provider, key, {
        projectRoot: ctx.io.cwd,
        homeDir: ctx.io.homeDir,
      });
      if (ctx.json) {
        writeJson(ctx, {
          provider,
          masked: result.masked,
          storage: result.storage,
          ...(result.fallbackReason !== undefined ? { fallbackReason: result.fallbackReason } : {}),
        });
      } else {
        const destination = result.storage === "keychain" ? "OS keychain" : ".ekatools/.env.local";
        const fallback = result.fallbackReason !== undefined ? ` (${result.fallbackReason})` : "";
        writeHuman(
          ctx,
          `✓ Stored ${provider} API key in ${destination}: ${result.masked}${fallback}`,
        );
      }
    });

  config
    .command("remove-key <provider>")
    .description("Remove a stored provider API key from the OS keychain and .ekatools/.env.local")
    .action((providerArg: string) => {
      const provider = requireProvider(providerArg, ctx.io.homeDir);
      readProjectConfig(ctx.io.cwd);
      const removed = removeProviderKey(provider, {
        projectRoot: ctx.io.cwd,
        homeDir: ctx.io.homeDir,
      });
      if (ctx.json) {
        writeJson(ctx, { provider, removed });
      } else {
        writeHuman(
          ctx,
          removed ? `✓ Removed ${provider} API key` : `! No stored ${provider} API key was found`,
        );
      }
    });

  config
    .command("list-keys")
    .description("List provider key statuses with masked values")
    .action(() => {
      readProjectConfig(ctx.io.cwd);
      const statuses = listProviderKeyStatus({
        projectRoot: ctx.io.cwd,
        env: ctx.io.env,
        homeDir: ctx.io.homeDir,
      });
      if (ctx.json) {
        writeJson(ctx, statuses);
      } else {
        writeHuman(ctx, formatProviderStatusHuman(statuses));
      }
    });
}
