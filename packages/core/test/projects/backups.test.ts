import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import {
  archiveProject,
  getProjectById,
  listArchivedProjects,
  listProjects,
  restoreProject,
} from "../../src/db/repositories/projects";
import {
  createProjectBackup,
  listProjectBackups,
  restoreProjectBackup,
} from "../../src/projects/backups";
import { registerWorkspaceProject } from "../../src/projects/workspace";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function temp(prefix = "ekatools-backups-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function workspaceDb(root: string): DbHandle {
  const handle = createDb(join(root, ".ekatools", "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("project archive", () => {
  it("hides archived projects from the active list and restores them", async () => {
    const root = temp();
    const handle = workspaceDb(root);
    const { project } = await registerWorkspaceProject(handle.db, {
      workspaceRoot: root,
      rootPath: "app",
      name: "Archive me",
    });

    expect((await listProjects(handle.db)).map((row) => row.id)).toEqual([project.id]);
    const archived = await archiveProject(handle.db, project.id);
    expect(archived?.archivedAt).not.toBeNull();
    expect(await listProjects(handle.db)).toEqual([]);
    expect((await listArchivedProjects(handle.db)).map((row) => row.id)).toEqual([project.id]);
    expect((await listProjects(handle.db, { includeArchived: true })).map((row) => row.id)).toEqual(
      [project.id],
    );

    const restored = await restoreProject(handle.db, project.id);
    expect(restored?.archivedAt).toBeNull();
    expect((await listProjects(handle.db)).map((row) => row.id)).toEqual([project.id]);
    expect(await listArchivedProjects(handle.db)).toEqual([]);
    expect(await archiveProject(handle.db, "prj_missing")).toBeUndefined();
    expect(await restoreProject(handle.db, "prj_missing")).toBeUndefined();
  });
});

describe("project backups", () => {
  it("creates, lists and restores a backup while excluding secrets and heavy folders", async () => {
    const root = temp();
    const handle = workspaceDb(root);
    const { project } = await registerWorkspaceProject(handle.db, {
      workspaceRoot: root,
      rootPath: "app",
      name: "Backup App",
    });
    const projectRoot = project.rootPath;
    mkdirSync(join(projectRoot, "src"), { recursive: true });
    mkdirSync(join(projectRoot, "node_modules", "pkg"), { recursive: true });
    mkdirSync(join(projectRoot, ".ekatools", "previews"), { recursive: true });
    mkdirSync(join(projectRoot, ".ekatools", "worktrees"), { recursive: true });
    writeFileSync(join(projectRoot, "src", "index.ts"), "export const ok = true;\n");
    writeFileSync(join(projectRoot, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
    writeFileSync(join(projectRoot, ".env.local"), "SECRET_MARKER=do-not-backup\n");
    writeFileSync(join(projectRoot, ".ekatools", "previews", "dev.log"), "preview output\n");
    writeFileSync(join(projectRoot, ".ekatools", "worktrees", "wt.txt"), "worktree\n");

    const backup = await createProjectBackup({ workspaceRoot: root, project });
    expect(backup.id).toMatch(/^prj_[A-Z0-9]+-\d+$/);
    expect(backup.projectId).toBe(project.id);
    expect(backup.projectName).toBe("Backup App");
    expect(existsSync(backup.archivePath)).toBe(true);
    expect(backup.sizeBytes).toBeGreaterThan(0);

    const listed = await listProjectBackups(root);
    expect(listed.map((item) => item.id)).toEqual([backup.id]);

    await handle.db.deleteFrom("projects").where("id", "=", project.id).execute();
    expect(await getProjectById(handle.db, project.id)).toBeUndefined();

    const conflictingTarget = join(root, "restored");
    mkdirSync(conflictingTarget, { recursive: true });
    writeFileSync(join(conflictingTarget, "existing.txt"), "busy\n");
    await expect(
      restoreProjectBackup({ workspaceRoot: root, backupId: backup.id, targetPath: "restored" }),
    ).rejects.toMatchObject({ code: "CONFLICT_ALREADY_EXISTS" });

    await expect(
      restoreProjectBackup({ workspaceRoot: root, backupId: backup.id, targetPath: "../outside" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const restored = await restoreProjectBackup({
      workspaceRoot: root,
      backupId: backup.id,
      targetPath: "restored-app",
    });
    expect(restored.project.id).toBe(project.id);
    expect(restored.project.rootPath).toBe(join(root, "restored-app"));
    expect(restored.targetPath).toBe(join(root, "restored-app"));
    expect(existsSync(join(restored.targetPath, "src", "index.ts"))).toBe(true);
    expect(existsSync(join(restored.targetPath, ".ekatools", "project.json"))).toBe(true);
    expect(existsSync(join(restored.targetPath, ".env.local"))).toBe(false);
    expect(existsSync(join(restored.targetPath, "node_modules"))).toBe(false);
    expect(existsSync(join(restored.targetPath, ".ekatools", "previews"))).toBe(false);
    expect((await getProjectById(handle.db, project.id))?.rootPath).toBe(restored.targetPath);

    await expect(
      restoreProjectBackup({ workspaceRoot: root, backupId: backup.id, targetPath: "again" }),
    ).rejects.toMatchObject({ code: "CONFLICT_ALREADY_EXISTS" });
    await expect(
      restoreProjectBackup({ workspaceRoot: root, backupId: "missing", targetPath: "missing" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      restoreProjectBackup({ workspaceRoot: root, backupId: "../bad", targetPath: "bad" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("rejects archives containing symlinks and unsafe paths", async () => {
    const root = temp();
    const handle = workspaceDb(root);
    const { project } = await registerWorkspaceProject(handle.db, {
      workspaceRoot: root,
      rootPath: "app",
      name: "Unsafe App",
    });
    const backup = await createProjectBackup({ workspaceRoot: root, project });
    const backups = join(root, ".ekatools", "backups");
    const manifest = Bun.spawnSync(
      ["tar", "-xOzf", backup.archivePath, ".ekatools-backup-manifest.json"],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(manifest.exitCode).toBe(0);
    const manifestText = manifest.stdout.toString();
    const forged = join(backups, "prj_forged.tar.gz");
    const staging = temp("ekatools-forge-");
    mkdirSync(join(staging, "app", ".ekatools"), { recursive: true });
    writeFileSync(join(staging, "app", ".ekatools", "project.json"), "{}");
    writeFileSync(join(staging, ".ekatools-backup-manifest.json"), manifestText);
    symlinkSync("/etc/passwd", join(staging, "app", "leak.txt"));
    const archive = Bun.spawnSync(
      ["tar", "-czf", forged, "-C", staging, ".ekatools-backup-manifest.json", "app"],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(archive.exitCode).toBe(0);
    await expect(
      restoreProjectBackup({ workspaceRoot: root, backupId: "prj_forged", targetPath: "forged" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});
