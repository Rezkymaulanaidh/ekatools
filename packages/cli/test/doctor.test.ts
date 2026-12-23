import { initProject } from "@ekatools/core";
import type { DoctorReport } from "@ekatools/shared";
import { APP_VERSION } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { runDoctor } from "../src/commands/doctor";
import { cleanupDirs, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function ollamaFetch(): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ models: [] }), { status: 200 })) as unknown as typeof fetch;
}

describe("doctor", () => {
  it("reports bun, git, project and provider checks", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App", idea: "Check things" });
    const report = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: home,
      fetchImpl: ollamaFetch(),
    });
    expect(report.ok).toBe(true);
    expect(report.version).toBe(APP_VERSION);
    const bun = report.checks.find((check) => check.id === "bun");
    expect(bun?.status).toBe("ok");
    expect(bun?.detail).toContain("Bun");
    const git = report.checks.find((check) => check.id === "git");
    expect(git?.status).toBe("ok");
    expect(report.checks.find((check) => check.id === "project")?.status).toBe("ok");
    const providers = report.checks.filter((check) => check.id.startsWith("provider:"));
    expect(providers).toHaveLength(7);
    expect(providers.every((check) => check.status === "warn")).toBe(true);
    expect(providers.every((check) => check.remediation?.includes("set-key"))).toBe(true);
    expect(report.checks.find((check) => check.id === "ollama")?.status).toBe("ok");
  });

  it("marks missing keys as configured when present", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    const report = await runDoctor({
      projectRoot: dir,
      env: { OPENAI_API_KEY: "sk-test-0123456789" },
      homeDir: home,
      fetchImpl: ollamaFetch(),
    });
    const openai = report.checks.find((check) => check.id === "provider:openai");
    expect(openai?.status).toBe("ok");
    expect(openai?.detail).toContain("sk-t");
    expect(openai?.detail).not.toContain("sk-test-0123456789");
  });

  it("warns when the project is not initialized", async () => {
    const dir = tempDir();
    const report = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: dir,
      fetchImpl: ollamaFetch(),
    });
    expect(report.ok).toBe(true);
    expect(report.checks.find((check) => check.id === "project")?.status).toBe("warn");
  });

  it("outputs a valid DoctorReport with --json and exits 0", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    const result = await runEka(["doctor", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
      fetchImpl: ollamaFetch(),
    });
    expect(result.code).toBe(0);
    const report = parseJsonOutput<DoctorReport>(result.stdout);
    expect(report.ok).toBe(true);
    expect(report.checks.some((check) => check.id === "bun" && check.status === "ok")).toBe(true);
    expect(report.checks.some((check) => check.id === "git" && check.status === "ok")).toBe(true);
    expect(result.stderr).toBe("");
  });

  it("prints a human checklist with status symbols", async () => {
    const dir = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    const result = await runEka(["doctor"], {
      cwd: dir,
      env: {},
      fetchImpl: ollamaFetch(),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✓");
    expect(result.stdout).toContain("Bun");
    expect(result.stdout).toContain("Remediation");
  });
});
