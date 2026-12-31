import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ProjectConfig,
  TaskCheckDto,
  TaskDto,
  TaskVerificationSummary,
  VerificationCheckKind,
  VerificationEvidenceDto,
  VerificationRunDto,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import {
  createVerificationRun,
  getLatestVerificationRun,
  insertVerificationEvidence,
  listTaskChecks,
  syncTaskChecks,
  updateTaskCheck,
  updateVerificationRun,
} from "../db/repositories/verification";
import type { Database } from "../db/schema";
import { redactSecrets } from "../export/secret-scan";
import { detectMonorepo, getAffectedPackages } from "../monorepo";
import { detectProject } from "../projects/detect";

export const VERIFICATION_KINDS: readonly VerificationCheckKind[] = [
  "lint",
  "typecheck",
  "test",
  "build",
  "custom",
];

export interface VerificationCommand {
  kind: VerificationCheckKind;
  command: string;
  timeoutSeconds: number;
  cwd?: string;
}

export interface VerificationExecutorOptions {
  cwd: string;
  timeoutMs: number;
}

export interface VerificationExecutorResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut?: boolean;
}

export type VerificationExecutor = (
  command: string,
  options: VerificationExecutorOptions,
) => VerificationExecutorResult;

export interface DefinitionOfDoneResult {
  ok: boolean;
  requiredChecks: VerificationCheckKind[];
  missingChecks: VerificationCheckKind[];
  failedChecks: VerificationCheckKind[];
  changedFiles: number;
  maxChangedFiles: number | null;
  coverage: number | null;
  coverageDelta: number | null;
  minCoverageDelta: number | null;
  acceptanceCriteria: number;
  passedAcceptanceChecks: number;
  unmet: string[];
}

export interface RunVerificationInput {
  db: Kysely<Database>;
  projectId: string;
  task: TaskDto;
  config: ProjectConfig;
  cwd: string;
  runId?: string | null;
  commands?: VerificationCommand[];
  changedFiles?: string[];
  executor?: VerificationExecutor;
  now?: () => Date;
}

export interface VerificationResult {
  commands: VerificationCommand[];
  run: VerificationRunDto;
  evidence: VerificationEvidenceDto[];
  checks: TaskCheckDto[];
  definitionOfDone: DefinitionOfDoneResult;
}

const MAX_OUTPUT_CHARS = 20_000;

function decoder(): TextDecoder {
  return new TextDecoder();
}

function packageRunner(packageManager: string | null): { run: string; exec: string } {
  switch (packageManager) {
    case "bun":
      return { run: "bun run", exec: "bunx" };
    case "pnpm":
      return { run: "pnpm run", exec: "pnpm exec" };
    case "yarn":
      return { run: "yarn", exec: "yarn" };
    default:
      return { run: "npm run", exec: "npx" };
  }
}

function readScripts(rootPath: string): Record<string, string> {
  const path = join(rootPath, "package.json");
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { scripts?: unknown };
    if (parsed.scripts === null || typeof parsed.scripts !== "object") return {};
    const scripts: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed.scripts as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim().length > 0) scripts[key] = value;
    }
    return scripts;
  } catch {
    return {};
  }
}

export function detectVerificationCommands(
  rootPath: string,
  config?: Pick<ProjectConfig, "verification">,
  runnerRoot: string = rootPath,
): VerificationCommand[] {
  const timeoutSeconds = config?.verification.timeoutSeconds ?? 600;
  const detection = detectProject(runnerRoot);
  const runner = packageRunner(detection.packageManager);
  const scripts = readScripts(rootPath);
  const commands: VerificationCommand[] = [];
  const add = (kind: VerificationCheckKind, command: string): void => {
    commands.push({ kind, command, timeoutSeconds });
  };

  if (scripts.lint) add("lint", `${runner.run} lint`);
  if (scripts.typecheck) {
    add("typecheck", `${runner.run} typecheck`);
  } else if (existsSync(join(rootPath, "tsconfig.json"))) {
    add("typecheck", `${runner.exec} tsc --noEmit`);
  }
  if (scripts.test) {
    add("test", `${runner.run} test`);
  } else if (rootPath === runnerRoot && detection.testRunner !== null) {
    add(
      "test",
      detection.testRunner === "vitest" ? `${runner.exec} vitest run` : `${runner.run} test`,
    );
  }
  if (scripts.build) add("build", `${runner.run} build`);
  return commands;
}

