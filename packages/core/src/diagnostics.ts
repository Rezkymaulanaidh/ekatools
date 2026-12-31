import { Database as SqliteDatabase } from "bun:sqlite";
import {
  closeSync,
  copyFileSync,
  type Dirent,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import {
  APP_VERSION,
  type DoctorReport,
  EKATOOLS_DIR,
  EkaError,
  type ProjectConfig,
} from "@ekatools/shared";
import { readEnvFile } from "./config/env-file";
import type { KeychainBackend } from "./config/keychain";
import { getProviderSpecs, resolveApiKey } from "./config/secrets";
import { type MigrationPlan, migrations, planMigrations } from "./db/migrations";
import { redactSecrets } from "./export/secret-scan";
import { readProjectConfig } from "./projects/config";
import { detectProject } from "./projects/detect";

export interface DiagnosticsDatabaseSummary {
  status: "missing" | "ok" | "pending" | "incompatible" | "error";
  currentVersion?: number;
  targetVersion: number;
  pending?: Array<{ version: number; name: string }>;
  error?: string;
}

export interface DiagnosticsProjectSummary {
  initialized: boolean;
  path: string;
  id?: string;
  name?: string;
  baseBranch?: string;
  outputLanguage?: string;
  agentDefault?: string;
  modelDefault?: string | null;
  framework?: string;
  packageManager?: string | null;
  git?: {
    isRepo: boolean;
    branch: string | null;
    dirty: boolean;
  };
  error?: string;
}

export interface DiagnosticsLogSummary {
  path: string;
  bytes: number;
  tail: string;
  truncated: boolean;
}

export interface DiagnosticsBundle {
  generatedAt: string;
  toolVersion: string;
  platform: string;
  node: string;
  project?: DiagnosticsProjectSummary;
  database?: DiagnosticsDatabaseSummary;
  doctor: DoctorReport;
  logs?: DiagnosticsLogSummary[];
}

export interface DiagnosticsInput {
  projectRoot: string;
  doctor: DoctorReport;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  includeLogs?: boolean;
  toolVersion?: string;
  now?: Date;
  keychain?: KeychainBackend;
}

const MAX_LOG_FILES = 20;
const MAX_LOG_READ_BYTES = 4 * 1024 * 1024;
const MAX_LOG_TAIL_CHARS = 8192;

const EXTRA_SECRET_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /glpat-[A-Za-z0-9_-]{16,}/g,
  /hf_[A-Za-z0-9]{20,}/g,
  /npm_[A-Za-z0-9]{20,}/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

const SENSITIVE_ASSIGNMENT =
  /(^|[^A-Za-z0-9_])(?:[A-Za-z0-9_]*(?:API_KEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|AUTH_TOKEN|AUTHORIZATION|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)[A-Za-z0-9_]*)\s*[=:]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi;

const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;

function isSecretLikeName(name: string): boolean {
  return /(?:API_KEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i.test(
    name,
  );
}

function collectKnownSecrets(input: DiagnosticsInput): string[] {
  const env = input.env ?? (process.env as Record<string, string | undefined>);
  const homeDir = input.homeDir ?? homedir();
  const projectRoot = resolve(input.projectRoot);
  const secrets = new Set<string>();
  const add = (value: string | null | undefined): void => {
    if (
      typeof value === "string" &&
      value.length >= 8 &&
      !value.startsWith("EKA_KEYCHAIN:") &&
      !secrets.has(value)
    ) {
      secrets.add(value);
    }
  };

  for (const [name, value] of Object.entries(env)) {
    if (isSecretLikeName(name)) add(value);
  }

  for (const envPath of [
    join(projectRoot, EKATOOLS_DIR, ".env.local"),
    join(homeDir, ".config", "ekatools", ".env"),
  ]) {
    try {
      const values = readEnvFile(envPath);
      for (const [name, value] of Object.entries(values)) {
        if (isSecretLikeName(name)) add(value);
      }
    } catch {
      // Unreadable env files are not embedded in diagnostics and must not fail the bundle.
    }
  }

  try {
    const specs = getProviderSpecs(homeDir);
    for (const spec of Object.values(specs)) {
      if (!spec.keyRequired) continue;
      try {
        const resolved = resolveApiKey(spec.id, {
          projectRoot,
          env,
          homeDir,
          ...(input.keychain !== undefined ? { keychain: input.keychain } : {}),
        });
        add(resolved.key);
      } catch {
        // Missing or unreadable keys do not need redaction entries.
      }
    }
  } catch {
    // Provider spec loading failure should not prevent diagnostics generation.
  }

  return [...secrets].sort((left, right) => right.length - left.length);
}

function createRedactor(
  knownSecrets: string[],
  homeDir: string | undefined,
): (text: string) => string {
  const normalizedHome = homeDir ? resolve(homeDir).replace(/[\\/]+$/, "") : undefined;
  return (text: string): string => {
    let result = redactSecrets(text, knownSecrets);
    for (const pattern of EXTRA_SECRET_PATTERNS) {
      pattern.lastIndex = 0;
      result = result.replace(pattern, "[redacted]");
    }
    result = result.replace(SENSITIVE_ASSIGNMENT, "$1[redacted]");
    result = result.replace(URL_CREDENTIALS, "$1[redacted]@");
    if (normalizedHome !== undefined && normalizedHome.length > 1) {
      result = result.split(normalizedHome).join("~");
      if (normalizedHome.includes(sep)) {
        const otherSeparator = sep === "/" ? "\\" : "/";
        result = result.split(normalizedHome.split(sep).join(otherSeparator)).join("~");
      }
    }
    return result;
  };
}

function sanitizeValue(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, redact));
  if (value !== null && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = sanitizeValue(item, redact);
    }
    return output;
  }
  return value;
}

