import type { SandboxConfig } from "@ekatools/shared";
import type { DockerCli } from "./docker";

export interface ProcessSpec {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface ProcessHandle {
  pid: number | null;
  stdout: ReadableStream<Uint8Array> | null;
  stderr: ReadableStream<Uint8Array> | null;
  exited: Promise<number>;
  kill(signal?: NodeJS.Signals): void;
}

export interface ProcessExecutor {
  mode: "none" | "docker";
  spawn(spec: ProcessSpec): ProcessHandle;
  cleanup(): Promise<void>;
}

export interface CreateProcessExecutorInput {
  mode: "none" | "docker";
  sandbox: SandboxConfig;
  runId: string;
  taskId: string;
  worktree: string;
  projectRoot: string;
  env: Record<string, string | undefined>;
  homeDir: string;
  uid: number;
  gid: number;
  dockerCli?: DockerCli;
  workspaceLabel?: string;
  timeoutMs?: number;
}

export function createHostProcessExecutor(): ProcessExecutor {
  return {
    mode: "none",
    spawn(spec) {
      const proc = Bun.spawn(spec.argv, {
        cwd: spec.cwd,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        detached: true,
        env: spec.env,
      });
      const pid = proc.pid;
      return {
        pid: typeof pid === "number" ? pid : null,
        stdout: proc.stdout as ReadableStream<Uint8Array>,
        stderr: proc.stderr as ReadableStream<Uint8Array>,
        exited: proc.exited,
        kill(signal = "SIGTERM") {
          try {
            process.kill(-proc.pid, signal);
          } catch {
            try {
              proc.kill(signal);
            } catch {
              // already gone
            }
          }
        },
      };
    },
    async cleanup() {},
  };
}

export async function createProcessExecutor(
  input: CreateProcessExecutorInput,
): Promise<ProcessExecutor> {
  if (input.mode === "none") return createHostProcessExecutor();
  const {
    assertSandboxReady,
    createDockerCli,
    createDockerProcessExecutor,
    resolveWorktreeGitPaths,
  } = await import("./docker");
  const dockerCli = input.dockerCli ?? createDockerCli();
  await assertSandboxReady(input.sandbox, dockerCli);
  const gitPaths = resolveWorktreeGitPaths(input.worktree);
  return createDockerProcessExecutor({
    sandbox: input.sandbox,
    runId: input.runId,
    taskId: input.taskId,
    worktree: input.worktree,
    cwd: input.worktree,
    gitDir: gitPaths.gitDir,
    gitCommonDir: gitPaths.gitCommonDir,
    env: input.env,
    uid: input.uid,
    gid: input.gid,
    dockerCli,
    workspaceLabel: input.workspaceLabel ?? input.projectRoot,
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
  });
}
