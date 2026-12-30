import { existsSync } from "node:fs";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";

export type BuiltinDeployProviderId = "vercel" | "netlify" | "cloudflare";

export type DeployProviderId = string;

export interface DeployUploadInput {
  outputDir: string;
  siteId?: string;
  projectName?: string;
  prod: boolean;
}

export interface DeployProviderSpec {
  id: DeployProviderId;
  label: string;
  cliBinary: string;
  tokenEnvKey: string;
  extraConfigKeys: string[];
  defaultOutputDir: string;
  buildArgs(projectDir?: string): string[];
  uploadArgs(input: DeployUploadInput): string[];
  urlPattern: RegExp;
  statusApi?: (deploymentId: string) => string;
  /** Provider config keys required by the rollback API, in addition to the token. */
  rollbackConfigKeys: string[];
  /** Build the provider API URL that restores a previous deployment. */
  rollbackApi(input: {
    deploymentId: string;
    config: Record<string, string | undefined>;
  }): string | null;
  /** Optional parser for provider deployment ids printed by the plugin CLI. */
  deployIdPattern?: RegExp;
}

const VERSION_ARGS = ["--version"];

function packageManager(projectDir: string): string {
  const lockfiles: ReadonlyArray<[string, string]> = [
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"],
    ["package-lock.json", "npm"],
  ];
  for (const [lockfile, manager] of lockfiles) {
    if (existsSync(join(projectDir, lockfile))) return manager;
  }
  return "npm";
}

/**
 * `bun run build` when the project declares a build script, falling back to
 * `bunx <framework> build`-style detection is out of scope: the command is
 * overridable on every deploy, so the default stays a single, predictable
 * "run the package's build script" step.
 */
function defaultBuildArgs(projectDir?: string): string[] {
  const dir = projectDir ?? ".";
  const manager = packageManager(dir);
  return [manager, "run", "build"];
}

