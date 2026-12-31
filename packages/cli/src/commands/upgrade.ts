import { spawnSync } from "node:child_process";
import { APP_VERSION, EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";

export type UpgradeChannel = "pre-release" | "release";

export const DEFAULT_UPGRADE_REPOSITORY = "Rezkymaulanaidh/ekatools";

export interface UpgradeOptions {
  channel?: string;
  repository?: string;
  currentVersion?: string;
  fetchImpl?: typeof fetch;
}

export interface UpgradeCheckResult {
  current: string;
  latest: string;
  updateAvailable: boolean;
  newerInstalled: boolean;
  channel: UpgradeChannel;
  installCommand: string;
}

export interface UpgradeRunnerResult {
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

export type UpgradeRunner = (command: string) => UpgradeRunnerResult | Promise<UpgradeRunnerResult>;

export interface UpgradeRunOptions extends UpgradeOptions {
  dryRun?: boolean;
  installedBinary?: boolean | (() => boolean);
  runner?: UpgradeRunner;
}

export interface UpgradeRunResult extends UpgradeCheckResult {
  dryRun: boolean;
  updated: boolean;
  installerOutput?: { stdout: string; stderr: string };
}

interface UpgradeCommandOptions {
  check?: boolean;
  channel?: string;
  dryRun?: boolean;
}

interface ParsedVersion {
  core: [number, number, number];
  prerelease: string[] | null;
}

const CHANNEL_ALIASES: Record<string, UpgradeChannel> = {
  "pre-release": "pre-release",
  prerelease: "pre-release",
  beta: "pre-release",
  pre: "pre-release",
  release: "release",
  stable: "release",
  latest: "release",
};

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function parseVersion(rawVersion: string): ParsedVersion {
  const normalized = rawVersion.trim().replace(/^v/i, "").split("+")[0] ?? "";
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(normalized);
  if (!match) {
    throw new EkaError("VALIDATION_ERROR", `Invalid release version "${rawVersion}".`);
  }
  const [, major, minor, patch, prerelease] = match;
  return {
    core: [Number(major), Number(minor), Number(patch)],
    prerelease: prerelease ? prerelease.split(".") : null,
  };
}

export function compareVersions(left: string, right: string): -1 | 0 | 1 {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let index = 0; index < 3; index += 1) {
    const leftPart = a.core[index] ?? 0;
    const rightPart = b.core[index] ?? 0;
    if (leftPart < rightPart) return -1;
    if (leftPart > rightPart) return 1;
  }
  if (a.prerelease === null && b.prerelease === null) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;

  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined && rightPart === undefined) break;
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      const leftNumber = Number(leftPart);
      const rightNumber = Number(rightPart);
      if (leftNumber < rightNumber) return -1;
      if (leftNumber > rightNumber) return 1;
      continue;
    }
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

export function normalizeUpgradeChannel(raw?: string): UpgradeChannel {
  const candidate = (raw?.trim() || "pre-release").toLowerCase();
  const channel = CHANNEL_ALIASES[candidate];
  if (!channel) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Unknown release channel "${raw}". Use pre-release or release.`,
      { remediation: "Pass --channel pre-release or --channel release." },
    );
  }
  return channel;
}

function normalizeRepository(raw?: string): string {
  const repository = raw?.trim() || DEFAULT_UPGRADE_REPOSITORY;
  if (!REPOSITORY_PATTERN.test(repository)) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Invalid GitHub repository "${repository}". Expected owner/name.`,
      {
        remediation: `Set EKA_REPOSITORY to a valid owner/name such as ${DEFAULT_UPGRADE_REPOSITORY}.`,
      },
    );
  }
  return repository;
}

export function buildUpgradeCommand(repository: string, channel: UpgradeChannel): string {
  return `curl -fsSL https://raw.githubusercontent.com/${repository}/main/install.sh | bash -s -- upgrade --channel ${channel}`;
}

export function isInstalledEkaBinary(execPath = process.execPath): boolean {
  const name = execPath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return name === "eka" || name === "eka.exe";
}