export function resolvePackageVerificationCommands(
  rootPath: string,
  config: ProjectConfig,
  changedFiles?: string[],
): VerificationCommand[] {
  const verification = config.verification;
  if (!verification.enabled) return [];
  if (verification.commands.length > 0) {
    return verification.commands.map((entry) => ({
      kind: entry.kind,
      command: entry.command,
      timeoutSeconds: entry.timeoutSeconds ?? verification.timeoutSeconds,
    }));
  }
  if (!config.monorepo.enabled) return [];
  const info = detectMonorepo(rootPath, config.monorepo);
  if (info.packages.length === 0) return [];
  const affected =
    config.monorepo.affectedOnly && changedFiles !== undefined && changedFiles.length > 0
      ? new Set(getAffectedPackages(info, changedFiles))
      : null;
  const selected = info.packages.filter((pkg) => affected === null || affected.has(pkg.id));
  const commands: VerificationCommand[] = [];
  for (const pkg of selected) {
    const pkgDir = join(rootPath, pkg.dir);
    for (const command of detectVerificationCommands(pkgDir, config, rootPath)) {
      commands.push({ ...command, cwd: pkg.dir });
    }
  }
  return commands;
}

export function resolveVerificationCommands(
  rootPath: string,
  config: ProjectConfig,
  changedFiles?: string[],
): VerificationCommand[] {
  const verification = config.verification;
  if (!verification.enabled) return [];
  if (verification.commands.length > 0) {
    return verification.commands.map((entry) => ({
      kind: entry.kind,
      command: entry.command,
      timeoutSeconds: entry.timeoutSeconds ?? verification.timeoutSeconds,
    }));
  }
  if (config.monorepo.enabled) {
    const packageCommands = resolvePackageVerificationCommands(rootPath, config, changedFiles);
    if (packageCommands.length > 0) return packageCommands;
  }
  return detectVerificationCommands(rootPath, config);
}

export function defaultVerificationExecutor(
  command: string,
  options: VerificationExecutorOptions,
): VerificationExecutorResult {
  const startedAt = performance.now();
  try {
    const result = Bun.spawnSync(["/bin/sh", "-c", command], {
      cwd: options.cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      timeout: options.timeoutMs,
    });
    const stdout = decoder().decode(result.stdout);
    const stderr = decoder().decode(result.stderr);
    const timedOut = result.exitCode === null;
    return {
      exitCode: result.exitCode,
      stdout,
      stderr,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      timedOut,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const timedOut = /timed?\s*out|timeout/i.test(message);
    return {
      exitCode: null,
      stdout: "",
      stderr: message,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      timedOut,
    };
  }
}

function gitOutput(cwd: string, args: string[]): string | null {
  try {
    const result = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    if (result.exitCode !== 0) return null;
    return decoder().decode(result.stdout);
  } catch {
    return null;
  }
}

function collectDiffStats(
  cwd: string,
  baseSha: string | null,
): { changedFilesCount: number; additions: number; deletions: number } {
  const base = baseSha ?? "HEAD";
  const diff = gitOutput(cwd, ["diff", "--numstat", base]) ?? "";
  const changed = new Set<string>();
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split("\n")) {
    if (line.trim().length === 0) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const [added, removed, file] = parts;
    changed.add(file ?? "");
    additions += added !== "-" ? Number(added) || 0 : 0;
    deletions += removed !== "-" ? Number(removed) || 0 : 0;
  }
  const untracked = gitOutput(cwd, ["ls-files", "--others", "--exclude-standard"]) ?? "";
  for (const line of untracked.split("\n")) {
    if (line.trim().length === 0) continue;
    changed.add(line.trim());
    const filePath = join(cwd, line.trim());
    if (existsSync(filePath)) {
      try {
        const content = readFileSync(filePath, "utf8");
        additions += content.length === 0 ? 0 : content.split("\n").length;
      } catch {
        // Ignore unreadable untracked files.
      }
    }
  }
  return { changedFilesCount: changed.size, additions, deletions };
}

