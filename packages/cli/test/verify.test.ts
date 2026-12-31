import { join } from "node:path";
import {
  buildTaskBoard,
  createTask,
  initProject,
  openProject,
  writeProjectConfig,
} from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

async function setupProject(command: string) {
  const dir = tempDir();
  const home = tempDir();
  await initProject({ rootPath: dir, name: "Verify CLI", idea: "Check tasks" });
  const opened = await openProject(dir);
  writeProjectConfig(dir, {
    ...opened.config,
    verification: {
      ...opened.config.verification,
      enabled: true,
      commands: [{ kind: "test", command, timeoutSeconds: 30 }],
    },
    definitionOfDone: {
      ...opened.config.definitionOfDone,
      requiredChecks: ["test"],
      requireAcceptanceCriteria: true,
      maxChangedFiles: null,
      minCoverageDelta: null,
    },
  });
  const task = await createTask(opened.dbHandle.db, opened.project.id, {
    title: "Verify me",
    description: "Task to verify",
    acceptance: ["Works"],
    priority: 1,
    estimateRuns: 1,
    requirementIds: ["R-01"],
    filesHint: [],
    dependsOn: [],
  });
  opened.dbHandle.close();
  return { dir, home, task, projectId: opened.project.id };
}

describe("eka verify", () => {
  it("lists resolved verification commands with --list", async () => {
    const { dir, home, task } = await setupProject("echo ok");
    const result = await runEka(["verify", task.id, "--list", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const output = parseJsonOutput<{
      taskId: string;
      cwd: string;
      commands: Array<{ kind: string; command: string }>;
    }>(result.stdout);
    expect(output.taskId).toBe(task.id);
    expect(output.cwd).toBe(dir);
    expect(output.commands).toEqual([{ kind: "test", command: "echo ok", timeoutSeconds: 30 }]);
  });

  it("runs verification, persists evidence and reports DoD on the board", async () => {
    const { dir, home, task, projectId } = await setupProject("echo ok");
    const result = await runEka(["verify", task.id, "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const output = parseJsonOutput<{
      run: { id: string; status: string; summary: string };
      evidence: Array<{ kind: string; status: string; exitCode: number | null }>;
      checks: Array<{ status: string; checkKind: string }>;
      definitionOfDone: { ok: boolean; unmet: string[] };
    }>(result.stdout);
    expect(output.run.status).toBe("passed");
    expect(output.evidence).toHaveLength(1);
    expect(output.evidence[0]?.kind).toBe("test");
    expect(output.evidence[0]?.status).toBe("passed");
    expect(output.evidence[0]?.exitCode).toBe(0);
    expect(output.definitionOfDone.ok).toBe(true);
    expect(output.checks[0]?.status).toBe("passed");
    expect(output.checks[0]?.checkKind).toBe("test");

    const opened = await openProject(dir);
    const board = await buildTaskBoard(opened.dbHandle.db, projectId);
    opened.dbHandle.close();
    expect(board.tasks[0]?.verification).toMatchObject({
      runId: output.run.id,
      status: "passed",
      passed: 1,
      failed: 0,
      total: 1,
      dodOk: true,
    });
  });

  it("prints the result and exits 1 when verification fails", async () => {
    const { dir, home, task } = await setupProject("exit 4");
    const result = await runEka(["verify", task.id, "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("");
    const output = parseJsonOutput<{
      run: { status: string };
      evidence: Array<{ status: string; exitCode: number | null }>;
      definitionOfDone: { ok: boolean };
    }>(result.stdout);
    expect(output.run.status).toBe("failed");
    expect(output.evidence[0]?.status).toBe("failed");
    expect(output.evidence[0]?.exitCode).toBe(4);
    expect(output.definitionOfDone.ok).toBe(false);
  });

  it("rejects unknown task ids", async () => {
    const { dir, home } = await setupProject("echo ok");
    const result = await runEka(["verify", "T-999", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(result.code).toBe(1);
    const error = parseJsonOutput<{ error: { code: string } }>(result.stderr);
    expect(error.error.code).toBe("NOT_FOUND");
  });
});