function inspectDatabasePlan(statePath: string): MigrationPlan {
  const scratch = mkdtempSync(join(tmpdir(), "ekatools-diagnostics-db-"));
  try {
    const copyPath = join(scratch, "state.db");
    copyFileSync(statePath, copyPath);
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(`${statePath}${suffix}`)) {
        copyFileSync(`${statePath}${suffix}`, `${copyPath}${suffix}`);
      }
    }
    const raw = new SqliteDatabase(copyPath, { readonly: true });
    try {
      return planMigrations(raw);
    } finally {
      raw.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function collectDatabaseSummary(projectRoot: string): DiagnosticsDatabaseSummary {
  const targetVersion = migrations[migrations.length - 1]?.version ?? 0;
  const statePath = join(resolve(projectRoot), EKATOOLS_DIR, "state.db");
  if (!existsSync(statePath)) {
    return { status: "missing", targetVersion };
  }
  try {
    const plan = inspectDatabasePlan(statePath);
    if (plan.upToDate) {
      return {
        status: "ok",
        currentVersion: plan.currentVersion,
        targetVersion: plan.targetVersion,
      };
    }
    return {
      status: "pending",
      currentVersion: plan.currentVersion,
      targetVersion: plan.targetVersion,
      pending: plan.pending,
    };
  } catch (error) {
    if (error instanceof EkaError && error.code === "DATABASE_INCOMPATIBLE") {
      return {
        status: "incompatible",
        targetVersion,
        error: error.message,
      };
    }
    return {
      status: "error",
      targetVersion,
      error: error instanceof Error ? error.message : "Unable to inspect database",
    };
  }
}

function collectProjectSummary(projectRoot: string): DiagnosticsProjectSummary {
  const rootPath = resolve(projectRoot);
  const detection = detectProject(rootPath);
  let config: ProjectConfig | undefined;
  let configError: string | undefined;
  try {
    config = readProjectConfig(rootPath);
  } catch (error) {
    if (existsSync(join(rootPath, EKATOOLS_DIR, "project.json"))) {
      configError = error instanceof Error ? error.message : "Invalid project.json";
    }
  }
  return {
    initialized: config !== undefined,
    path: rootPath,
    ...(config !== undefined
      ? {
          id: config.id,
          name: config.name,
          baseBranch: config.baseBranch,
          outputLanguage: config.outputLanguage,
          agentDefault: config.agent.default,
          modelDefault: config.model.executor ?? config.model.planner,
        }
      : {}),
    framework: detection.framework,
    packageManager: detection.packageManager,
    git: {
      isRepo: detection.git.isRepo,
      branch: detection.git.branch,
      dirty: detection.git.dirty,
    },
    ...(configError !== undefined ? { error: configError } : {}),
  };
}

function readFileTail(path: string, maxBytes: number): string {
  const stats = statSync(path);
  if (stats.size <= maxBytes) return readFileSync(path, "utf8");
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(maxBytes);
    readSync(fd, buffer, 0, maxBytes, stats.size - maxBytes);
    return buffer.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function collectLogPaths(rootPath: string): string[] {
  const baseDir = join(rootPath, EKATOOLS_DIR);
  const paths: Array<{ path: string; mtimeMs: number }> = [];
  if (!existsSync(baseDir)) return [];

  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "backups") continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
      try {
        const stats = lstatSync(fullPath);
        if (!stats.isFile() || stats.isSymbolicLink()) continue;
        paths.push({ path: fullPath, mtimeMs: stats.mtimeMs });
      } catch {
        // Ignore logs that disappeared during collection.
      }
    }
  };
  walk(baseDir);
  paths.sort((left, right) => right.mtimeMs - left.mtimeMs);
  return paths.slice(0, MAX_LOG_FILES).map((item) => item.path);
}

function collectLogs(
  projectRoot: string,
  redact: (text: string) => string,
): DiagnosticsLogSummary[] {
  const rootPath = resolve(projectRoot);
  return collectLogPaths(rootPath).map((path) => {
    const stats = statSync(path);
    const content = readFileTail(path, MAX_LOG_READ_BYTES);
    const redacted = redact(content);
    const truncated = stats.size > MAX_LOG_READ_BYTES || redacted.length > MAX_LOG_TAIL_CHARS;
    const tail =
      redacted.length > MAX_LOG_TAIL_CHARS ? redacted.slice(-MAX_LOG_TAIL_CHARS) : redacted;
    return {
      path: relative(rootPath, path).split(sep).join("/"),
      bytes: stats.size,
      tail,
      truncated,
    };
  });
}

export function createDiagnosticsBundle(input: DiagnosticsInput): DiagnosticsBundle {
  const projectRoot = resolve(input.projectRoot);
  const homeDir = input.homeDir;
  const knownSecrets = collectKnownSecrets(input);
  const redact = createRedactor(knownSecrets, homeDir);
  const generatedAt = (input.now ?? new Date()).toISOString();
  const bundle: DiagnosticsBundle = {
    generatedAt,
    toolVersion: input.toolVersion ?? APP_VERSION,
    platform: process.platform,
    node: process.versions.bun ? `bun ${process.versions.bun}` : process.version,
    project: collectProjectSummary(projectRoot),
    database: collectDatabaseSummary(projectRoot),
    doctor: input.doctor,
    ...(input.includeLogs === true ? { logs: collectLogs(projectRoot, redact) } : {}),
  };
  return sanitizeValue(bundle, redact) as DiagnosticsBundle;
}
