import { Readable } from "node:stream";
import {
  createFakeLlmClient,
  createRun,
  getRunById,
  listRuns,
  openProject,
  updateRunStatus,
  updateTask,
} from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import { createMcpDispatcher, runMcpStdio } from "../src/mcp/server";
import { seedProject, stackContent, TEST_KEY, tasksContent } from "./fixtures";
import { cleanupDirs, runEka } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

interface RpcResponse {
  jsonrpc: string;
  id: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

function line(value: unknown): string {
  return typeof value === "string" ? `${value}\n` : `${JSON.stringify(value)}\n`;
}

async function runMcp(
  lines: unknown[],
  opts: {
    workspaceRoot: string;
    env?: Record<string, string | undefined>;
    homeDir?: string;
    project?: string;
    readOnly?: boolean;
    llmFactory?: Parameters<typeof runMcpStdio>[0]["llmFactory"];
    runStarter?: Parameters<typeof runMcpStdio>[0]["runStarter"];
  },
): Promise<{ responses: RpcResponse[]; stderr: string }> {
  let stdout = "";
  let stderr = "";
  await runMcpStdio({
    workspaceRoot: opts.workspaceRoot,
    ...(opts.project ? { project: opts.project } : {}),
    ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
    env: opts.env ?? {},
    homeDir: opts.homeDir ?? opts.workspaceRoot,
    ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
    ...(opts.runStarter ? { runStarter: opts.runStarter } : {}),
    stdin: Readable.from(lines.map(line)),
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  });
  return {
    responses: stdout
      .split("\n")
      .filter((entry) => entry.trim().length > 0)
      .map((entry) => JSON.parse(entry) as RpcResponse),
    stderr,
  };
}

function toolResult(response: RpcResponse | undefined): { text: string; isError: boolean } {
  const result = response?.result;
  if (!result) throw new Error("missing result");
  const content = result.content as Array<{ type: string; text: string }>;
  return { text: content[0]?.text ?? "", isError: result.isError === true };
}

function request(id: number, method: string, params?: Record<string, unknown>) {
  return { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) };
}

function callTool(id: number, name: string, args: Record<string, unknown> = {}) {
  return request(id, "tools/call", { name, arguments: args });
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for condition");
}

