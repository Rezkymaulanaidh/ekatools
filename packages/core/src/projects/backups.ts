import { Database as SqliteDatabase } from "bun:sqlite";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { EKATOOLS_DIR, EkaError } from "@ekatools/shared";
import { z } from "zod";
import { createDb } from "../db/client";
import { runMigrations } from "../db/migrations";
import {
  getProjectById,
  getProjectByRootPath,
  insertProject,
  type ProjectRow,
} from "../db/repositories/projects";

const MANIFEST_NAME = ".ekatools-backup-manifest.json";
const BACKUP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const backupProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  rootPath: z.string().min(1),
  baseBranch: z.string().min(1),
  outputLanguage: z.enum(["en", "id"]),
  agentDefault: z.string().min(1),
  modelDefault: z.string().nullable(),
  budgetTokens: z.number(),
  autoApprove: z.boolean(),
  archivedAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const backupManifestSchema = z.object({
  schemaVersion: z.literal(1),
  createdAt: z.string(),
  project: backupProjectSchema,
});

export interface BackupManifest {
  schemaVersion: 1;
  createdAt: string;
  project: ProjectRow;
}

export interface ProjectBackupInfo {
  id: string;
  projectId: string;
  projectName: string;
  createdAt: string;
  archivePath: string;
  sizeBytes: number;
}

export interface CreateProjectBackupInput {
  workspaceRoot: string;
  project: ProjectRow;
}

export interface RestoreProjectBackupInput {
  workspaceRoot: string;
  backupId: string;
  targetPath?: string;
}

export interface RestoreProjectBackupResult {
  project: ProjectRow;
  targetPath: string;
}

function backupsDir(workspaceRoot: string): string {
  return join(resolve(workspaceRoot), EKATOOLS_DIR, "backups");
}

function runTar(args: string[]): { stdout: Buffer; stderr: string } {
  let proc: ReturnType<typeof Bun.spawnSync>;
  try {
    proc = Bun.spawnSync(["tar", ...args], { stdout: "pipe", stderr: "pipe" });
  } catch (error) {
    throw new EkaError("INTERNAL_ERROR", "Unable to run tar for project backup", {
      details: { reason: error instanceof Error ? error.message : String(error) },
      cause: error,
    });
  }
  const stderr = proc.stderr ? proc.stderr.toString() : "";
  if (proc.exitCode !== 0) {
    throw new EkaError("INTERNAL_ERROR", "tar failed while handling project backup", {
      details: { stderr, exitCode: proc.exitCode },
    });
  }
  return { stdout: proc.stdout ?? Buffer.alloc(0), stderr };
}

function checkpointDatabase(dbPath: string): void {
  if (!existsSync(dbPath)) return;
  try {
    const db = new SqliteDatabase(dbPath);
    try {
      db.exec("PRAGMA wal_checkpoint(FULL);");
    } finally {
      db.close();
    }
  } catch {
    // Best-effort checkpoint; the backup can still proceed with committed pages.
  }
}

function protectFile(path: string, mode: number): void {
  try {
    Bun.spawnSync(["chmod", mode.toString(8), path], { stdout: "pipe", stderr: "pipe" });
  } catch {
    // chmod is best effort (for example on filesystems without POSIX modes).
  }
}

function parseManifest(content: string): BackupManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new EkaError("VALIDATION_ERROR", "Project backup manifest is invalid JSON", {
      cause: error,
    });
  }
  const result = backupManifestSchema.safeParse(parsed);
  if (!result.success) {
    throw new EkaError("VALIDATION_ERROR", "Project backup manifest is invalid", {
      details: { issues: result.error.issues.map((issue) => issue.message) },
    });
  }
  const project = result.data.project;
  return {
    schemaVersion: 1,
    createdAt: result.data.createdAt,
    project: { ...project, archivedAt: project.archivedAt ?? null },
  };
}

function readManifest(archivePath: string): BackupManifest {
  const { stdout } = runTar(["-xOzf", archivePath, MANIFEST_NAME]);
  return parseManifest(stdout.toString("utf8"));
}