async function fetchLatestVersion(
  repository: string,
  channel: UpgradeChannel,
  fetchImpl: typeof fetch | undefined,
): Promise<string> {
  const fetcher = fetchImpl ?? fetch;
  const apiBase = `https://api.github.com/repos/${repository}`;
  const url =
    channel === "release" ? `${apiBase}/releases/latest` : `${apiBase}/releases?per_page=100`;

  let response: Response;
  try {
    response = await fetcher(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "ekatools",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new EkaError(
      "INTERNAL_ERROR",
      `Could not fetch release information from GitHub: ${message}`,
      {
        remediation: "Check your network connection and try again.",
        cause: error,
      },
    );
  }

  if (!response.ok) {
    if (channel === "release" && response.status === 404) {
      throw new EkaError(
        "NOT_FOUND",
        "No stable release is available yet. Choose the pre-release channel or pass --channel pre-release.",
        { remediation: "Use --channel pre-release or wait for a stable release." },
      );
    }
    throw new EkaError(
      "INTERNAL_ERROR",
      `GitHub release lookup failed (HTTP ${response.status}).`,
      {
        remediation: "Check your network connection and try again.",
      },
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new EkaError("INTERNAL_ERROR", "GitHub returned an invalid release response.", {
      remediation: "Try again later, or install with install.sh directly.",
      cause: error,
    });
  }

  let tag: unknown;
  if (channel === "release") {
    tag = body && typeof body === "object" && "tag_name" in body ? body.tag_name : undefined;
  } else {
    if (!Array.isArray(body)) {
      throw new EkaError("INTERNAL_ERROR", "GitHub returned an invalid release list.");
    }
    const release = body.find(
      (entry): entry is { tag_name: string; prerelease?: boolean; draft?: boolean } =>
        Boolean(
          entry &&
            typeof entry === "object" &&
            "tag_name" in entry &&
            typeof entry.tag_name === "string" &&
            "prerelease" in entry &&
            entry.prerelease === true &&
            !("draft" in entry && entry.draft === true),
        ),
    );
    if (!release) {
      throw new EkaError(
        "NOT_FOUND",
        "No pre-release has been published yet. Use --channel release or install with --tag <tag>.",
        { remediation: "Use --channel release or install a specific tag with install.sh." },
      );
    }
    tag = release.tag_name;
  }

  if (typeof tag !== "string" || !/^v?\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.-]+)?$/.test(tag)) {
    throw new EkaError(
      "INTERNAL_ERROR",
      `GitHub returned an unexpected release tag "${String(tag)}".`,
      { remediation: "Try again later, or install with install.sh directly." },
    );
  }
  const normalized = tag.replace(/^v/i, "");
  parseVersion(normalized);
  return normalized;
}

export async function checkForUpdate(options: UpgradeOptions = {}): Promise<UpgradeCheckResult> {
  const channel = normalizeUpgradeChannel(options.channel);
  const repository = normalizeRepository(options.repository);
  const current = (options.currentVersion ?? APP_VERSION).replace(/^v/i, "");
  const latest = await fetchLatestVersion(repository, channel, options.fetchImpl);
  const comparison = compareVersions(current, latest);
  return {
    current,
    latest,
    updateAvailable: comparison < 0,
    newerInstalled: comparison > 0,
    channel,
    installCommand: buildUpgradeCommand(repository, channel),
  };
}