describe("eka mcp", () => {
  it("completes the handshake and serves inspection tools over stdio", async () => {
    const { dir, homeDir } = await seedProject();
    const { responses, stderr } = await runMcp(
      [
        request(1, "initialize", {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        }),
        { jsonrpc: "2.0", method: "notifications/initialized" },
        request(2, "ping"),
        request(3, "tools/list"),
        callTool(4, "read_artifact", { kind: "prd" }),
        callTool(5, "get_plan_digest"),
        callTool(6, "list_tasks"),
      ],
      { workspaceRoot: dir, homeDir, project: dir, readOnly: true },
    );

    expect(stderr).toBe("");
    expect(responses.map((response) => response.id)).toEqual([1, 2, 3, 4, 5, 6]);
    const initialize = responses[0]?.result;
    expect(initialize?.protocolVersion).toBe("2025-11-25");
    expect(initialize?.serverInfo).toMatchObject({ name: "ekatools" });
    expect(responses[1]?.result).toEqual({});
    const tools = (responses[2]?.result?.tools ?? []) as Array<{ name: string }>;
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_projects",
        "get_project",
        "read_artifact",
        "get_plan_digest",
        "list_tasks",
      ]),
    );
    expect(names).not.toContain("generate_plan");
    expect(names).not.toContain("run_task");
    const prdResult = toolResult(responses[3]);
    expect(prdResult.isError).toBe(false);
    expect(JSON.parse(prdResult.text).artifact.kind).toBe("prd");
    const digest = JSON.parse(toolResult(responses[4]).text);
    expect(digest.digest.requirementIds).toEqual(["R-01", "R-02"]);
    expect(JSON.parse(toolResult(responses[5]).text).tasks).toHaveLength(2);
  });

  it("returns protocol errors for malformed input and tool errors for unknown tools", async () => {
    const { dir, homeDir } = await seedProject();
    const { responses } = await runMcp(
      [
        "{not-json",
        request(2, "does/not/exist"),
        callTool(3, "unknown_tool"),
        callTool(4, "generate_plan", {}),
      ],
      { workspaceRoot: dir, homeDir, project: dir, readOnly: true },
    );
    expect(responses[0]?.error?.code).toBe(-32700);
    expect(responses[1]?.error?.code).toBe(-32601);
    const unknown = toolResult(responses[2]);
    expect(unknown.isError).toBe(true);
    const blocked = toolResult(responses[3]);
    expect(blocked.isError).toBe(true);
    expect(JSON.parse(blocked.text).error.code).toBe("READ_ONLY_MODE");
  });

  it("lists projects before a project is selected", async () => {
    const dir = await import("./helpers").then((helpers) => helpers.tempDir());
    const { responses } = await runMcp([callTool(1, "list_projects")], {
      workspaceRoot: dir,
      homeDir: dir,
      readOnly: true,
    });
    const result = toolResult(responses[0]);
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text).projects).toEqual([]);
  });

  it("runs the CLI mcp command through runEka with piped stdin", async () => {
    const { dir, homeDir, projectId } = await seedProject();
    const result = await runEka(
      ["mcp", "--workspace", dir, "--project", projectId, "--read-only"],
      {
        cwd: dir,
        homeDir,
        env: {},
        stdin: Readable.from([
          line(request(1, "initialize", { protocolVersion: "2025-11-25" })),
          line(callTool(2, "get_project")),
        ]),
      },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const responses = result.stdout
      .trim()
      .split("\n")
      .map((entry) => JSON.parse(entry) as RpcResponse);
    expect(responses[0]?.result?.protocolVersion).toBe("2025-11-25");
    expect(JSON.parse(toolResult(responses[1]).text).project.id).toBe(projectId);
  });

  it("generates plans from a custom prompt through the action tool", async () => {
    const { dir, homeDir, projectId } = await seedProject();
    const markdown = [
      "# Invoice PRD",
      "",
      "## Requirements",
      "",
      "### R-01: Create invoices",
      "- [ ] Can create",
      "",
      "### R-02: Track status",
      "- [ ] Can track",
    ].join("\n");
    const fake = createFakeLlmClient([
      JSON.stringify({ markdown }),
      JSON.stringify(stackContent),
      JSON.stringify(tasksContent),
    ]);
    const { responses } = await runMcp(
      [
        callTool(1, "generate_plan", {
          mode: "custom",
          prompt: "Focus on freelancer invoicing",
          model: "openai/gpt-4.1",
          regenerate: true,
        }),
        callTool(2, "read_artifact", { kind: "prd" }),
      ],
      {
        workspaceRoot: dir,
        project: projectId,
        homeDir,
        env: { OPENAI_API_KEY: TEST_KEY },
        llmFactory: () => fake,
      },
    );
    const generated = toolResult(responses[0]);
    expect(generated.isError).toBe(false);
    expect(JSON.parse(generated.text).prd.content).toBe(markdown);
    const fetched = toolResult(responses[1]);
    expect(fetched.isError).toBe(false);
    expect(JSON.parse(fetched.text).artifact.markdown).toBe(markdown);
  });

  it("runs, cancels, and reruns tasks through action tools", async () => {
    const { dir, homeDir, projectId } = await seedProject();
    let startedResolve: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    let aborted = false;
    const dispatcher = createMcpDispatcher({
      workspaceRoot: dir,
      project: projectId,
      homeDir,
      env: {},
      stdout: () => undefined,
      runStarter: async ({ signal, emit, runId }) => {
        emit({
          type: "run.started",
          runId,
          seq: 1,
          at: new Date().toISOString(),
          agent: "builtin",
          model: "openai/gpt-4.1",
        });
        startedResolve?.();
        return await new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            resolve({ status: "cancelled", exitCode: 1 });
          });
        });
      },
    });
    const runResponse = await dispatcher.handleMessage(
      callTool(1, "run_task", { taskId: "T-01", model: "openai/gpt-4.1" }),
    );
    const runResult = JSON.parse(toolResult(runResponse as unknown as RpcResponse).text);
    expect(runResult.status).toBe("running");
    await started;
    const missing = await dispatcher.handleMessage(callTool(2, "get_run", { runId: "missing" }));
    expect(toolResult(missing as unknown as RpcResponse).isError).toBe(true);
    const cancelResponse = await dispatcher.handleMessage(
      callTool(3, "cancel_run", { runId: runResult.runId }),
    );
    expect(JSON.parse(toolResult(cancelResponse as unknown as RpcResponse).text)).toMatchObject({
      runId: runResult.runId,
      status: "cancelled",
    });
    await waitFor(async () => aborted);
    const opened = openProject(dir);
    try {
      await waitFor(async () => {
        const stored = await getRunById(opened.dbHandle.db, runResult.runId);
        return stored?.status === "cancelled";
      });
    } finally {
      opened.dbHandle.close();
    }

    // Prepare a failed task/run so rerun_task is allowed, then rerun with a quick success.
    const failed = openProject(dir);
    try {
      const db = failed.dbHandle.db;
      await updateTask(db, "T-02", { status: "failed" });
      const prior = await createRun(db, {
        taskId: "T-02",
        agent: "builtin",
        model: "openai/gpt-4.1",
        queueSource: "manual",
      });
      await updateRunStatus(db, prior.id, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: "boom",
      });
    } finally {
      failed.dbHandle.close();
    }

    const { responses: rerunResponses } = await runMcp(
      [callTool(1, "rerun_task", { taskId: "T-02" })],
      {
        workspaceRoot: dir,
        project: projectId,
        homeDir,
        env: {},
        runStarter: async () => ({ status: "succeeded", exitCode: 0 }),
      },
    );
    const rerun = JSON.parse(toolResult(rerunResponses[0]).text);
    expect(rerun.taskId).toBe("T-02");
    expect(rerun.attempt).toBe(2);
    const check = openProject(dir);
    try {
      await waitFor(async () => {
        const run = await getRunById(check.dbHandle.db, rerun.runId);
        return run?.status === "succeeded";
      });
      const runs = await listRuns(check.dbHandle.db, { taskId: "T-02" });
      expect(runs.some((run) => run.parentRunId === rerun.parentRunId)).toBe(true);
    } finally {
      check.dbHandle.close();
    }
  });
});