export const DEPLOY_PROVIDER_SPECS: Record<BuiltinDeployProviderId, DeployProviderSpec> = {
  vercel: {
    id: "vercel",
    label: "Vercel",
    cliBinary: "vercel",
    tokenEnvKey: "VERCEL_TOKEN",
    extraConfigKeys: [],
    defaultOutputDir: "dist",
    buildArgs: defaultBuildArgs,
    uploadArgs(input) {
      const args = ["deploy", "--yes", "--token", "<token>"];
      if (input.prod) args.splice(1, 0, "--prod");
      // Vercel infers the project from the linked directory; the prebuilt
      // output directory is passed positionally when it is not the default.
      if (input.outputDir.length > 0) args.push(input.outputDir);
      return args;
    },
    urlPattern: /https?:\/\/[^\s"']+\.vercel\.app[^\s"']*/,
    statusApi: (deploymentId) => `https://api.vercel.com/v13/deployments/${deploymentId}`,
    rollbackConfigKeys: ["VERCEL_PROJECT_ID"],
    rollbackApi({ deploymentId, config }) {
      const projectId = config.VERCEL_PROJECT_ID?.trim();
      if (!projectId) return null;
      return `https://api.vercel.com/v1/projects/${encodeURIComponent(projectId)}/rollback/${encodeURIComponent(deploymentId)}`;
    },
  },
  netlify: {
    id: "netlify",
    label: "Netlify",
    cliBinary: "netlify",
    tokenEnvKey: "NETLIFY_AUTH_TOKEN",
    extraConfigKeys: ["NETLIFY_SITE_ID"],
    defaultOutputDir: "dist",
    buildArgs: defaultBuildArgs,
    uploadArgs(input) {
      const args = ["deploy", "--dir", input.outputDir];
      if (input.prod) args.push("--prod");
      if (input.siteId !== undefined && input.siteId.length > 0) {
        args.push("--site", input.siteId);
      }
      return args;
    },
    urlPattern: /https?:\/\/[^\s"']+\.netlify\.app[^\s"']*/,
    statusApi: (deploymentId) => `https://api.netlify.com/api/v1/deploys/${deploymentId}`,
    rollbackConfigKeys: ["NETLIFY_SITE_ID"],
    rollbackApi({ deploymentId, config }) {
      const siteId = config.NETLIFY_SITE_ID?.trim();
      if (!siteId) return null;
      return `https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}/deploys/${encodeURIComponent(deploymentId)}/restore`;
    },
  },
  cloudflare: {
    id: "cloudflare",
    label: "Cloudflare Pages",
    cliBinary: "wrangler",
    tokenEnvKey: "CLOUDFLARE_API_TOKEN",
    extraConfigKeys: ["CLOUDFLARE_ACCOUNT_ID"],
    defaultOutputDir: "dist",
    buildArgs: defaultBuildArgs,
    uploadArgs(input) {
      // `wrangler pages deploy` always publishes to the project's production
      // environment; branch previews are selected with `--branch`.
      const args = ["pages", "deploy", input.outputDir];
      if (input.projectName !== undefined && input.projectName.length > 0) {
        args.push("--project-name", input.projectName);
      }
      if (!input.prod) args.push("--branch", "preview");
      return args;
    },
    urlPattern: /https?:\/\/[^\s"']+\.pages\.dev[^\s"']*/,
    statusApi: (deploymentId) =>
      `https://api.cloudflare.com/client/v4/pages/deployments/${deploymentId}`,
    rollbackConfigKeys: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_PROJECT_NAME"],
    rollbackApi({ deploymentId, config }) {
      const accountId = config.CLOUDFLARE_ACCOUNT_ID?.trim();
      const projectName = config.CLOUDFLARE_PROJECT_NAME?.trim();
      if (!accountId || !projectName) return null;
      return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(projectName)}/deployments/${encodeURIComponent(deploymentId)}/rollback`;
    },
  },
};

/** First executable named `binary` found in the PATH-like string. */
export function findOnPath(binary: string, pathEnv: string): string | null {
  for (const dir of pathEnv.split(":")) {
    if (dir.length === 0) continue;
    const candidate = join(dir, binary);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export interface DetectProviderCliOptions {
  pathEnv?: string;
  /** Injected for tests; defaults to Bun.spawn. */
  spawnImpl?: typeof Bun.spawn;
  timeoutMs?: number;
}

/**
 * Locate the provider CLI on PATH and read its version. `Bun.which` is not
 * injectable, so the PATH is searched manually (the codebase learned this in
 * the preview/adapters work).
 */
export function builtinDeployProviderSpec(
  provider: DeployProviderId,
): DeployProviderSpec | undefined {
  return (DEPLOY_PROVIDER_SPECS as Record<string, DeployProviderSpec | undefined>)[provider];
}

export function requireBuiltinDeployProviderSpec(provider: DeployProviderId): DeployProviderSpec {
  const spec = builtinDeployProviderSpec(provider);
  if (spec === undefined) {
    throw new EkaError("VALIDATION_ERROR", `Unknown deploy provider: ${provider}`, {
      details: {
        provider,
        supported: Object.keys(DEPLOY_PROVIDER_SPECS),
      },
    });
  }
  return spec;
}

export async function detectDeployProviderSpecCli(
  spec: DeployProviderSpec,
  opts: DetectProviderCliOptions = {},
): Promise<{ available: boolean; version: string | null }> {
  const pathEnv = opts.pathEnv ?? process.env.PATH ?? "";
  const binaryPath = findOnPath(spec.cliBinary, pathEnv);
  if (binaryPath === null) return { available: false, version: null };
  const spawn = opts.spawnImpl ?? Bun.spawn;
  try {
    const proc = spawn([binaryPath, ...VERSION_ARGS], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    }, opts.timeoutMs ?? 10_000);
    try {
      const exitCode = await proc.exited;
      if (exitCode !== 0) return { available: true, version: null };
      const stdout = await new Response(proc.stdout).text();
      const stderr = await new Response(proc.stderr).text();
      const text = `${stdout}\n${stderr}`.trim();
      const firstLine = text.split("\n")[0]?.trim() ?? "";
      return { available: true, version: firstLine.length > 0 ? firstLine : null };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { available: true, version: null };
  }
}

export async function detectProviderCli(
  provider: DeployProviderId,
  opts: DetectProviderCliOptions = {},
): Promise<{ available: boolean; version: string | null }> {
  const spec = builtinDeployProviderSpec(provider);
  if (spec === undefined) return { available: false, version: null };
  return detectDeployProviderSpecCli(spec, opts);
}

/** Extract the first deployment URL from CLI output. */
export function parseDeployUrl(output: string, provider: DeployProviderId): string | null {
  const spec = builtinDeployProviderSpec(provider);
  if (spec === undefined) return null;
  return parseDeployUrlWithSpec(output, spec);
}

export function parseDeployUrlWithSpec(output: string, spec: DeployProviderSpec): string | null {
  if (spec.urlPattern.global) spec.urlPattern.lastIndex = 0;
  const match = spec.urlPattern.exec(output);
  return match === null ? null : (match[0] ?? null);
}

/** Deployment id printed by each CLI, when present. */
export function parseDeployProviderId(output: string, provider: DeployProviderId): string | null {
  const patterns: Record<BuiltinDeployProviderId, RegExp> = {
    vercel: /Deployment id:\s*(\S+)/i,
    netlify: /Deploy ID:\s*(\S+)/i,
    cloudflare: /Deployment ID:\s*(\S+)/i,
  };
  const pattern = (patterns as Record<string, RegExp | undefined>)[provider];
  if (pattern === undefined) return null;
  const match = pattern.exec(output);
  return match === null ? null : (match[1] ?? null);
}

export function parseDeployProviderIdWithSpec(
  output: string,
  spec: DeployProviderSpec,
): string | null {
  if (spec.deployIdPattern === undefined) return parseDeployProviderId(output, spec.id);
  if (spec.deployIdPattern.global) spec.deployIdPattern.lastIndex = 0;
  const match = spec.deployIdPattern.exec(output);
  if (match === null) return null;
  return match[1] ?? match[0] ?? null;
}