function defaultRunner(command: string): UpgradeRunnerResult {
  const result = spawnSync("bash", ["-c", command], {
    encoding: "utf8",
    env: process.env,
  });
  if (result.error) {
    return { exitCode: 1, stdout: result.stdout ?? "", stderr: result.error.message };
  }
  return {
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

export async function executeUpgrade(options: UpgradeRunOptions = {}): Promise<UpgradeRunResult> {
  const channel = normalizeUpgradeChannel(options.channel);
  const repository = normalizeRepository(options.repository);
  const installed =
    typeof options.installedBinary === "function"
      ? options.installedBinary()
      : (options.installedBinary ?? isInstalledEkaBinary());

  if (!options.dryRun && !installed) {
    throw new EkaError(
      "VALIDATION_ERROR",
      "eka upgrade only works from an installed standalone binary.",
      {
        remediation:
          "Install ekatools with install.sh, or run `eka upgrade --dry-run` to preview the installer command.",
      },
    );
  }

  const check = await checkForUpdate({
    channel,
    repository,
    currentVersion: options.currentVersion,
    fetchImpl: options.fetchImpl,
  });

  if (options.dryRun) {
    return { ...check, dryRun: true, updated: false };
  }
  if (check.newerInstalled) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Installed version v${check.current} is newer than the latest ${check.channel} release v${check.latest}.`,
      {
        remediation:
          "Downgrade explicitly with install.sh downgrade <version>, or choose another channel.",
        details: check,
      },
    );
  }
  if (!check.updateAvailable) {
    return { ...check, dryRun: false, updated: false };
  }

  const runner = options.runner ?? defaultRunner;
  const result = await runner(check.installCommand);
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (result.exitCode !== 0) {
    throw new EkaError("INTERNAL_ERROR", `Upgrade failed with exit code ${result.exitCode}.`, {
      details: { exitCode: result.exitCode, stdout, stderr },
      remediation: `Run the installer manually: ${check.installCommand}`,
    });
  }

  return {
    ...check,
    dryRun: false,
    updated: true,
    installerOutput: { stdout, stderr },
  };
}

function printCheckResult(ctx: CliContext, result: UpgradeCheckResult): void {
  if (result.updateAvailable) {
    writeHuman(ctx, `Update available: v${result.current} → v${result.latest} (${result.channel})`);
    writeHuman(ctx, `Install: ${result.installCommand}`);
    return;
  }
  if (result.newerInstalled) {
    writeHuman(
      ctx,
      `Installed v${result.current} is newer than the latest ${result.channel} release v${result.latest}.`,
    );
    return;
  }
  writeHuman(ctx, `${pc.green("✓")} ekatools v${result.current} is up to date (${result.channel})`);
}

export function registerUpgradeCommand(program: Command, ctx: CliContext): void {
  program
    .command("upgrade")
    .description("Check for or install the latest ekatools release")
    .option("--check", "check for an update without installing")
    .option("--channel <channel>", "release channel: pre-release or release")
    .option("--dry-run", "print the install command without running it")
    .action(async (opts: UpgradeCommandOptions) => {
      const channel = opts.channel ?? ctx.io.env.EKA_CHANNEL;
      const repository = ctx.io.env.EKA_REPOSITORY;

      if (opts.check) {
        const result = await checkForUpdate({
          channel,
          repository,
          fetchImpl: ctx.io.fetchImpl,
        });
        if (ctx.json) {
          writeJson(ctx, result);
        } else {
          printCheckResult(ctx, result);
        }
        return;
      }

      const result = await executeUpgrade({
        channel,
        repository,
        dryRun: opts.dryRun === true,
        fetchImpl: ctx.io.fetchImpl,
      });
      if (ctx.json) {
        writeJson(ctx, result);
        return;
      }
      if (result.dryRun) {
        writeHuman(ctx, `Release channel: ${result.channel}`);
        if (result.updateAvailable) {
          writeHuman(ctx, `Update available: v${result.current} → v${result.latest}`);
        } else if (result.newerInstalled) {
          writeHuman(
            ctx,
            `Installed v${result.current} is newer than the latest release v${result.latest}.`,
          );
        } else {
          writeHuman(ctx, `Installed v${result.current} is up to date.`);
        }
        writeHuman(ctx, `Install command: ${result.installCommand}`);
        writeHuman(ctx, "Dry run: not executed.");
        return;
      }
      if (result.updated) {
        writeHuman(
          ctx,
          `${pc.green("✓")} Upgraded ekatools v${result.current} → v${result.latest} (${result.channel})`,
        );
        const stdout = result.installerOutput?.stdout.trim();
        const stderr = result.installerOutput?.stderr.trim();
        if (stdout) writeHuman(ctx, stdout);
        if (stderr) writeHuman(ctx, stderr);
        return;
      }
      writeHuman(
        ctx,
        `${pc.green("✓")} ekatools v${result.current} is up to date (${result.channel})`,
      );
    });
}
