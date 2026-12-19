import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGED_GITIGNORE_BLOCK, projectConfigSchema } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { getProjectById } from "../../src/db/repositories/projects";
import { getSetting } from "../../src/db/repositories/settings";
import { initProject } from "../../src/projects/init";
import { makeGitRepo, makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-init-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("initProject", () => {
  it("initializes a project in an empty non-git directory", async () => {
    const dir = tempDir();
    const result = await initProject({
      rootPath: dir,
      name: "Invoice App",
      idea: "Aplikasi untuk mengelola data invoice",
      outputLanguage: "auto",
    });
    expect(result.project.name).toBe("Invoice App");
    expect(result.project.id).toMatch(/^prj_/);
    expect(result.project.outputLanguage).toBe("id");
    expect(result.config.outputLanguage).toBe("id");
    expect(result.config.id).toBe(result.project.id);
    expect(result.detection.git.isRepo).toBe(false);
    expect(result.gitignoreUpdated).toBe(false);

    const projectJsonPath = join(dir, ".ekatools", "project.json");
    expect(existsSync(projectJsonPath)).toBe(true);
    expect(existsSync(join(dir, ".ekatools", "state.db"))).toBe(true);
    expect(existsSync(join(dir, ".gitignore"))).toBe(false);

    const rawConfig: unknown = JSON.parse(readFileSync(projectJsonPath, "utf8"));
    expect(projectConfigSchema.safeParse(rawConfig).success).toBe(true);

    const handle = createDb(join(dir, ".ekatools", "state.db"));
    try {
      const row = await getProjectById(handle.db, result.project.id);
      expect(row?.name).toBe("Invoice App");
      expect(row?.rootPath).toBe(dir);
      expect(await getSetting(handle.db, "idea")).toBe("Aplikasi untuk mengelola data invoice");
    } finally {
      handle.close();
    }
  });

  it("appends the managed gitignore block once in a git repo", async () => {
    const dir = tempDir();
    makeGitRepo(dir);
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n");

    const result = await initProject({ rootPath: dir, name: "Git Project" });
    expect(result.detection.git.isRepo).toBe(true);
    expect(result.detection.git.branch).toBe("main");
    expect(result.project.baseBranch).toBe("main");
    expect(result.gitignoreUpdated).toBe(true);

    const gitignore = readFileSync(join(dir, ".gitignore"), "utf8");
    expect(gitignore).toBe(`node_modules/\n${MANAGED_GITIGNORE_BLOCK}\n`);
    expect(gitignore.split(MANAGED_GITIGNORE_BLOCK)).toHaveLength(2);
  });

  it("handles an existing .gitignore without a trailing newline", async () => {
    const dir = tempDir();
    makeGitRepo(dir);
    writeFileSync(join(dir, ".gitignore"), "node_modules/");

    const result = await initProject({ rootPath: dir, name: "No Newline" });
    expect(result.gitignoreUpdated).toBe(true);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe(
      `node_modules/\n${MANAGED_GITIGNORE_BLOCK}\n`,
    );
  });

  it("refuses to re-initialize and leaves files unchanged", async () => {
    const dir = tempDir();
    makeGitRepo(dir);
    await initProject({ rootPath: dir, name: "First" });

    const projectJsonPath = join(dir, ".ekatools", "project.json");
    const gitignoreBefore = readFileSync(join(dir, ".gitignore"), "utf8");
    const projectJsonBefore = readFileSync(projectJsonPath, "utf8");

    await expect(initProject({ rootPath: dir, name: "Second" })).rejects.toMatchObject({
      code: "CONFLICT_ALREADY_EXISTS",
    });

    expect(readFileSync(projectJsonPath, "utf8")).toBe(projectJsonBefore);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe(gitignoreBefore);
  });

  it("allows a dirty git repo without touching tracked files", async () => {
    const dir = tempDir();
    makeGitRepo(dir);
    writeFileSync(join(dir, "scratch.txt"), "dirty");
    writeFileSync(join(dir, "README.md"), "# modified before init\n");
    const modifiedBefore = readFileSync(join(dir, "README.md"), "utf8");

    const result = await initProject({ rootPath: dir, name: "Dirty" });
    expect(result.detection.git.dirty).toBe(true);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe(modifiedBefore);
    expect(readFileSync(join(dir, "scratch.txt"), "utf8")).toBe("dirty");
  });

  it("works for paths containing spaces", async () => {
    const dir = tempDir("ekatools init ");
    const result = await initProject({ rootPath: dir, name: "Spaced" });
    expect(existsSync(join(dir, ".ekatools", "project.json"))).toBe(true);
    expect(result.project.rootPath).toBe(dir);
  });
});
