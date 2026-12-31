import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentAdapter,
  createBuiltinRegistry,
  listTasks,
  listVerificationRunsForTask,
  openProject,
  PluginRegistry,
  writeProjectConfig,
} from "@ekatools/core";
import type { RunEvent } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createProjectRunStarter } from "../src/runs/starter";
import { cleanupDirs, seedPlan } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function repairAwareAdapter(onRun: (worktree: string, prompt: string) => void): AgentAdapter {
  return {
    id: "repair-agent",
    binary: "repair-agent",
    detect: async () => ({
      id: "repair-agent",
      binary: "repair-agent",
      available: true,
      version: "1.0.0",
      flags: [],
      installHint: "",
    }),
    run: async (input) => {
      onRun(input.worktree, input.prompt);
      return { status: "succeeded", exitCode: 0, durationMs: 1 };
    },
  };
}

function registryWith(adapter: AgentAdapter): PluginRegistry {
  return new PluginRegistry({
    plugins: [
      {
        plugin: {
          apiVersion: 1,
          name: "repair-plugin",
          version: "1.0.0",
          adapters: [adapter],
          deployProviders: [],
        },
        path: "/plugins/repair.mjs",
        specName: "repair-plugin",
        source: "config",
      },
    ],
  });
}

describe("post-run verification in the run starter", () => {
  it("repairs a failed verification in a bounded child run and succeeds", async () => {
    const seeded = await seedPlan();
    execFileSync("git", ["init", "-b", "main"], { cwd: seeded.dir });
    execFileSync("git", ["config", "user.email", "dev@example.com"], { cwd: seeded.dir });
    execFileSync("git", ["config", "user.name", "Dev"], { cwd: seeded.dir });
    execFileSync("git", ["add", "-A"], { cwd: seeded.dir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: seeded.dir, stdio: "ignore" });

    const opened = openProject(seeded.dir);
    try {
      writeProjectConfig(seeded.dir, {
        ...opened.config,
        verification: {
          enabled: true,
          commands: [{ kind: "test", command: "test -f repaired.txt", timeoutSeconds: 10 }],
          autoRun: true,
          autoRepairAttempts: 1,
          timeoutSeconds: 30,
        },
        definitionOfDone: {
          ...opened.config.definitionOfDone,
          requiredChecks: ["test"],
          requireAcceptanceCriteria: false,
          maxChangedFiles: null,
          minCoverageDelta: null,
        },
      });
      const task = (await listTasks(opened.dbHandle.db, seeded.projectId))[0];
      if (!task) throw new Error("missing seeded task");
      let calls = 0;
      const prompts: string[] = [];
      const adapter = repairAwareAdapter((worktree, prompt) => {
        calls += 1;
        prompts.push(prompt);
        writeFileSync(join(worktree, calls === 1 ? "initial.txt" : "repaired.txt"), "ok\n");
      });
      const registry = createBuiltinRegistry();
      const pluginRegistry = registryWith(adapter);
      const starter = createProjectRunStarter({
        db: opened.dbHandle.db,
        projectRoot: seeded.dir,
        env: {},
        homeDir: seeded.homeDir,
        pluginRegistry,
      });
      const result = await starter({
        taskId: task.id,
        runId: "run_post_verify",
        agent: "repair-agent",
        signal: AbortSignal.timeout(30_000),
        emit: (_event: RunEvent) => undefined,
      });
      expect(registry).toBeTruthy();
      expect(result).toEqual({ status: "succeeded", exitCode: 0 });
      expect(calls).toBe(2);
      expect(prompts[1]).toContain("Verification repair notes");
      expect(prompts[1]).toContain("test");
      const runs = await opened.dbHandle.db
        .selectFrom("runs")
        .selectAll()
        .where("taskId", "=", task.id)
        .orderBy("createdAt", "asc")
        .execute();
      expect(runs.length).toBeGreaterThanOrEqual(2);
      expect(runs.some((run) => run.parentRunId === "run_post_verify")).toBe(true);
      const verificationRuns = await listVerificationRunsForTask(opened.dbHandle.db, task.id);
      expect(verificationRuns.map((run) => run.status)).toEqual(["passed", "failed"]);
    } finally {
      opened.dbHandle.close();
    }
  });
});
