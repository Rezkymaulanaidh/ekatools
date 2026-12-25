import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_VERSION } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

describe("cli basics and init", () => {
  it("prints the version", async () => {
    const result = await runEka(["--version"], { cwd: tempDir() });
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe(APP_VERSION);
    expect(result.stderr).toBe("");
  });

  it("lists the core commands in help", async () => {
    const result = await runEka(["--help"], { cwd: tempDir() });
    expect(result.code).toBe(0);
    for (const command of ["init", "doctor", "plan", "export", "config", "open"]) {
      expect(result.stdout).toContain(command);
    }
  });

  it("initializes a project and prints json", async () => {
    const cwd = tempDir("eka init ü ");
    const result = await runEka(
      [
        "init",
        "project dir",
        "--name",
        "Demo App",
        "--idea",
        "Aplikasi untuk mengelola data invoice",
        "--json",
      ],
      { cwd },
    );
    expect(result.code).toBe(0);
    const body = parseJsonOutput<{
      project: { id: string; name: string; outputLanguage: string; rootPath: string };
      config: { outputLanguage: string };
      detection: { git: { isRepo: boolean } };
      gitignoreUpdated: boolean;
    }>(result.stdout);
    expect(body.project.name).toBe("Demo App");
    expect(body.project.outputLanguage).toBe("id");
    expect(body.config.outputLanguage).toBe("id");
    expect(body.project.rootPath).toBe(join(cwd, "project dir"));
    expect(existsSync(join(cwd, "project dir", ".ekatools", "project.json"))).toBe(true);
    expect(body.gitignoreUpdated).toBe(false);
    expect(body.detection.git.isRepo).toBe(false);
  });

  it("returns conflict json error when initializing twice", async () => {
    const cwd = tempDir();
    const first = await runEka(["init", "app", "--name", "App", "--json"], { cwd });
    expect(first.code).toBe(0);
    const second = await runEka(["init", "app", "--name", "App", "--json"], { cwd });
    expect(second.code).toBe(1);
    const error = parseErrorOutput(second.stderr);
    expect(error.error.code).toBe("CONFLICT_ALREADY_EXISTS");
    expect(second.stdout).toBe("");
  });

  it("derives the project name from the path and prints a human summary", async () => {
    const cwd = tempDir();
    const result = await runEka(["init", "my-app", "--idea", "Build an invoice tracker"], { cwd });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("my-app");
    expect(result.stdout).toContain("Initialized");
    expect(result.stdout).toMatch(/Framework|Package manager|Git/);
  });

  it("exits 1 for unknown commands", async () => {
    const result = await runEka(["unknown-command"], { cwd: tempDir() });
    expect(result.code).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  it("initializes a project from a template preset", async () => {
    const cwd = tempDir();
    const result = await runEka(
      ["init", "app", "--name", "Templated App", "--template", "vite-spa", "--json"],
      { cwd },
    );
    expect(result.code).toBe(0);
    const body = parseJsonOutput<{
      project: { name: string; outputLanguage: string };
      template: { id: string; name: string; version: number } | null;
      detection: { framework: string };
    }>(result.stdout);
    expect(body.template?.id).toBe("vite-spa");
    expect(body.template?.version).toBeGreaterThan(0);
    expect(body.detection.framework).toBe("vite");
    expect(body.project.outputLanguage).toBe("en");
    expect(existsSync(join(cwd, "app", "vite.config.ts"))).toBe(true);
    expect(existsSync(join(cwd, "app", "src", "App.tsx"))).toBe(true);
  });

  it("rejects unknown template ids before creating the project directory", async () => {
    const cwd = tempDir();
    const result = await runEka(
      ["init", "missing", "--name", "Missing", "--template", "unknown", "--json"],
      { cwd },
    );
    expect(result.code).toBe(1);
    expect(parseErrorOutput(result.stderr).error.code).toBe("VALIDATION_ERROR");
    expect(existsSync(join(cwd, "missing"))).toBe(false);
  });

  it("writes project.json with the resolved output language", async () => {
    const cwd = tempDir();
    const result = await runEka(
      ["init", "lang-app", "--name", "Lang", "--output-language", "en", "--json"],
      { cwd },
    );
    expect(result.code).toBe(0);
    const projectJson = JSON.parse(
      readFileSync(join(cwd, "lang-app", ".ekatools", "project.json"), "utf8"),
    ) as { outputLanguage: string };
    expect(projectJson.outputLanguage).toBe("en");
  });
});