export function parseCoveragePercent(output: string): number | null {
  const patterns = [
    /All files\s*\|\s*([\d.]+)/i,
    /(?:statements|lines|functions|branches)\s*:\s*([\d.]+)\s*%/i,
    /coverage[^0-9\n]{0,20}([\d.]+)\s*%/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(output);
    if (match?.[1]) {
      const value = Number(match[1]);
      if (Number.isFinite(value)) return value;
    }
  }
  return null;
}

function previousCoveragePercent(run: VerificationRunDto | null): number | null {
  if (!run || run.coverage === null || typeof run.coverage !== "object") return null;
  const percent = (run.coverage as { percent?: unknown }).percent;
  return typeof percent === "number" && Number.isFinite(percent) ? percent : null;
}

function truncateOutput(text: string): string {
  const redacted = redactSecrets(text);
  if (redacted.length <= MAX_OUTPUT_CHARS) return redacted;
  return redacted.slice(redacted.length - MAX_OUTPUT_CHARS);
}

function summarizeOutput(result: VerificationExecutorResult, command: VerificationCommand): string {
  if (result.timedOut) {
    return `Timed out after ${command.timeoutSeconds}s`;
  }
  const firstLine = `${result.stdout}\n${result.stderr}`
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine) return firstLine.slice(0, 300);
  return result.exitCode === 0
    ? `${command.command} passed`
    : `${command.command} exited with code ${result.exitCode ?? "unknown"}`;
}

function buildDefinitionOfDone(
  config: ProjectConfig,
  task: TaskDto,
  run: VerificationRunDto,
  evidence: VerificationEvidenceDto[],
  previousRun: VerificationRunDto | null,
  checks: TaskCheckDto[],
): DefinitionOfDoneResult {
  const dod = config.definitionOfDone;
  const requiredChecks = [...dod.requiredChecks];
  const missingChecks: VerificationCheckKind[] = [];
  const failedChecks: VerificationCheckKind[] = [];
  const unmet: string[] = [];

  for (const kind of requiredChecks) {
    const matching = evidence.filter((entry) => entry.kind === kind);
    if (matching.length === 0) {
      missingChecks.push(kind);
      unmet.push(`Required check "${kind}" is missing`);
      continue;
    }
    if (!matching.every((entry) => entry.status === "passed" || entry.status === "skipped")) {
      failedChecks.push(kind);
      unmet.push(`Required check "${kind}" did not pass`);
    }
  }

  if (dod.maxChangedFiles !== null && run.changedFilesCount > dod.maxChangedFiles) {
    unmet.push(`Changed ${run.changedFilesCount} files, above the limit of ${dod.maxChangedFiles}`);
  }

  const coveragePercent =
    run.coverage !== null &&
    typeof run.coverage === "object" &&
    typeof (run.coverage as { percent?: unknown }).percent === "number"
      ? ((run.coverage as { percent: number }).percent ?? null)
      : null;
  let coverageDelta: number | null = null;
  if (coveragePercent !== null) {
    const baseline = previousCoveragePercent(previousRun) ?? 0;
    coverageDelta = Number((coveragePercent - baseline).toFixed(2));
  }
  if (dod.minCoverageDelta !== null) {
    if (coverageDelta === null) {
      unmet.push(`Coverage is required to evaluate a minimum delta of ${dod.minCoverageDelta}%`);
    } else if (coverageDelta < dod.minCoverageDelta) {
      unmet.push(`Coverage delta ${coverageDelta}% is below the required ${dod.minCoverageDelta}%`);
    }
  }

  if (dod.requireAcceptanceCriteria && task.acceptance.length === 0) {
    unmet.push("Task has no acceptance criteria");
  }

  const passedAcceptanceChecks = checks.filter((check) => check.status === "passed").length;
  return {
    ok: unmet.length === 0,
    requiredChecks,
    missingChecks,
    failedChecks,
    changedFiles: run.changedFilesCount,
    maxChangedFiles: dod.maxChangedFiles,
    coverage: coveragePercent,
    coverageDelta,
    minCoverageDelta: dod.minCoverageDelta,
    acceptanceCriteria: task.acceptance.length,
    passedAcceptanceChecks,
    unmet,
  };
}

