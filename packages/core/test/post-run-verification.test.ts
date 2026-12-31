import { join } from "node:path";
import { defaultProjectConfig } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/client";
import { runMigrations } from "../src/db/migrations";
import { listAuditEvents } from "../src/db/repositories/audit";
import { createTask } from "../src/db/repositories/tasks";
import {
  listVerificationEvidenceForTask,
  listVerificationRunsForTask,
} from "../src/db/repositories/verification";
import {
  runAndEvaluateVerification,
  runPostRunVerification,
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

async function setup(acceptance = ["Works"]) {
  const handle = createDb(join(temp(), "state.db"));
  runMigrations(handle.raw);
  handles.push(handle);
  const now = "2026-12-31T00:00:00.000Z";
  handle.raw.exec(`
    INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
    VALUES ('prj_post', 'Post', '/tmp/post', 'main', 'en', 'builtin', '${now}', '${now}');
  `);
  const task = await createTask(handle.db, "prj_post", {
    title: "Post run",
    description: "Verify after run",
    acceptance,
    priority: 1,
    estimateRuns: 1,
    requirementIds: ["R-01"],
    filesHint: [],
    dependsOn: [],
  });
  return { handle, task };
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

function insertRun(handle: DbHandle, taskId: string, id: string): void {
  handle.raw.exec(
    `INSERT INTO runs (id, task_id, agent, status, created_at) VALUES ('${id}', '${taskId}', 'builtin', 'running', '2026-12-31T00:00:00.000Z')`,
  );
}

function config(
  autoRepairAttempts: number,
  commands = [{ kind: "test" as const, command: "check", timeoutSeconds: 30 }],
) {
  return defaultProjectConfig({
    id: "prj_post",
    name: "Post",
    verification: {
      enabled: true,
      commands,
      autoRun: true,
      autoRepairAttempts,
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
}

describe("post-run verification", () => {
  it("skips when commands are empty or autoRun is disabled", async () => {
    const { handle, task } = await setup();
    const skippedEmpty = await runPostRunVerification({
      db: handle.db,
      projectId: "prj_post",
      task,
      config: config(0, []),
      worktree: temp(),
      runId: "run_1",
    });
    expect(skippedEmpty.status).toBe("skipped");
    expect(skippedEmpty.verification).toBeNull();

    const disabled = await runPostRunVerification({
      db: handle.db,
      projectId: "prj_post",
      task,
      config: { ...config(0), verification: { ...config(0).verification, autoRun: false } },
      worktree: temp(),
      runId: "run_1",
    });
    expect(disabled.status).toBe("skipped");
    expect(await listVerificationRunsForTask(handle.db, task.id)).toEqual([]);
  });

  it("records passing verification evidence and an audit event", async () => {
    const { handle, task } = await setup();
    insertRun(handle, task.id, "run_ok");
    const result = await runPostRunVerification({
      db: handle.db,
      projectId: "prj_post",
      task,
      config: config(0),
      worktree: temp(),
      runId: "run_ok",
      executor: () => ({ exitCode: 0, stdout: "All files | 80.0 |", stderr: "", durationMs: 1 }),
    });
    expect(result.status).toBe("passed");
    expect(result.attempts).toBe(0);
    expect(result.verification?.run.status).toBe("passed");
    expect(await listVerificationEvidenceForTask(handle.db, task.id)).toHaveLength(1);
    const audit = await listAuditEvents(handle.db, "prj_post", task.id);
    expect(audit.map((event) => event.type)).toContain("verification.post_run");
  });

  it("repairs failed verification within the configured attempt bound", async () => {
    const { handle, task } = await setup();
    const worktree = temp();
    let repairCalls = 0;
    const repairNotes: string[][] = [];
    const executor: VerificationExecutor = (command) => {
      expect(command).toBe("check");
      // Detection runs on the worktree; use configured command so no extra executors are invoked.
      return repairCalls === 0
        ? { exitCode: 1, stdout: "", stderr: "lint failed", durationMs: 2 }
        : { exitCode: 0, stdout: "All files | 80.0 |", stderr: "", durationMs: 2 };
    };
    const realEvaluate = runAndEvaluateVerification;
    expect(realEvaluate).toBeTypeOf("function");

    insertRun(handle, task.id, "run_1");
    const result = await runPostRunVerification({
      db: handle.db,
      projectId: "prj_post",
      task,
      config: config(2),
      worktree,
      runId: "run_1",
      executor,
      repair: async ({ attempt, failureNotes }) => {
        repairCalls = attempt;
        repairNotes.push(failureNotes);
        insertRun(handle, task.id, `run_repair_${attempt}`);
        return { runId: `run_repair_${attempt}`, status: "succeeded" };
      },
    });
    expect(result.status).toBe("passed");
    expect(result.attempts).toBe(1);
    expect(result.history).toHaveLength(2);
    expect(repairNotes[0]?.join("\n")).toContain("lint failed");
    expect(await listVerificationRunsForTask(handle.db, task.id)).toHaveLength(2);
  });

  it("stops after the configured attempts when repairs do not resolve failures", async () => {
    const { handle, task } = await setup();
    const worktree = temp();
    const repairRunIds: string[] = [];
    insertRun(handle, task.id, "run_1");
    const result = await runPostRunVerification({
      db: handle.db,
      projectId: "prj_post",
      task,
      config: config(2),
      worktree,
      runId: "run_1",
      executor: () => ({ exitCode: 1, stdout: "", stderr: "still failing", durationMs: 1 }),
      repair: async ({ attempt }) => {
        repairRunIds.push(`run_repair_${attempt}`);
        insertRun(handle, task.id, `run_repair_${attempt}`);
        return { runId: `run_repair_${attempt}`, status: "succeeded" };
      },
    });
    expect(result.status).toBe("failed");
    expect(result.attempts).toBe(2);
    expect(result.history).toHaveLength(3);
    expect(repairRunIds).toEqual(["run_repair_1", "run_repair_2"]);
    expect(await listVerificationRunsForTask(handle.db, task.id)).toHaveLength(3);
  });
});
