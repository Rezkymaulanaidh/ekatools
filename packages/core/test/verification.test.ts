import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectConfig } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/client";
import { runMigrations } from "../src/db/migrations";
import { createTask } from "../src/db/repositories/tasks";
import {
  getLatestVerificationRun,
  listTaskChecks,
  listVerificationEvidenceByRun,
} from "../src/db/repositories/verification";
import {
  detectVerificationCommands,
  parseCoveragePercent,
  runAndEvaluateVerification,
  type VerificationExecutor,
} from "../src/verification";
import { makeTempDir, removeDir } from "./helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function temp(): string {
  const dir = makeTempDir();
  tempDirs.push(dir);
  return dir;
}

function openDb(): DbHandle {
  const dir = temp();
  const handle = createDb(join(dir, "state.db"));
  runMigrations(handle.raw);
  handles.push(handle);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

async function seedTask(
  handle: DbHandle,
  acceptance: string[],
  requirementIds: string[] = ["R-01"],
) {
  const now = "2026-12-31T00:00:00.000Z";
  handle.raw.exec(`
    INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
    VALUES ('prj_ver', 'Verify', '/tmp/verify', 'main', 'en', 'builtin', '${now}', '${now}');
  `);
  return createTask(handle.db, "prj_ver", {
    title: "Verify task",
    description: "Run checks",
    acceptance,
    priority: 1,
    estimateRuns: 1,
    requirementIds,
    filesHint: [],
    dependsOn: [],
  });
}

describe("verification command detection", () => {
  it("detects package scripts using the package manager", () => {
    const dir = temp();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: {
          lint: "biome check .",
          typecheck: "tsc --noEmit",
          test: "vitest run",
          build: "vite build",
        },
      }),
    );
    writeFileSync(join(dir, "bun.lock"), "");
    const commands = detectVerificationCommands(dir, defaultProjectConfig({ id: "p", name: "P" }));
    expect(commands.map((command) => command.kind)).toEqual(["lint", "typecheck", "test", "build"]);
    expect(commands.find((command) => command.kind === "lint")?.command).toContain("lint");
    expect(commands.find((command) => command.kind === "test")?.command).toContain("test");
  });

  it("falls back to tsconfig and test runner detection", () => {
    const dir = temp();
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "tsconfig.json"), "{}");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ devDependencies: { vitest: "1.0.0" } }),
    );
    writeFileSync(join(dir, "pnpm-lock.yaml"), "");
    const commands = detectVerificationCommands(dir, defaultProjectConfig({ id: "p", name: "P" }));
    expect(commands.some((command) => command.kind === "typecheck")).toBe(true);
    expect(commands.some((command) => command.kind === "test")).toBe(true);
  });
});