export async function runAndEvaluateVerification(
  input: RunVerificationInput,
): Promise<VerificationResult> {
  const now = input.now ?? (() => new Date());
  const executor = input.executor ?? defaultVerificationExecutor;
  const commands =
    input.commands ?? resolveVerificationCommands(input.cwd, input.config, input.changedFiles);
  const previousRun = (await getLatestVerificationRun(input.db, input.task.id)) ?? null;
  await syncTaskChecks(input.db, input.task, now());

  let run = await createVerificationRun(input.db, {
    projectId: input.projectId,
    taskId: input.task.id,
    runId: input.runId ?? null,
    status: "running",
    createdAt: now().toISOString(),
  });

  const evidence: VerificationEvidenceDto[] = [];
  for (const command of commands) {
    const result = executor(command.command, {
      cwd: command.cwd ? join(input.cwd, command.cwd) : input.cwd,
      timeoutMs: command.timeoutSeconds * 1000,
    });
    const status =
      result.timedOut === true
        ? "failed"
        : result.exitCode === 0
          ? "passed"
          : result.exitCode === null
            ? "error"
            : "failed";
    const createdAt = now().toISOString();
    const entry = await insertVerificationEvidence(input.db, {
      projectId: input.projectId,
      taskId: input.task.id,
      runId: input.runId ?? null,
      verificationRunId: run.id,
      kind: command.kind,
      command: command.command,
      status,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      summary: summarizeOutput(result, command),
      output: truncateOutput(
        [`$ ${command.command}`, result.stdout, result.stderr].filter(Boolean).join("\n"),
      ),
      createdAt,
    });
    evidence.push(entry);
  }

  const combinedOutput = evidence.map((entry) => entry.output).join("\n");
  const coveragePercent = parseCoveragePercent(combinedOutput);
  const stats = collectDiffStats(input.cwd, input.task.baseSha);
  const coverage = coveragePercent !== null ? { percent: coveragePercent } : null;

  const testEvidence = evidence.find((entry) => entry.kind === "test");
  const failureEvidence = evidence.find(
    (entry) => entry.kind === "lint" || entry.kind === "typecheck",
  );
  let checks = await listTaskChecks(input.db, input.task.id);
  for (const check of checks) {
    if (check.requirementId === null) continue;
    const mapped =
      check.requirementId.length > 0 && testEvidence !== undefined ? testEvidence : failureEvidence;
    if (mapped === undefined) continue;
    await updateTaskCheck(input.db, check.id, {
      checkKind: mapped.kind,
      command: mapped.command,
      status:
        mapped.status === "passed" ? "passed" : mapped.status === "skipped" ? "skipped" : "failed",
      lastEvidenceId: mapped.id,
    });
  }
  checks = await listTaskChecks(input.db, input.task.id);

  run =
    (await updateVerificationRun(input.db, run.id, {
      status: evidence.some((entry) => entry.status !== "passed") ? "failed" : "running",
      coverage,
      changedFilesCount: stats.changedFilesCount,
      additions: stats.additions,
      deletions: stats.deletions,
    })) ?? run;

  const definitionOfDone = buildDefinitionOfDone(
    input.config,
    input.task,
    run,
    evidence,
    previousRun,
    checks,
  );
  const commandsPassed = evidence.every((entry) => entry.status === "passed");
  const finalStatus =
    commands.length === 0
      ? definitionOfDone.ok
        ? "skipped"
        : "failed"
      : commandsPassed && definitionOfDone.ok
        ? "passed"
        : "failed";
  run =
    (await updateVerificationRun(input.db, run.id, {
      status: finalStatus,
      summary: definitionOfDone.ok
        ? `${evidence.filter((entry) => entry.status === "passed").length}/${evidence.length} checks passed`
        : definitionOfDone.unmet.join("; ").slice(0, 500),
    })) ?? run;

  return { commands, run, evidence, checks, definitionOfDone };
}

export * from "./post-run";
export type { TaskVerificationSummary };
