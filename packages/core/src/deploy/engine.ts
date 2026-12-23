import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { EkaError, newId } from "@ekatools/shared";
import { readEnvFile } from "../config/env-file";
import type { DbHandle } from "../db/client";
import { getGitStatus, runGit } from "../workspace/git";
import { getEnvValues } from "./env-store";
import {
  DEPLOY_PROVIDER_SPECS,
  type DeployProviderId,
  detectProviderCli,
  findOnPath,
  parseDeployProviderId,
  parseDeployUrl,
} from "./providers";
import { redactDeployLog } from "./secrets";

export type { DeployProviderId };
export interface DeployRecord {
  id: string;
  projectId: string;
  provider: DeployProviderId;
  environment: string;
  branch: string;
  commitSha: string;
  url: string | null;
  providerId: string | null;
  status: "queued" | "building" | "ready" | "failed" | "cancelled";
  logPath: string | null;
  rollbackOf: string | null;
  createdAt: string;
  finishedAt: string | null;
}
export interface PreflightInput {
  projectId: string;
  provider: DeployProviderId;
  environment: string;
  branch?: string;
  commitSha?: string;
}
export interface PreflightResult {
  provider: DeployProviderId;
  tokenPresent: boolean;
  tokenMasked: string | null;
  cliAvailable: boolean;
  branch: string;
  commitSha: string;
  buildCommand: string[];
  outputDir: string;
  missingEnvKeys: string[];
  dirtyTree: boolean;
  unapprovedTaskBranches: string[];
  warnings: string[];
}
export interface DeployInput {
  projectId: string;
  provider: DeployProviderId;
  environment: string;
  confirm: true;
  branch?: string;
  commitSha?: string;
  buildCommand?: string[];
  outputDir?: string;
  signal?: AbortSignal;
  emit?: (line: { stream: "stdout" | "stderr"; text: string }) => void;
}
export interface DeployEngineOptions {
  db: DbHandle;
  projectRoot: string;
  homeDir?: string;
  fetchImpl?: typeof fetch;
  clock?: () => number;
  timeoutMs?: number;
  buildTimeoutMs?: number;
  spawnImpl?: typeof Bun.spawn;
  pathEnv?: string;
}
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_BUILD_TIMEOUT_MS = 15 * 60 * 1000;
function maskToken(token: string): string {
  if (token.length <= 8) return "*".repeat(token.length);
  return `${token.slice(0, 4)}…${token.slice(-4)} (len ${token.length})`;
}
/** Read a token from the process env, `.ekatools/.env.local`, or the user env. */
function resolveToken(
  provider: DeployProviderId,
  opts: {
    env: Record<string, string | undefined>;
    projectRoot: string;
    homeDir: string;
  },
): string | null {
  const spec = DEPLOY_PROVIDER_SPECS[provider];
  const envValue = opts.env[spec.tokenEnvKey];
  if (envValue !== undefined && envValue.length > 0) return envValue;
  const projectValue = readEnvFile(join(opts.projectRoot, ".ekatools", ".env.local"))[
    spec.tokenEnvKey
  ];
  if (projectValue !== undefined && projectValue.length > 0) return projectValue;
  const userValue = readEnvFile(join(opts.homeDir, ".config", "ekatools", ".env"))[
    spec.tokenEnvKey
  ];
  if (userValue !== undefined && userValue.length > 0) return userValue;
  return null;
}
function toRecord(row: {
  id: string;
  projectId: string;
  provider: string;
  environment: string;
  branch: string;
  commitSha: string;
  url: string | null;
  providerId: string | null;
  status: string;
  logPath: string | null;
  rollbackOf: string | null;
  createdAt: string;
  finishedAt: string | null;
}): DeployRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    provider: row.provider as DeployProviderId,
    environment: row.environment,
    branch: row.branch,
    commitSha: row.commitSha,
    url: row.url,
    providerId: row.providerId,
    status: row.status as DeployRecord["status"],
    logPath: row.logPath,
    rollbackOf: row.rollbackOf,
    createdAt: row.createdAt,
    finishedAt: row.finishedAt,
  };
}
export class DeployEngine {
  private readonly db: DbHandle;
  private readonly projectRoot: string;
  private readonly homeDir: string;
  private readonly fetchImpl: typeof fetch | null;
  private readonly clock: () => number;
  private readonly timeoutMs: number;
  private readonly buildTimeoutMs: number;
  private readonly spawnImpl: typeof Bun.spawn;
  private readonly pathEnv: string;
  private readonly active = new Map<string, { pid: number }>();
  private readonly locks = new Map<string, string>();
  constructor(options: DeployEngineOptions) {
    this.db = options.db;
    this.projectRoot = options.projectRoot;
    this.homeDir = options.homeDir ?? homedir();
    this.fetchImpl = options.fetchImpl ?? null;
    this.clock = options.clock ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.buildTimeoutMs = options.buildTimeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS;
    this.spawnImpl = options.spawnImpl ?? Bun.spawn;
    this.pathEnv = options.pathEnv ?? process.env.PATH ?? "";
  }
  async preflight(input: PreflightInput): Promise<PreflightResult> {
    const spec = DEPLOY_PROVIDER_SPECS[input.provider];
    const warnings: string[] = [];
    const env: Record<string, string | undefined> = { ...process.env };
    const projectEnv = readEnvFile(join(this.projectRoot, ".ekatools", ".env.local"));
    for (const [key, value] of Object.entries(projectEnv)) env[key] = value;
    const token = resolveToken(input.provider, {
      env,
      projectRoot: this.projectRoot,
      homeDir: this.homeDir,
    });
    const cli = await detectProviderCli(input.provider, {
      pathEnv: this.pathEnv,
      spawnImpl: this.spawnImpl,
    });
    const gitStatus = getGitStatus(this.projectRoot);
    const branch = input.branch ?? gitStatus.branch ?? "main";
    let commitSha = input.commitSha ?? gitStatus.headSha ?? "";
    if (commitSha.length === 0) {
      const head = runGit(["rev-parse", "HEAD"], { cwd: this.projectRoot, allowFailure: true });
      commitSha = head.stdout.trim();
    }
    if (gitStatus.dirty) {
      warnings.push("Working tree is dirty; the deploy may include uncommitted changes.");
    }
    const storedEnv = await getEnvValues(
      this.db.db,
      {
        projectId: input.projectId,
        provider: input.provider,
        environment: input.environment,
      },
      { homeDir: this.homeDir },
    );
    for (const [key, value] of Object.entries<string>(storedEnv)) env[key] = value;
    const missingEnvKeys = spec.extraConfigKeys.filter((key) => (env[key] ?? "").length === 0);
    if (missingEnvKeys.length > 0) {
      warnings.push(`Missing required config: ${missingEnvKeys.join(", ")}.`);
    }
    const unapprovedTaskBranches = await this.findUnapprovedTaskBranches(input.projectId);
    if (unapprovedTaskBranches.length > 0) {
      warnings.push(`Unapproved task branches exist: ${unapprovedTaskBranches.join(", ")}.`);
    }
    const buildCommand = spec.buildArgs(this.projectRoot);
    const outputDir = spec.defaultOutputDir;
    return {
      provider: input.provider,
      tokenPresent: token !== null,
      tokenMasked: token !== null ? maskToken(token) : null,
      cliAvailable: cli.available,
      branch,
      commitSha,
      buildCommand,
      outputDir,
      missingEnvKeys,
      dirtyTree: gitStatus.dirty,
      unapprovedTaskBranches,
      warnings,
    };
  }
  async deploy(input: DeployInput): Promise<DeployRecord> {
    if (input.confirm !== true) {
      throw new EkaError(
        "CONFIRMATION_REQUIRED",
        "Deploy requires explicit confirmation (confirm: true)",
        { details: { provider: input.provider } },
      );
    }
    const spec = DEPLOY_PROVIDER_SPECS[input.provider];
    const lockKey = `${input.projectId}:${input.provider}:${input.environment}`;
    if (this.locks.has(lockKey)) {
      throw new EkaError(
        "DEPLOY_ALREADY_RUNNING",
        `A deploy to ${input.provider} (${input.environment}) is already running`,
        { details: { provider: input.provider, environment: input.environment } },
      );
    }
    const env: Record<string, string | undefined> = {
      PATH: this.pathEnv,
      HOME: process.env.HOME ?? "/tmp",
    };
    const projectEnv = readEnvFile(join(this.projectRoot, ".ekatools", ".env.local"));
    for (const [key, value] of Object.entries(projectEnv)) env[key] = value;
    // §21.7: tokens are injected into the deploy child env only. They are
    // never passed to agent child processes, never logged, never persisted.
    const token = resolveToken(input.provider, {
      env,
      projectRoot: this.projectRoot,
      homeDir: this.homeDir,
    });
    if (token === null) {
      throw new EkaError(
        "DEPLOY_TOKEN_MISSING",
        `No ${spec.label} token configured (${spec.tokenEnvKey})`,
        {
          remediation: `Set ${spec.tokenEnvKey} in the environment, .ekatools/.env.local, or \`eka env set ${spec.tokenEnvKey}\`.`,
        },
      );
    }
    if (token.trim().length === 0 || /\s/.test(token)) {
      throw new EkaError("DEPLOY_TOKEN_INVALID", `The ${spec.label} token is malformed`, {
        remediation: `Replace ${spec.tokenEnvKey} with a valid token value.`,
      });
    }
    env[spec.tokenEnvKey] = token;
    const storedEnv = await getEnvValues(
      this.db.db,
      {
        projectId: input.projectId,
        provider: input.provider,
        environment: input.environment,
      },
      { homeDir: this.homeDir },
    );
    for (const [key, value] of Object.entries<string>(storedEnv)) env[key] = value;
    const missingEnvKeys = spec.extraConfigKeys.filter((key) => (env[key] ?? "").length === 0);
    if (missingEnvKeys.length > 0) {
      throw new EkaError(
        "DEPLOY_MISSING_ENV",
        `Missing required deploy config: ${missingEnvKeys.join(", ")}`,
        { details: { missingEnvKeys } },
      );
    }
    if (findOnPath(spec.cliBinary, this.pathEnv) === null) {
      throw new EkaError(
        "DEPLOY_CLI_MISSING",
        `The ${spec.label} CLI (${spec.cliBinary}) is not installed or not on PATH`,
        { remediation: `Install ${spec.cliBinary} and retry.` },
      );
    }
    this.locks.set(lockKey, "");
    const id = newId("dpl");
    this.locks.set(lockKey, id);
    const createdAt = new Date(this.clock()).toISOString();
    const gitStatus = getGitStatus(this.projectRoot);
    const branch = input.branch ?? gitStatus.branch ?? "main";
    const commitSha = input.commitSha ?? gitStatus.headSha ?? "unknown";
    const logDir = join(this.projectRoot, ".ekatools", "deployments");
    mkdirSync(logDir, { recursive: true });
    const logPath = join(logDir, `${id}.log`);
    await this.db.db
      .insertInto("deployments")
      .values({
        id,
        projectId: input.projectId,
        provider: input.provider,
        environment: input.environment,
        branch,
        commitSha,
        url: null,
        providerId: null,
        status: "queued",
        logPath,
        createdAt,
      })
      .execute();
    const knownSecrets: string[] = [];
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined || value.length === 0) continue;
      if (key === "PATH" || key === "HOME") continue;
      knownSecrets.push(value);
    }
    await this.setStatus(id, "building");
    const emit = input.emit ?? (() => {});
    const append = (stream: "stdout" | "stderr", text: string) => {
      const redacted = redactDeployLog(text, knownSecrets);
      appendFileSync(logPath, redacted);
      emit({ stream, text: redacted });
    };
    const buildCommand = input.buildCommand ?? spec.buildArgs(this.projectRoot);
    const outputDir = input.outputDir ?? spec.defaultOutputDir;
    const buildExit = await this.runPhase({
      id,
      command: buildCommand,
      env,
      append,
      timeoutMs: this.buildTimeoutMs,
      signal: input.signal,
    });
    if (buildExit !== 0) {
      append("stderr", `[deploy] build exited with code ${buildExit}\n`);
      return await this.finish(id, "failed");
    }
    const uploadArgs = spec.uploadArgs({
      outputDir,
      siteId: env.NETLIFY_SITE_ID as string | undefined,
      projectName: env.CLOUDFLARE_PROJECT_NAME as string | undefined,
      prod: input.environment === "production",
    });
    // The token placeholder in uploadArgs is replaced in the child env, never
    // on the command line: the CLI reads it from the environment instead.
    const uploadCommand = [
      findOnPath(spec.cliBinary, this.pathEnv) ?? spec.cliBinary,
      ...uploadArgs.filter((arg) => arg !== "<token>"),
    ];
    const uploadExit = await this.runPhase({
      id,
      command: uploadCommand,
      env,
      append,
      timeoutMs: this.timeoutMs,
      signal: input.signal,
    });
    if (uploadExit !== 0) {
      append("stderr", `[deploy] upload exited with code ${uploadExit}\n`);
      return await this.finish(id, "failed");
    }
    const logText = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    const url = parseDeployUrl(logText, input.provider);
    const providerId = parseDeployProviderId(logText, input.provider);
    await this.db.db
      .updateTable("deployments")
      .set({ url, providerId })
      .where("id", "=", id)
      .execute();
    return await this.finish(id, "ready");
  }
  async getDeployment(id: string): Promise<DeployRecord | null> {
    const row = await this.db.db
      .selectFrom("deployments")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();
    return row ? toRecord(row) : null;
  }
  async listDeployments(projectId: string): Promise<DeployRecord[]> {
    const rows = await this.db.db
      .selectFrom("deployments")
      .selectAll()
      .where("projectId", "=", projectId)
      .orderBy("createdAt", "asc")
      .execute();
    return rows.map(toRecord);
  }
  cancelDeployment(id: string): boolean {
    const active = this.active.get(id);
    if (active === undefined) return false;
    try {
      process.kill(-active.pid, "SIGTERM");
      return true;
    } catch {
      try {
        process.kill(active.pid, "SIGTERM");
        return true;
      } catch {
        return false;
      }
    }
  }
  async rollbackDeployment(
    deploymentId: string,
    input: { projectId: string; confirm: true },
  ): Promise<DeployRecord | null> {
    if (input.confirm !== true) {
      throw new EkaError("CONFIRMATION_REQUIRED", "Rollback requires explicit confirmation");
    }
    const previous = await this.getDeployment(deploymentId);
    if (previous === null) {
      throw new EkaError("NOT_FOUND", `Deployment ${deploymentId} not found`);
    }
    if (previous.providerId === null) {
      throw new EkaError(
        "VALIDATION_ERROR",
        `Deployment ${deploymentId} has no provider id to roll back to`,
      );
    }
    const spec = DEPLOY_PROVIDER_SPECS[previous.provider];
    const statusUrl = spec.statusApi?.(previous.providerId);
    if (statusUrl !== undefined && this.fetchImpl !== null) {
      // §21.5: promote via the provider API; the old row is never deleted.
      const token = resolveToken(previous.provider, {
        env: process.env,
        projectRoot: this.projectRoot,
        homeDir: this.homeDir,
      });
      const headers: Record<string, string> = {};
      if (token !== null) {
        headers.Authorization = `Bearer ${token}`;
        if (previous.provider === "netlify") {
          headers.Authorization = `Bearer ${token}`;
        }
      }
      await this.fetchImpl(statusUrl, { method: "POST", headers }).catch(() => null);
    }
    const id = newId("dpl");
    const createdAt = new Date(this.clock()).toISOString();
    const logDir = join(this.projectRoot, ".ekatools", "deployments");
    mkdirSync(logDir, { recursive: true });
    const logPath = join(logDir, `${id}.log`);
    appendFileSync(logPath, `[deploy] rollback of ${deploymentId}\n`);
    await this.db.db
      .insertInto("deployments")
      .values({
        id,
        projectId: input.projectId,
        provider: previous.provider,
        environment: previous.environment,
        branch: previous.branch,
        commitSha: previous.commitSha,
        url: previous.url,
        providerId: previous.providerId,
        status: "ready",
        logPath,
        rollbackOf: previous.id,
        createdAt,
      })
      .execute();
    return await this.getDeployment(id);
  }
  private async findUnapprovedTaskBranches(projectId: string): Promise<string[]> {
    const rows = await this.db.db
      .selectFrom("tasks")
      .select(["branch", "status"])
      .where("projectId", "=", projectId)
      .execute();
    return rows
      .filter((row) => row.branch !== null && row.status !== "done")
      .map((row) => row.branch as string);
  }
  private async setStatus(id: string, status: DeployRecord["status"]): Promise<void> {
    const patch: Record<string, unknown> = { status };
    if (status !== "queued" && status !== "building") {
      patch.finishedAt = new Date(this.clock()).toISOString();
    }
    await this.db.db
      .updateTable("deployments")
      .set(patch as never)
      .where("id", "=", id)
      .execute();
  }
  private async finish(id: string, status: DeployRecord["status"]): Promise<DeployRecord> {
    await this.setStatus(id, status);
    this.active.delete(id);
    for (const [key, value] of this.locks) {
      if (value === id) this.locks.delete(key);
    }
    const record = await this.getDeployment(id);
    if (record === null) {
      throw new EkaError("INTERNAL_ERROR", `Deployment ${id} vanished from the database`);
    }
    return record;
  }
  /**
   * Run one deploy phase. A timeout or abort records `cancelled` and throws;
   * any other non-zero exit is returned so the caller can mark the deployment
   * failed and keep the log.
   */
  private async runPhase(input: {
    id: string;
    command: string[];
    env: Record<string, string | undefined>;
    append: (stream: "stdout" | "stderr", text: string) => void;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<number> {
    try {
      return await this.runProcess(input);
    } catch (error) {
      if (error instanceof EkaError && error.code === "DEPLOY_TIMEOUT") {
        input.append("stderr", `[deploy] timed out after ${input.timeoutMs}ms\n`);
        await this.finish(input.id, "cancelled");
      } else if (error instanceof EkaError && error.code === "CANCELLED") {
        await this.finish(input.id, "cancelled");
      }
      throw error;
    }
  }
  private async runProcess(input: {
    id: string;
    command: string[];
    env: Record<string, string | undefined>;
    append: (stream: "stdout" | "stderr", text: string) => void;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<number> {
    const proc = this.spawnImpl(input.command, {
      cwd: this.projectRoot,
      env: input.env as Record<string, string>,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // Own process group so a timeout or cancel can kill the whole tree.
      detached: true,
    });
    this.active.set(input.id, { pid: proc.pid });
    let aborted = input.signal?.aborted === true;
    let timedOut = false;
    const abortHandler = (): void => {
      aborted = true;
      this.killGroup(proc.pid);
    };
    input.signal?.addEventListener("abort", abortHandler, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      this.killGroup(proc.pid);
    }, input.timeoutMs);
    timer.unref?.();
    try {
      const stdout = proc.stdout as ReadableStream<Uint8Array>;
      const stderr = proc.stderr as ReadableStream<Uint8Array>;
      const pump = async (
        stream: ReadableStream<Uint8Array>,
        name: "stdout" | "stderr",
      ): Promise<void> => {
        const reader = stream.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            input.append(name, new TextDecoder().decode(value, { stream: true }));
          }
        } finally {
          reader.releaseLock();
        }
      };
      // Never await streams before the exit: a killed process group can leave
      // the pipe open in a grandchild, which would hang the deploy forever.
      const pumps = Promise.all([pump(stdout, "stdout"), pump(stderr, "stderr")]);
      const exitCode = await proc.exited;
      await Promise.race([pumps, new Promise((resolve) => setTimeout(resolve, 2000))]);
      if (timedOut) {
        throw new EkaError("DEPLOY_TIMEOUT", `Deploy phase exceeded ${input.timeoutMs}ms`, {
          details: { command: input.command[0] ?? "", exitCode },
        });
      }
      if (aborted) {
        throw new EkaError("CANCELLED", "Deploy was cancelled", {
          details: { command: input.command[0] ?? "", exitCode },
        });
      }
      return exitCode;
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", abortHandler);
      this.active.delete(input.id);
    }
  }
  private killGroup(pid: number): void {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Not a group leader; fall back to the pid itself.
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The process may have exited already.
    }
  }
}