describe("verification execution and definition of done", () => {
  it("runs commands, persists evidence, maps acceptance checks and evaluates DoD", async () => {
    const handle = openDb();
    const task = await seedTask(handle, ["Works"], ["R-01"]);
    const config = defaultProjectConfig({
      id: "p",
      name: "P",
      verification: {
        enabled: true,
        commands: [{ kind: "test", command: "fake-test", timeoutSeconds: 30 }],
        autoRun: true,
        autoRepairAttempts: 0,
        timeoutSeconds: 60,
      },
      definitionOfDone: {
        requiredChecks: ["test"],
        maxChangedFiles: null,
        minCoverageDelta: null,
        requireAcceptanceCriteria: true,
        enforceOnApproval: true,
      },
    });
    const calls: Array<{ command: string; cwd: string; timeoutMs: number }> = [];
    const executor: VerificationExecutor = (command, options) => {
      calls.push({ command, cwd: options.cwd, timeoutMs: options.timeoutMs });
      return {
        exitCode: 0,
        stdout: "All files | 85.5 | 80 | 90 | 85 |\n",
        stderr: "",
        durationMs: 12,
        timedOut: false,
      };
    };
    const result = await runAndEvaluateVerification({
      db: handle.db,
      projectId: "prj_ver",
      task,
      config,
      cwd: temp(),
      executor,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("fake-test");
    expect(calls[0]?.timeoutMs).toBe(30_000);
    expect(result.run.status).toBe("passed");
    expect(result.run.coverage).toEqual({ percent: 85.5 });
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0]?.status).toBe("passed");
    expect(result.evidence[0]?.exitCode).toBe(0);
    expect(result.definitionOfDone.ok).toBe(true);
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]?.status).toBe("passed");
    expect(result.checks[0]?.checkKind).toBe("test");
    expect(result.checks[0]?.lastEvidenceId).toBe(result.evidence[0]?.id);
    expect((await getLatestVerificationRun(handle.db, task.id))?.id).toBe(result.run.id);
    expect(await listVerificationEvidenceByRun(handle.db, result.run.id)).toHaveLength(1);
    expect(await listTaskChecks(handle.db, task.id)).toHaveLength(1);
  });

  it("records failures and reports unmet definition-of-done requirements", async () => {
    const handle = openDb();
    const task = await seedTask(handle, [], []);
    const config = defaultProjectConfig({
      id: "p",
      name: "P",
      verification: {
        enabled: true,
        commands: [{ kind: "lint", command: "fake-lint", timeoutSeconds: 30 }],
        autoRun: true,
        autoRepairAttempts: 0,
        timeoutSeconds: 60,
      },
      definitionOfDone: {
        requiredChecks: ["lint", "test"],
        maxChangedFiles: null,
        minCoverageDelta: null,
        requireAcceptanceCriteria: true,
        enforceOnApproval: true,
      },
    });
    const result = await runAndEvaluateVerification({
      db: handle.db,
      projectId: "prj_ver",
      task,
      config,
      cwd: temp(),
      executor: () => ({ exitCode: 2, stdout: "", stderr: "boom", durationMs: 5, timedOut: false }),
    });
    expect(result.run.status).toBe("failed");
    expect(result.evidence[0]?.status).toBe("failed");
    expect(result.evidence[0]?.exitCode).toBe(2);
    expect(result.definitionOfDone.ok).toBe(false);
    expect(result.definitionOfDone.failedChecks).toContain("lint");
    expect(result.definitionOfDone.missingChecks).toContain("test");
    expect(result.definitionOfDone.unmet.join(" ")).toContain("acceptance criteria");
  });

  it("enforces coverage delta against the previous verification run", async () => {
    const handle = openDb();
    const task = await seedTask(handle, ["Works"]);
    const config = defaultProjectConfig({
      id: "p",
      name: "P",
      verification: {
        enabled: true,
        commands: [{ kind: "test", command: "coverage", timeoutSeconds: 30 }],
        autoRun: true,
        autoRepairAttempts: 0,
        timeoutSeconds: 60,
      },
      definitionOfDone: {
        requiredChecks: ["test"],
        maxChangedFiles: null,
        minCoverageDelta: 0,
        requireAcceptanceCriteria: true,
        enforceOnApproval: true,
      },
    });
    const cwd = temp();
    await runAndEvaluateVerification({
      db: handle.db,
      projectId: "prj_ver",
      task,
      config,
      cwd,
      executor: () => ({
        exitCode: 0,
        stdout: "All files | 90.0 |\n",
        stderr: "",
        durationMs: 3,
      }),
    });
    const second = await runAndEvaluateVerification({
      db: handle.db,
      projectId: "prj_ver",
      task,
      config,
      cwd,
      executor: () => ({
        exitCode: 0,
        stdout: "All files | 85.0 |\n",
        stderr: "",
        durationMs: 3,
      }),
    });
    expect(second.definitionOfDone.coverageDelta).toBeCloseTo(-5);
    expect(second.definitionOfDone.ok).toBe(false);
    expect(second.definitionOfDone.unmet.join(" ").toLowerCase()).toContain("coverage");
    expect(second.run.status).toBe("failed");
  });

  it("runs package-scoped commands in their package directory", async () => {
    const handle = openDb();
    const task = await seedTask(handle, ["Works"]);
    const cwd = temp();
    mkdirSync(join(cwd, "packages/core"), { recursive: true });
    const config = defaultProjectConfig({
      id: "p",
      name: "P",
      verification: {
        enabled: true,
        commands: [],
        autoRun: true,
        autoRepairAttempts: 0,
        timeoutSeconds: 60,
      },
      definitionOfDone: {
        requiredChecks: ["test"],
        maxChangedFiles: null,
        minCoverageDelta: null,
        requireAcceptanceCriteria: true,
        enforceOnApproval: true,
      },
    });
    let executedCwd = "";
    await runAndEvaluateVerification({
      db: handle.db,
      projectId: "prj_ver",
      task,
      config,
      cwd,
      commands: [{ kind: "test", command: "pkg-test", timeoutSeconds: 30, cwd: "packages/core" }],
      executor: (command, options) => {
        expect(command).toBe("pkg-test");
        executedCwd = options.cwd;
        return { exitCode: 0, stdout: "ok", stderr: "", durationMs: 1 };
      },
    });
    expect(executedCwd).toBe(join(cwd, "packages/core"));
  });

  it("parses common coverage outputs", () => {
    expect(parseCoveragePercent("All files | 85.5 | 70 |")).toBe(85.5);
    expect(parseCoveragePercent("statements : 91.2% ( 10/11 )")).toBe(91.2);
    expect(parseCoveragePercent("no coverage here")).toBeNull();
  });
});
