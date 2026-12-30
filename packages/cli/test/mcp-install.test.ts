import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type CommandRunner, installMcpConfigs, resolveEkaCommand } from "../src/mcp/install";
import { cleanupDirs, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function makeEka(): string {
  const dir = tempDir("eka-fake-bin-");
  const exe = join(dir, "eka");
  writeFileSync(exe, "#!/bin/sh\n");
  chmodSync(exe, 0o755);
  return exe;
}

function baseOptions(homeDir: string, workspaceRoot: string, ekaPath: string) {
  return {
    harness: "opencode" as const,
    scope: "global" as const,
    name: "ekatools",
    workspaceRoot,
    readOnly: false,
    dryRun: false,
    ekaPath,
    homeDir,
    env: {},
    whichCommand: () => null,
  };
}

describe("resolveEkaCommand", () => {
  it("validates an explicit --eka executable", () => {
    const exe = makeEka();
    expect(resolveEkaCommand({ ekaPath: exe })).toEqual([resolve(exe)]);
    expect(() => resolveEkaCommand({ ekaPath: join(tempDir(), "missing-eka") })).toThrow(/eka/i);
  });

  it("uses the running runtime for Bun source and the executable for compiled builds", () => {
    const entry = resolve("packages/cli/src/index.ts");
    expect(resolveEkaCommand({ execPath: "/fake/bun", entryScript: entry })).toEqual([
      "/fake/bun",
      entry,
    ]);
    expect(resolveEkaCommand({ execPath: "/fake/eka", entryScript: null })).toEqual(["/fake/eka"]);
    expect(resolveEkaCommand()[0]).toBe(process.execPath);
  });
});

describe("installMcpConfigs OpenCode", () => {
  it("creates a V2 opencode.json fallback with absolute workspace and flags, is idempotent, and backs up updates", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const opts = baseOptions(home, workspace, exe);
    const first = installMcpConfigs({
      ...opts,
      harness: "opencode",
      project: "prj_1",
      readOnly: true,
    });
    const path = join(home, ".config", "opencode", "opencode.json");
    expect(first.installs).toEqual([
      {
        harness: "opencode",
        scope: "global",
        path,
        status: "create",
        command: [
          resolve(exe),
          "mcp",
          "--workspace",
          resolve(workspace),
          "--project",
          "prj_1",
          "--read-only",
        ],
      },
    ]);
    const expectedCommand = [
      resolve(exe),
      "mcp",
      "--workspace",
      resolve(workspace),
      "--project",
      "prj_1",
      "--read-only",
    ];
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      mcp: {
        servers: {
          ekatools: { type: "local", command: expectedCommand },
        },
      },
    });
    expect(first.snippets[0]).toContain('"type": "local"');

    const second = installMcpConfigs({ ...opts, harness: "opencode" });
    expect(second.installs[0]?.status).toBe("update");
    expect(existsSync(`${path}.bak.test`)).toBe(false);
    const third = installMcpConfigs({ ...opts, harness: "opencode" });
    expect(third.installs[0]?.status).toBe("unchanged");
    expect(third.installs[0]?.backupPath).toBeUndefined();

    const existing = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    existing.theme = "dark";
    (existing.mcp as { servers: Record<string, unknown> }).servers.other = {
      type: "local",
      command: ["other"],
    };
    (
      existing.mcp as { servers: Record<string, { type?: string; command?: string[] }> }
    ).servers.ekatools = {
      type: "local",
      command: ["stale"],
    };
    writeFileSync(path, `${JSON.stringify(existing, null, 2)}\n`);
    const updated = installMcpConfigs({ ...opts, harness: "opencode" });
    expect(updated.installs[0]?.status).toBe("update");
    const backupPath = updated.installs[0]?.backupPath ?? "";
    expect(backupPath.startsWith(`${path}.bak.`)).toBe(true);
    expect(existsSync(backupPath)).toBe(true);
    expect(JSON.parse(readFileSync(backupPath, "utf8"))).toMatchObject({ theme: "dark" });
    const after = JSON.parse(readFileSync(path, "utf8"));
    expect(after.theme).toBe("dark");
    expect(after.mcp.servers.other).toEqual({ type: "local", command: ["other"] });
    expect(after.mcp.servers.ekatools.command).toEqual([
      resolve(exe),
      "mcp",
      "--workspace",
      resolve(workspace),
    ]);
    expect(
      readdirSync(join(home, ".config", "opencode")).some((entry) => entry.includes(".tmp")),
    ).toBe(false);
  });

  it("merges opencode.json while leaving an existing opencode.jsonc untouched", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const dir = join(home, ".config", "opencode");
    mkdirSync(dir, { recursive: true });
    const jsoncPath = join(dir, "opencode.jsonc");
    writeFileSync(jsoncPath, '{\n  // legacy comment\n  "mcp": { "old": {} }\n}\n');
    const jsonPath = join(dir, "opencode.json");
    writeFileSync(
      jsonPath,
      `${JSON.stringify({ theme: "light", mcp: { other: { x: 1 } } }, null, 2)}\n`,
    );
    const result = installMcpConfigs(baseOptions(home, workspace, exe));
    expect(result.installs[0]?.status).toBe("update");
    expect(readFileSync(jsoncPath, "utf8")).toContain("// legacy comment");
    const parsed = JSON.parse(readFileSync(jsonPath, "utf8"));
    expect(parsed.theme).toBe("light");
    expect(parsed.mcp.other).toEqual({ x: 1 });
    expect(parsed.mcp.servers.ekatools).toEqual({
      type: "local",
      command: [resolve(exe), "mcp", "--workspace", resolve(workspace)],
    });
  });

  it("errors clearly when a JSONC config is the only OpenCode config and the CLI is unavailable", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const dir = join(home, ".config", "opencode");
    mkdirSync(dir, { recursive: true });
    const jsoncPath = join(dir, "opencode.jsonc");
    const original = '{\n  // comment\n  "theme": "dark"\n}\n';
    writeFileSync(jsoncPath, original);
    expect(() => installMcpConfigs(baseOptions(home, workspace, exe))).toThrow(
      /JSONC|opencode\.jsonc/i,
    );
    expect(readFileSync(jsoncPath, "utf8")).toBe(original);
    expect(existsSync(join(dir, "opencode.json"))).toBe(false);
  });

  it("prefers the OpenCode CLI when available and preserves JSONC", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const dir = join(home, ".config", "opencode");
    mkdirSync(dir, { recursive: true });
    const jsoncPath = join(dir, "opencode.jsonc");
    const original = '{\n  // comment\n  "theme": "dark"\n}\n';
    writeFileSync(jsoncPath, original);
    const calls: Array<{ command: string; args: string[]; cwd?: string }> = [];
    const commandRunner: CommandRunner = (command, args, options) => {
      calls.push({ command, args, ...(options?.cwd ? { cwd: options.cwd } : {}) });
      return { status: 0, stdout: "", stderr: "" };
    };
    const result = installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      whichCommand: (name) => (name === "opencode" ? "/fake/opencode" : null),
      commandRunner,
      project: "prj_1",
      readOnly: true,
    });
    expect(result.installs[0]?.status).toBe("update");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      command: "/fake/opencode",
      args: [
        "mcp",
        "add",
        "ekatools",
        "--global",
        "--",
        resolve(exe),
        "mcp",
        "--workspace",
        resolve(workspace),
        "--project",
        "prj_1",
        "--read-only",
      ],
      cwd: resolve(workspace),
    });
    expect(readFileSync(jsoncPath, "utf8")).toBe(original);

    calls.length = 0;
    const projectResult = installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      scope: "project",
      whichCommand: (name) => (name === "opencode" ? "/fake/opencode" : null),
      commandRunner,
    });
    expect(projectResult.installs[0]?.path).toBe(join(resolve(workspace), "opencode.json"));
    expect(calls[0]?.args).toEqual([
      "mcp",
      "add",
      "ekatools",
      "--",
      resolve(exe),
      "mcp",
      "--workspace",
      resolve(workspace),
    ]);
  });

  it("does not touch disk during --dry-run", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    let runnerCalls = 0;
    const result = installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      dryRun: true,
      whichCommand: (name) => (name === "opencode" ? "/fake/opencode" : null),
      commandRunner: () => {
        runnerCalls += 1;
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(result.installs[0]?.status).toBe("create");
    expect(runnerCalls).toBe(0);
    expect(existsSync(join(home, ".config", "opencode", "opencode.json"))).toBe(false);
    expect(result.snippets[0]).toContain("mcp add ekatools");
  });
});

