import { EkaError, type SandboxConfig } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import type { ProcessHandle } from "../../src/sandbox/executor";
import {
  assertSandboxReady,
  buildDockerRunArgs,
  cleanupManagedContainers,
  createDockerProcessExecutor,
  type DockerCli,
} from "../../src/sandbox/docker";

const dockerSandbox: SandboxConfig = {
  mode: "docker",
  image: "example/eka-sandbox:1",
  network: "none",
  envAllowlist: ["FOO", "MISSING"],
};

function fakeDocker(overrides: Partial<DockerCli> = {}): DockerCli & {
  calls: string[];
  removed: string[];
} {
  const calls: string[] = [];
  const removed: string[] = [];
  return {
    calls,
    removed,
    info: async () => true,
    imageExists: async () => true,
    removeContainer: async (name) => {
      removed.push(name);
    },
    listManagedContainers: async () => [],
    ...overrides,
  };
}

function handle(overrides: Partial<ProcessHandle> = {}): ProcessHandle {
  return {
    pid: 10,
    stdout: null,
    stderr: null,
    exited: new Promise<number>(() => {}),
    kill: () => {},
    ...overrides,
  };
}

describe("buildDockerRunArgs", () => {
  it("pins mounts, isolation flags, labels, and filtered environment", () => {
    const args = buildDockerRunArgs({
      sandbox: dockerSandbox,
      runId: "run_1",
      taskId: "T-01",
      worktree: "/tmp/wt",
      cwd: "/tmp/wt/packages/app",
      gitDir: "/repo/.git/worktrees/T-01",
      gitCommonDir: "/repo/.git",
      containerName: "eka-run-run_1-1",
      workspaceLabel: "workspace-1",
      uid: 1000,
      gid: 1001,
      hostEnv: {
        FOO: "bar",
        SECRET_TOKEN: "must-not-leak",
        OPENAI_API_KEY: "sk-must-not-leak",
        MISSING: undefined,
      },
      argv: ["/bin/sh", "-c", "echo ok"],
    });

    const joined = args.join(" ");
    expect(args.slice(0, 2)).toEqual(["run", "--rm"]);
    expect(args).toContain("--name");
    expect(args).toContain("eka-run-run_1-1");
    expect(joined).toContain("--label eka.managed=true");
    expect(joined).toContain("--label eka.run=run_1");
    expect(joined).toContain("--label eka.workspace=workspace-1");
    expect(joined).toContain("--network none");
    expect(joined).toContain("--read-only");
    expect(joined).toContain("--tmpfs /tmp:rw,size=256m");
    expect(joined).toContain("--user 1000:1001");
    expect(joined).toContain("--cap-drop ALL");
    expect(joined).toContain("--security-opt no-new-privileges");
    expect(joined).toContain("--workdir /tmp/wt/packages/app");
    expect(joined).toContain("type=bind,source=/tmp/wt,target=/tmp/wt");
    expect(joined).toContain(
      "type=bind,source=/repo/.git,target=/repo/.git,readonly",
    );
    expect(joined).toContain(
      "type=bind,source=/repo/.git/worktrees/T-01,target=/repo/.git/worktrees/T-01",
    );
    expect(joined).toContain("HOME=/tmp/eka-home");
    expect(joined).toContain("EKA_TASK_ID=T-01");
    expect(joined).toContain("EKA_RUN_ID=run_1");
    expect(joined).toContain("EKA_WORKTREE=/tmp/wt");
    expect(joined).toContain("FOO=bar");
    expect(joined).not.toContain("SECRET_TOKEN");
    expect(joined).not.toContain("must-not-leak");
    expect(joined).not.toContain("OPENAI_API_KEY");
    expect(joined).not.toContain("MISSING=");
    expect(joined).not.toContain("PATH=");
    expect(joined).not.toContain("docker.sock");
    expect(joined).not.toContain("--privileged");
    expect(args.slice(-4)).toEqual([
      "example/eka-sandbox:1",
      "/bin/sh",
      "-c",
      "echo ok",
    ]);
  });

  it("uses bridge networking only when configured", () => {
    const args = buildDockerRunArgs({
      sandbox: { ...dockerSandbox, network: "bridge", envAllowlist: [] },
      runId: "r",
      taskId: "T",
      worktree: "/w",
      cwd: "/w",
      containerName: "c",
      workspaceLabel: "ws",
      uid: 1,
      gid: 2,
      hostEnv: {},
      argv: ["true"],
    });
    expect(args.join(" ")).toContain("--network bridge");
  });
});

