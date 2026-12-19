import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectProject } from "../../src/projects/detect";
import { makeGitRepo, makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-detect-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("detectProject", () => {
  it("reports an empty non-git directory as empty", () => {
    const dir = tempDir();
    expect(detectProject(dir)).toEqual({
      git: { isRepo: false, branch: null, headSha: null, dirty: false },
      packageManager: null,
      framework: "unknown",
      testRunner: null,
      packageJson: false,
    });
  });

  it("detects git, bun, next and vitest in a committed repo", () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "demo",
        dependencies: { next: "^15.0.0" },
        devDependencies: { vitest: "^5.0.0" },
      }),
    );
    writeFileSync(join(dir, "bun.lock"), "");
    makeGitRepo(dir);

    const report = detectProject(dir);
    expect(report.git.isRepo).toBe(true);
    expect(report.git.branch).toBe("main");
    expect(report.git.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect(report.git.dirty).toBe(false);
    expect(report.packageManager).toBe("bun");
    expect(report.framework).toBe("next");
    expect(report.testRunner).toBe("vitest");
    expect(report.packageJson).toBe(true);
  });

  it("detects a dirty working tree", () => {
    const dir = tempDir();
    makeGitRepo(dir);
    writeFileSync(join(dir, "scratch.txt"), "untracked");
    expect(detectProject(dir).git.dirty).toBe(true);
  });

  it("detects vite and hono projects", () => {
    const viteDir = tempDir();
    writeFileSync(
      join(viteDir, "package.json"),
      JSON.stringify({ devDependencies: { vite: "^5.0.0", react: "^18.0.0" } }),
    );
    expect(detectProject(viteDir).framework).toBe("vite");

    const honoDir = tempDir();
    writeFileSync(
      join(honoDir, "package.json"),
      JSON.stringify({ dependencies: { hono: "^5.0.0" } }),
    );
    expect(detectProject(honoDir).framework).toBe("hono");
  });

  it("detects package managers from lockfiles", () => {
    const cases = [
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["package-lock.json", "npm"],
      ["bun.lockb", "bun"],
    ] as const;
    for (const [lockfile, manager] of cases) {
      const dir = tempDir();
      writeFileSync(join(dir, lockfile), "");
      expect(detectProject(dir).packageManager).toBe(manager);
    }
  });

  it("works for paths containing spaces", () => {
    const dir = tempDir("ekatools space ");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { astro: "^5.0.0" } }));
    makeGitRepo(dir);
    const report = detectProject(dir);
    expect(report.git.isRepo).toBe(true);
    expect(report.framework).toBe("astro");
  });
});