describe("installMcpConfigs other harnesses", () => {
  it("merges Claude global .claude.json and project .mcp.json preserving unrelated keys", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const claudePath = join(home, ".claude.json");
    writeFileSync(
      claudePath,
      `${JSON.stringify(
        {
          theme: "dark",
          keep: { nested: true },
          mcpServers: { other: { type: "stdio", command: "other", args: ["x"] } },
        },
        null,
        2,
      )}\n`,
    );
    const globalResult = installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      harness: "claude",
      scope: "global",
    });
    expect(globalResult.installs[0]?.status).toBe("update");
    expect(globalResult.installs[0]?.backupPath).toMatch(/\.claude\.json\.bak\./);
    const parsed = JSON.parse(readFileSync(claudePath, "utf8"));
    expect(parsed.theme).toBe("dark");
    expect(parsed.keep).toEqual({ nested: true });
    expect(parsed.mcpServers.other).toEqual({ type: "stdio", command: "other", args: ["x"] });
    expect(parsed.mcpServers.ekatools).toEqual({
      type: "stdio",
      command: resolve(exe),
      args: ["mcp", "--workspace", resolve(workspace)],
    });

    const projectResult = installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      harness: "claude",
      scope: "project",
    });
    expect(projectResult.installs[0]?.path).toBe(join(resolve(workspace), ".mcp.json"));
    expect(projectResult.installs[0]?.status).toBe("create");
    expect(JSON.parse(readFileSync(join(resolve(workspace), ".mcp.json"), "utf8"))).toEqual({
      mcpServers: {
        ekatools: {
          type: "stdio",
          command: resolve(exe),
          args: ["mcp", "--workspace", resolve(workspace)],
        },
      },
    });
  });

  it("writes and updates Codex TOML tables while preserving comments and other tables", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const codexDir = join(home, ".codex");
    mkdirSync(codexDir, { recursive: true });
    const codexPath = join(codexDir, "config.toml");
    writeFileSync(
      codexPath,
      [
        "# top comment",
        'model = "gpt-5"',
        "",
        "[mcp_servers.other]",
        'command = "other"',
        "args = []",
        "",
        "# keep this",
        "[profiles.fast]",
        'model = "fast"',
        "",
      ].join("\n"),
    );

    const created = installMcpConfigs(baseOptions(home, workspace, exe));
    expect(created.installs[0]?.harness).toBe("opencode");
    const codexFirst = installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      harness: "codex",
    });
    expect(codexFirst.installs[0]?.status).toBe("update");
    const text = readFileSync(codexPath, "utf8");
    expect(text).toContain("# top comment");
    expect(text).toContain('model = "gpt-5"');
    expect(text).toContain("[mcp_servers.other]");
    expect(text).toContain("# keep this");
    expect(text).toContain("[profiles.fast]");
    expect(text).toContain("[mcp_servers.ekatools]");
    expect(text).toContain(`command = ${JSON.stringify(resolve(exe))}`);
    expect(text).toContain(`args = ["mcp", "--workspace", ${JSON.stringify(resolve(workspace))}]`);

    const second = installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      harness: "codex",
    });
    expect(second.installs[0]?.status).toBe("unchanged");

    const stale = readFileSync(codexPath, "utf8").replace(
      `command = ${JSON.stringify(resolve(exe))}`,
      'command = "stale"',
    );
    writeFileSync(codexPath, stale);
    const updated = installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      harness: "codex",
    });
    expect(updated.installs[0]?.status).toBe("update");
    expect(updated.installs[0]?.backupPath).toMatch(/config\.toml\.bak\./);
    const finalText = readFileSync(codexPath, "utf8");
    expect(finalText.match(/\[mcp_servers\.ekatools\]/g)).toHaveLength(1);
    expect(finalText).toContain(`command = ${JSON.stringify(resolve(exe))}`);
    expect(finalText).not.toContain('command = "stale"');
    expect(finalText).toContain("[mcp_servers.other]");
    expect(finalText).toContain("# keep this");
  });

  it("merges Cursor global and project configs", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const cursorDir = join(home, ".cursor");
    mkdirSync(cursorDir, { recursive: true });
    const cursorPath = join(cursorDir, "mcp.json");
    writeFileSync(
      cursorPath,
      `${JSON.stringify({ mcpServers: { other: { command: "x" } }, extra: true })}\n`,
    );
    installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      harness: "cursor",
      scope: "global",
    });
    const parsed = JSON.parse(readFileSync(cursorPath, "utf8"));
    expect(parsed.extra).toBe(true);
    expect(parsed.mcpServers.other).toEqual({ command: "x" });
    expect(parsed.mcpServers.ekatools).toEqual({
      command: resolve(exe),
      args: ["mcp", "--workspace", resolve(workspace)],
    });

    const project = installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      harness: "cursor",
      scope: "project",
    });
    expect(project.installs[0]?.path).toBe(join(resolve(workspace), ".cursor", "mcp.json"));
    const projectPath = project.installs[0]?.path ?? "";
    expect(JSON.parse(readFileSync(projectPath, "utf8"))).toEqual({
      mcpServers: {
        ekatools: {
          command: resolve(exe),
          args: ["mcp", "--workspace", resolve(workspace)],
        },
      },
    });
  });

  it("installs all harnesses for project scope", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const result = installMcpConfigs({
      ...baseOptions(home, workspace, exe),
      harness: "all",
      scope: "project",
    });
    expect(result.installs.map((install) => install.harness)).toEqual([
      "opencode",
      "claude",
      "codex",
      "cursor",
    ]);
    expect(result.installs.every((install) => install.status === "create")).toBe(true);
    expect(result.installs.map((install) => install.path)).toEqual([
      join(resolve(workspace), "opencode.json"),
      join(resolve(workspace), ".mcp.json"),
      join(resolve(workspace), ".codex", "config.toml"),
      join(resolve(workspace), ".cursor", "mcp.json"),
    ]);
    for (const install of result.installs) {
      expect(existsSync(install.path)).toBe(true);
      expect(install.command).toEqual([resolve(exe), "mcp", "--workspace", resolve(workspace)]);
    }
    expect(result.snippets).toHaveLength(4);
  });

  it("rejects invalid existing JSON without overwriting it", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const claudePath = join(home, ".claude.json");
    writeFileSync(claudePath, "{broken");
    expect(() =>
      installMcpConfigs({ ...baseOptions(home, workspace, exe), harness: "claude" }),
    ).toThrow(/invalid JSON/i);
    expect(readFileSync(claudePath, "utf8")).toBe("{broken");

    const opencodeDir = join(home, ".config", "opencode");
    mkdirSync(opencodeDir, { recursive: true });
    const opencodePath = join(opencodeDir, "opencode.json");
    writeFileSync(opencodePath, "{broken");
    expect(() => installMcpConfigs(baseOptions(home, workspace, exe))).toThrow(/invalid JSON/i);
    expect(readFileSync(opencodePath, "utf8")).toBe("{broken");
  });

  it("rejects invalid harness, scope, and server names", () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    expect(() =>
      installMcpConfigs({
        ...baseOptions(home, workspace, exe),
        harness: "bogus" as never,
      }),
    ).toThrow(/harness/i);
    expect(() =>
      installMcpConfigs({
        ...baseOptions(home, workspace, exe),
        scope: "bogus" as never,
      }),
    ).toThrow(/scope/i);
    expect(() =>
      installMcpConfigs({ ...baseOptions(home, workspace, exe), name: "bad name" }),
    ).toThrow(/name/i);
  });
});

