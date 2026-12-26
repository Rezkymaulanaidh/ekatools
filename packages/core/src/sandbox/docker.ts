import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { EkaError, type SandboxConfig } from "@ekatools/shared";
import { runGit } from "../workspace/git";
import {
  createHostProcessExecutor,
  type ProcessExecutor,
  type ProcessHandle,
  type ProcessSpec,
} from "./executor";

export interface DockerCli {
  info(): Promise<boolean>;
  imageExists(image: string): Promise<boolean>;
  removeContainer(name: string): Promise<void>;
  listManagedContainers(label: string): Promise<string[]>;
}

export interface BuildDockerRunArgsInput {
  sandbox: SandboxConfig;
  runId: string;
  taskId: string;
  worktree: string;
  cwd: string;
  gitDir?: string | null;
  gitCommonDir?: string | null;
  containerName: string;
  workspaceLabel: string;
  uid: number;
  gid: number;
  hostEnv: Record<string, string | undefined>;
  argv: string[];
}

export interface DockerProcessExecutorInput {
  sandbox: SandboxConfig;
  runId: string;
  taskId: string;
  worktree: string;
  cwd: string;
  gitDir: string | null;
  gitCommonDir: string | null;
  env: Record<string, string | undefined>;
  uid: number;
  gid: number;
  dockerCli: DockerCli;
  workspaceLabel: string;
  timeoutMs?: number;
  spawnProcess?: (spec: ProcessSpec) => ProcessHandle;
}

const DOCKER_INFO_TIMEOUT_MS = 10_000;
const DOCKER_CLEANUP_TIMEOUT_MS = 30_000;

async function runDocker(
  args: string[],
  timeoutMs: number,
): Promise<{ exitCode: number; stdout: string }> {
  try {
    const proc = Bun.spawn(["docker", ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: process.env.HOME ?? "/tmp",
      },
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // already exited
      }
    }, timeoutMs);
    timer.unref();
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      void stderr;
      return { exitCode: exitCode ?? -1, stdout };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { exitCode: -1, stdout: "" };
  }
}

export function createDockerCli(): DockerCli {
  return {
    async info() {
      const result = await runDocker(
        ["info", "--format", "{{.ServerVersion}}"],
        DOCKER_INFO_TIMEOUT_MS,
      );
      return result.exitCode === 0 && result.stdout.trim().length > 0;
    },
    async imageExists(image) {
      const result = await runDocker(
        ["image", "inspect", "--format", "{{.Id}}", image],
        DOCKER_INFO_TIMEOUT_MS,
      );
      return result.exitCode === 0 && result.stdout.trim().length > 0;
    },
    async removeContainer(name) {
      await runDocker(["rm", "-f", name], DOCKER_CLEANUP_TIMEOUT_MS);
    },
    async listManagedContainers(label) {
      const result = await runDocker(
        [
          "ps",
          "-aq",
          "--filter",
          "label=eka.managed=true",
          "--filter",
          `label=eka.workspace=${label}`,
        ],
        DOCKER_INFO_TIMEOUT_MS,
      );
      if (result.exitCode !== 0) return [];
      return result.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    },
  };
}

export async function assertSandboxReady(
  sandbox: SandboxConfig,
  docker: DockerCli = createDockerCli(),
): Promise<void> {
  if (sandbox.mode !== "docker") return;
  const image = sandbox.image.trim();
  if (image.length === 0) {
    throw new EkaError(
      "SANDBOX_UNAVAILABLE",
      "Docker sandbox is enabled but no image is configured",
      {
        details: { reason: "missing_image" },
        remediation:
          "Set a Docker image in project Sandbox settings, or switch Sandbox mode to none.",
      },
    );
  }
  let dockerReady = false;
  try {
    dockerReady = await docker.info();
  } catch {
    dockerReady = false;
  }
  if (!dockerReady) {
    throw new EkaError(
      "SANDBOX_UNAVAILABLE",
      "Docker sandbox is enabled but Docker is not installed or the daemon is unreachable",
      {
        details: { reason: "docker_unavailable" },
        remediation:
          "Install/start Docker and verify `docker info` works, or switch Sandbox mode to none in project settings.",
      },
    );
  }
  let exists = false;
  try {
    exists = await docker.imageExists(image);
  } catch {
    exists = false;
  }
  if (!exists) {
    throw new EkaError(
      "SANDBOX_UNAVAILABLE",
      `Docker image "${image}" is not available locally`,
      {
        details: { reason: "image_missing", image },
        remediation: `Build or pull the image manually (for example \`docker pull ${image}\`), then retry; ekatools never pulls images automatically.`,
      },
    );
  }
}