describe("assertSandboxReady", () => {
  it("is a no-op when sandbox mode is none", async () => {
    let called = false;
    const docker = fakeDocker({
      info: async () => {
        called = true;
        return false;
      },
    });
    await expect(
      assertSandboxReady({ ...dockerSandbox, mode: "none" }, docker),
    ).resolves.toBeUndefined();
    expect(called).toBe(false);
  });

  it("fails with SANDBOX_UNAVAILABLE when Docker is missing or daemon unreachable", async () => {
    const docker = fakeDocker({ info: async () => false });
    await expect(assertSandboxReady(dockerSandbox, docker)).rejects.toMatchObject({
      code: "SANDBOX_UNAVAILABLE",
      remediation: expect.stringMatching(/Docker/i),
    });
  });

  it("fails with SANDBOX_UNAVAILABLE when the image is missing locally and never pulls", async () => {
    let pulled = false;
    const docker = fakeDocker({
      imageExists: async () => false,
      ...({ pull: async () => (pulled = true) } as object),
    });
    let thrown: unknown;
    try {
      await assertSandboxReady(dockerSandbox, docker);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(EkaError);
    expect((thrown as EkaError).code).toBe("SANDBOX_UNAVAILABLE");
    expect((thrown as EkaError).message).toContain("example/eka-sandbox:1");
    expect((thrown as EkaError).remediation).toMatch(/docker pull|build/i);
    expect(pulled).toBe(false);
  });

  it("fails clearly when the image is blank", async () => {
    const docker = fakeDocker();
    await expect(
      assertSandboxReady({ ...dockerSandbox, image: "" }, docker),
    ).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE" });
  });

  it("succeeds when Docker, daemon, and image are ready", async () => {
    const docker = fakeDocker();
    await expect(assertSandboxReady(dockerSandbox, docker)).resolves.toBeUndefined();
  });
});

describe("createDockerProcessExecutor", () => {
  it("wraps spawns in docker run and removes the container on kill", async () => {
    const docker = fakeDocker();
    const specs: { argv: string[]; cwd: string }[] = [];
    let killed = false;
    const executor = createDockerProcessExecutor({
      sandbox: dockerSandbox,
      runId: "run_kill",
      taskId: "T-01",
      worktree: "/tmp/wt",
      cwd: "/tmp/wt",
      gitDir: null,
      gitCommonDir: null,
      env: { FOO: "bar" },
      uid: 1000,
      gid: 1000,
      dockerCli: docker,
      workspaceLabel: "ws",
      spawnProcess: (spec) => {
        specs.push({ argv: spec.argv, cwd: spec.cwd });
        return handle({
          kill: () => {
            killed = true;
          },
        });
      },
    });
    expect(executor.mode).toBe("docker");
    const proc = executor.spawn({
      argv: ["/bin/sh", "-c", "sleep 10"],
      cwd: "/tmp/wt",
      env: {},
    });
    expect(specs[0]?.argv[0]).toBe("docker");
    expect(specs[0]?.argv).toContain("--read-only");
    expect(specs[0]?.argv).toContain("eka-run-run_kill-1");
    proc.kill();
    expect(killed).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(docker.removed).toContain("eka-run-run_kill-1");
  });

  it("cleanup removes containers spawned by this executor", async () => {
    const docker = fakeDocker();
    const executor = createDockerProcessExecutor({
      sandbox: dockerSandbox,
      runId: "run_clean",
      taskId: "T-01",
      worktree: "/tmp/wt",
      cwd: "/tmp/wt",
      gitDir: null,
      gitCommonDir: null,
      env: {},
      uid: 1000,
      gid: 1000,
      dockerCli: docker,
      workspaceLabel: "ws",
      spawnProcess: () => handle(),
    });
    executor.spawn({ argv: ["true"], cwd: "/tmp/wt", env: {} });
    await executor.cleanup();
    expect(docker.removed).toContain("eka-run-run_clean-1");
  });
});

describe("cleanupManagedContainers", () => {
  it("lists and removes only containers selected by the managed workspace label", async () => {
    const docker = fakeDocker({
      listManagedContainers: async (label) => {
        docker.calls.push(label);
        return ["c1", "c2"];
      },
    });
    const removed = await cleanupManagedContainers(docker, "workspace-hash");
    expect(docker.calls).toEqual(["workspace-hash"]);
    expect(docker.removed).toEqual(["c1", "c2"]);
    expect(removed).toEqual(["c1", "c2"]);
  });
});