describe("eka mcp install command", () => {
  it("registers the install subcommand, prints JSON, and supports dry-run", async () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const result = await runEka(
      [
        "--json",
        "mcp",
        "install",
        "--harness",
        "opencode",
        "--scope",
        "global",
        "--dry-run",
        "--eka",
        exe,
        "--workspace",
        workspace,
      ],
      { cwd: workspace, homeDir: home, env: {} },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout);
    expect(Object.keys(output)).toEqual(["installs"]);
    expect(output.installs).toHaveLength(1);
    expect(output.installs[0]).toMatchObject({
      harness: "opencode",
      scope: "global",
      path: join(home, ".config", "opencode", "opencode.json"),
      status: "create",
      command: [resolve(exe), "mcp", "--workspace", resolve(workspace)],
    });
    expect(Object.keys(output.installs[0]).sort()).toEqual(
      ["command", "harness", "path", "scope", "status"].sort(),
    );
    expect(existsSync(join(home, ".config", "opencode", "opencode.json"))).toBe(false);
  });

  it("installs with the CLI and reports human dry-run output", async () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const exe = makeEka();
    const dry = await runEka(
      [
        "mcp",
        "install",
        "--harness",
        "claude",
        "--scope",
        "project",
        "--dry-run",
        "--eka",
        exe,
        "--workspace",
        workspace,
      ],
      { cwd: workspace, homeDir: home, env: {} },
    );
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain(join(resolve(workspace), ".mcp.json"));
    expect(dry.stdout).toContain("create");
    expect(dry.stdout).toMatch(/mcp --workspace/);
    expect(dry.stdout).toContain('"mcpServers"');

    const real = await runEka(
      [
        "mcp",
        "install",
        "--harness",
        "claude",
        "--scope",
        "project",
        "--eka",
        exe,
        "--workspace",
        workspace,
      ],
      { cwd: workspace, homeDir: home, env: {} },
    );
    expect(real.code).toBe(0);
    expect(real.stderr).toBe("");
    expect(existsSync(join(resolve(workspace), ".mcp.json"))).toBe(true);
  });

  it("respects workspace, project, and read-only flags when cwd differs from the workspace", async () => {
    const home = tempDir("eka-home-");
    const cwd = tempDir("eka-cwd-");
    const workspace = tempDir("eka-workspace-");
    const project = tempDir("eka-project-");
    const exe = makeEka();
    const result = await runEka(
      [
        "--json",
        "mcp",
        "install",
        "--harness",
        "claude",
        "--scope",
        "global",
        "--dry-run",
        "--eka",
        exe,
        "--workspace",
        workspace,
        "--project",
        project,
        "--read-only",
      ],
      { cwd, homeDir: home, env: {} },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout);
    expect(output.installs[0].command).toEqual([
      resolve(exe),
      "mcp",
      "--workspace",
      resolve(workspace),
      "--project",
      resolve(project),
      "--read-only",
    ]);
  });

  it("returns validation errors for invalid --eka and harness", async () => {
    const home = tempDir("eka-home-");
    const workspace = tempDir("eka-workspace-");
    const missing = await runEka(
      ["mcp", "install", "--eka", join(home, "does-not-exist"), "--workspace", workspace],
      { cwd: workspace, homeDir: home, env: {} },
    );
    expect(missing.code).not.toBe(0);
    expect(missing.stderr).toMatch(/eka/i);

    const badHarness = await runEka(["mcp", "install", "--harness", "bogus"], {
      cwd: workspace,
      homeDir: home,
      env: {},
    });
    expect(badHarness.code).not.toBe(0);
    expect(badHarness.stderr).toMatch(/harness/i);
  });
});