export function resolveWorktreeGitPaths(worktree: string): {
  gitDir: string | null;
  gitCommonDir: string | null;
} {
  const read = (flag: string): string | null => {
    const absolute = runGit(["rev-parse", "--path-format=absolute", flag], {
      cwd: worktree,
      allowFailure: true,
    });
    if (absolute.ok && absolute.stdout.trim().length > 0) return absolute.stdout.trim();
    const relative = runGit(["rev-parse", flag], { cwd: worktree, allowFailure: true });
    const value = relative.stdout.trim();
    if (!relative.ok || value.length === 0) return null;
    return resolve(worktree, value);
  };
  return { gitDir: read("--git-dir"), gitCommonDir: read("--git-common-dir") };
}

export function buildDockerRunArgs(input: BuildDockerRunArgsInput): string[] {
  const args: string[] = [
    "run",
    "--rm",
    "--name",
    input.containerName,
    "--label",
    "eka.managed=true",
    "--label",
    `eka.run=${input.runId}`,
    "--label",
    `eka.workspace=${input.workspaceLabel}`,
    "--network",
    input.sandbox.network,
    "--read-only",
    "--tmpfs",
    "/tmp:rw,size=256m",
    "--tmpfs",
    "/tmp/eka-home:rw,size=64m",
    "--user",
    `${input.uid}:${input.gid}`,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--workdir",
    input.cwd,
    "--mount",
    `type=bind,source=${input.worktree},target=${input.worktree}`,
  ];
  if (
    input.gitCommonDir &&
    input.gitCommonDir !== input.gitDir
  ) {
    args.push(
      "--mount",
      `type=bind,source=${input.gitCommonDir},target=${input.gitCommonDir},readonly`,
    );
  }
  if (input.gitDir) {
    args.push("--mount", `type=bind,source=${input.gitDir},target=${input.gitDir}`);
  }
  args.push("-e", "HOME=/tmp/eka-home");
  args.push(
    "-e",
    `EKA_TASK_ID=${input.taskId}`,
    "-e",
    `EKA_RUN_ID=${input.runId}`,
    "-e",
    `EKA_WORKTREE=${input.worktree}`,
  );
  const allowed = [...new Set(input.sandbox.envAllowlist ?? [])].sort();
  for (const key of allowed) {
    if (key === "PATH" || key === "HOME" || key.startsWith("EKA_")) continue;
    const value = input.hostEnv[key];
    if (value === undefined) continue;
    args.push("-e", `${key}=${value}`);
  }
  args.push(input.sandbox.image, ...input.argv);
  return args;
}

function sanitizeContainerPart(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 64);
  return cleaned.length > 0 ? cleaned : "run";
}

export function workspaceLabelFor(rootPath: string): string {
  const absolute = resolve(rootPath);
  return createHash("sha256").update(absolute).digest("hex").slice(0, 16);
}

export function createDockerProcessExecutor(input: DockerProcessExecutorInput): ProcessExecutor {
  const active = new Map<string, ProcessHandle>();
  const removals = new Map<string, Promise<void>>();
  let counter = 0;

  const removeOnce = (name: string): Promise<void> => {
    const existing = removals.get(name);
    if (existing) return existing;
    const removal = input.dockerCli.removeContainer(name).catch(() => undefined);
    removals.set(name, removal);
    return removal;
  };

  const spawn = (spec: ProcessSpec): ProcessHandle => {
    counter += 1;
    const containerName = `eka-run-${sanitizeContainerPart(input.runId)}-${counter}`;
    const args = buildDockerRunArgs({
      sandbox: input.sandbox,
      runId: input.runId,
      taskId: input.taskId,
      worktree: input.worktree,
      cwd: input.cwd,
      gitDir: input.gitDir,
      gitCommonDir: input.gitCommonDir,
      containerName,
      workspaceLabel: input.workspaceLabel,
      uid: input.uid,
      gid: input.gid,
      hostEnv: input.env,
      argv: spec.argv,
    });
    const spawnDocker =
      input.spawnProcess ?? ((dockerSpec: ProcessSpec) => createHostProcessExecutor().spawn(dockerSpec));
    const raw = spawnDocker({
      argv: ["docker", ...args],
      cwd: spec.cwd,
      env: {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: process.env.HOME ?? "/tmp",
      },
    });
    active.set(containerName, raw);
    const wrapped: ProcessHandle = {
      pid: raw.pid,
      stdout: raw.stdout,
      stderr: raw.stderr,
      exited: raw.exited.finally(() => {
        active.delete(containerName);
      }),
      kill(signal) {
        raw.kill(signal);
        void removeOnce(containerName);
      },
    };
    return wrapped;
  };

  return {
    mode: "docker",
    spawn,
    async cleanup() {
      const names = [...active.keys()];
      for (const [name, handle] of active) {
        handle.kill("SIGTERM");
        await removeOnce(name);
        active.delete(name);
      }
      await Promise.all(names.map((name) => removeOnce(name)));
    },
  };
}

export async function cleanupManagedContainers(
  docker: DockerCli,
  workspaceLabel: string,
): Promise<string[]> {
  const names = await docker.listManagedContainers(workspaceLabel);
  for (const name of names) {
    await docker.removeContainer(name).catch(() => undefined);
  }
  return names;
}
