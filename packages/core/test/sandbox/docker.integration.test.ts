import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHostProcessExecutor, createProcessExecutor } from "../../src/sandbox/executor";
import { createCommandRunner } from "../../src/sandbox/command-runner";
import { makeTempDir, makeGitRepo, removeDir, runGit } from "../helpers";

describe.runIf(process.env.EKA_DOCKER_TESTS === "1")("Docker sandbox integration", () => {
  it("runs read-only container with writable worktree mount and cleans up on abort", async () => {
    const root = makeTempDir("ekatools-docker-int-");
    try {
      makeGitRepo(root);
      runGit(root, ["-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "init"]);
      const image = process.env.EKA_DOCKER_TEST_IMAGE ?? "busybox:1.36";
      const executor = await createProcessExecutor({
        mode: "docker",
        sandbox: {
          mode: "docker",
          image,
          network: "none",
          envAllowlist: [],
        },
        runId: "run_integration",
        taskId: "T-1",
        worktree: root,
        projectRoot: root,
        env: {},
        homeDir: "/tmp",
        uid: typeof process.getuid === "function" ? process.getuid() : 1000,
        gid: typeof process.getgid === "function" ? process.getgid() : 1000,
        workspaceLabel: "integration",
      });
      try {
        const run = createCommandRunner(executor);
        const write = await run({
          command: "echo ok > sandbox-output.txt && test ! -w /etc",
          cwd: root,
          timeoutSeconds: 30,
        });
        expect(write.ok).toBe(true);
        const controller = new AbortController();
        const hanging = run({
          command: "sleep 60",
          cwd: root,
          timeoutSeconds: 30,
          signal: controller.signal,
        });
        setTimeout(() => controller.abort(), 250);
        const cancelled = await hanging;
        expect(cancelled.ok).toBe(false);
      } finally {
        await executor.cleanup();
      }
    } finally {
      removeDir(root);
    }
  }, 60_000);

  it("host executor remains available without Docker", async () => {
    const executor = createHostProcessExecutor();
    expect(executor.mode).toBe("none");
    const run = createCommandRunner(executor);
    const result = await run({ command: "pwd", cwd: join("/tmp"), timeoutSeconds: 5 });
    expect(result.ok).toBe(true);
  });
});