function archiveEntries(archivePath: string): string[] {
  const { stdout } = runTar(["-tzf", archivePath]);
  return stdout
    .toString("utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function validateArchiveEntries(archivePath: string, entries: string[]): void {
  let hasManifest = false;
  for (const entry of entries) {
    if (entry.includes("\0")) {
      throw new EkaError("VALIDATION_ERROR", "Project backup contains an unsafe path");
    }
    const normalized = entry.replace(/^\.\//, "");
    if (normalized === MANIFEST_NAME) {
      hasManifest = true;
      continue;
    }
    if (normalized.length === 0 || normalized === ".") continue;
    if (normalized.startsWith("/") || normalized.split("/").includes("..")) {
      throw new EkaError("VALIDATION_ERROR", "Project backup contains an unsafe path", {
        details: { path: entry },
      });
    }
  }
  if (!hasManifest) {
    throw new EkaError("VALIDATION_ERROR", "Project backup is missing its manifest");
  }

  const { stdout } = runTar(["-tvzf", archivePath]);
  const verbose = stdout.toString("utf8");
  for (const line of verbose.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const type = line[0];
    if (type !== "-" && type !== "d") {
      throw new EkaError("VALIDATION_ERROR", "Project backup contains unsupported entry types", {
        details: { entry: line },
      });
    }
  }
}

function isPathInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel.length > 0 && !rel.startsWith(`..${sep}`) && rel !== ".." && !rel.startsWith(sep);
}

function toBackupInfo(archivePath: string, manifest: BackupManifest): ProjectBackupInfo {
  const id = archivePath.slice(0, -".tar.gz".length).split(sep).pop() ?? "";
  return {
    id,
    projectId: manifest.project.id,
    projectName: manifest.project.name,
    createdAt: manifest.createdAt,
    archivePath,
    sizeBytes: statSync(archivePath).size,
  };
}

export async function createProjectBackup(
  input: CreateProjectBackupInput,
): Promise<ProjectBackupInfo> {
  const workspaceRoot = resolve(input.workspaceRoot);
  const rootPath = resolve(input.project.rootPath);
  if (!existsSync(rootPath) || !statSync(rootPath).isDirectory()) {
    throw new EkaError("NOT_FOUND", `Project directory not found at ${rootPath}`);
  }
  const dir = backupsDir(workspaceRoot);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const createdAt = new Date().toISOString();
  const id = `${input.project.id}-${Date.now()}`;
  const archivePath = join(dir, `${id}.tar.gz`);
  const staging = mkdtempSync(join(tmpdir(), "ekatools-backup-"));
  try {
    const manifest: BackupManifest = {
      schemaVersion: 1,
      createdAt,
      project: { ...input.project, rootPath },
    };
    writeFileSync(join(staging, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
    });

    checkpointDatabase(join(workspaceRoot, EKATOOLS_DIR, "state.db"));
    checkpointDatabase(join(rootPath, EKATOOLS_DIR, "state.db"));

    runTar([
      "-czf",
      archivePath,
      "--exclude=.git",
      "--exclude=node_modules",
      "--exclude=dist",
      "--exclude=.env.local",
      "--exclude=.ekatools/worktrees",
      "--exclude=.ekatools/previews",
      "--exclude=.ekatools/backups",
      "--exclude=.ekatools/export",
      "-C",
      staging,
      MANIFEST_NAME,
      "-C",
      rootPath,
      ".",
    ]);
    protectFile(archivePath, 0o600);
    return {
      id,
      projectId: input.project.id,
      projectName: input.project.name,
      createdAt,
      archivePath,
      sizeBytes: statSync(archivePath).size,
    };
  } catch (error) {
    rmSync(archivePath, { force: true });
    throw error;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export async function listProjectBackups(workspaceRoot: string): Promise<ProjectBackupInfo[]> {
  const dir = backupsDir(workspaceRoot);
  if (!existsSync(dir)) return [];
  const backups: ProjectBackupInfo[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".tar.gz")) continue;
    const archivePath = join(dir, entry.name);
    try {
      const manifest = readManifest(archivePath);
      backups.push(toBackupInfo(archivePath, manifest));
    } catch {
      // Ignore corrupt or foreign archives rather than breaking the backup list.
    }
  }
  return backups.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export async function restoreProjectBackup(
  input: RestoreProjectBackupInput,
): Promise<RestoreProjectBackupResult> {
  const workspaceRoot = resolve(input.workspaceRoot);
  if (!BACKUP_ID_PATTERN.test(input.backupId)) {
    throw new EkaError("VALIDATION_ERROR", "Invalid backup id");
  }
  const archivePath = join(backupsDir(workspaceRoot), `${input.backupId}.tar.gz`);
  if (!existsSync(archivePath) || !statSync(archivePath).isFile()) {
    throw new EkaError("NOT_FOUND", `Backup not found: ${input.backupId}`);
  }

  const manifest = readManifest(archivePath);
  validateArchiveEntries(archivePath, archiveEntries(archivePath));

  const requestedTarget =
    input.targetPath !== undefined
      ? resolve(workspaceRoot, input.targetPath)
      : resolve(manifest.project.rootPath);
  if (input.targetPath !== undefined && !isPathInside(workspaceRoot, requestedTarget)) {
    throw new EkaError("VALIDATION_ERROR", "Restore target must stay inside the workspace root", {
      remediation: "Choose a target path inside the current workspace.",
    });
  }

  if (existsSync(requestedTarget)) {
    const stats = lstatSync(requestedTarget);
    if (!stats.isDirectory() || readdirSync(requestedTarget).length > 0) {
      throw new EkaError(
        "CONFLICT_ALREADY_EXISTS",
        `Restore target is not empty: ${requestedTarget}`,
        {
          remediation: "Choose an empty or new target directory.",
        },
      );
    }
  }

  const extractDir = mkdtempSync(join(tmpdir(), "ekatools-restore-"));
  const workspaceDbHandle = createDb(join(workspaceRoot, EKATOOLS_DIR, "state.db"));
  try {
    runMigrations(workspaceDbHandle.raw);
    if (await getProjectById(workspaceDbHandle.db, manifest.project.id)) {
      throw new EkaError(
        "CONFLICT_ALREADY_EXISTS",
        "Project is already registered. Delete it before restoring its backup.",
      );
    }
    if (await getProjectByRootPath(workspaceDbHandle.db, requestedTarget)) {
      throw new EkaError(
        "CONFLICT_ALREADY_EXISTS",
        "A project is already registered at target path",
      );
    }

    runTar(["-xzf", archivePath, "-C", extractDir]);
    const extractedManifestPath = join(extractDir, MANIFEST_NAME);
    if (existsSync(extractedManifestPath)) rmSync(extractedManifestPath, { force: true });
    const projectJson = join(extractDir, EKATOOLS_DIR, "project.json");
    if (!existsSync(projectJson) || !statSync(projectJson).isFile()) {
      throw new EkaError(
        "VALIDATION_ERROR",
        "Project backup does not contain .ekatools/project.json",
      );
    }

    mkdirSync(requestedTarget, { recursive: true });
    for (const entry of readdirSync(extractDir)) {
      cpSync(join(extractDir, entry), join(requestedTarget, entry), { recursive: true });
    }

    const localDbPath = join(requestedTarget, EKATOOLS_DIR, "state.db");
    if (existsSync(localDbPath)) {
      try {
        const localDb = new SqliteDatabase(localDbPath);
        try {
          localDb
            .query("UPDATE projects SET root_path = ? WHERE id = ?")
            .run(requestedTarget, manifest.project.id);
        } finally {
          localDb.close();
        }
      } catch {
        // Best-effort local row update; workspace registration is authoritative.
      }
    }

    const source = manifest.project;
    const project = await insertProject(workspaceDbHandle.db, {
      id: source.id,
      name: source.name,
      rootPath: requestedTarget,
      baseBranch: source.baseBranch,
      outputLanguage: source.outputLanguage,
      agentDefault: source.agentDefault,
      modelDefault: source.modelDefault,
      budgetTokens: source.budgetTokens,
      autoApprove: source.autoApprove,
      archivedAt: null,
    });
    return { project, targetPath: requestedTarget };
  } finally {
    workspaceDbHandle.close();
    rmSync(extractDir, { recursive: true, force: true });
  }
}
