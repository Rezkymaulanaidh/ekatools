import {
  assertSandboxReady,
  BUILTIN_ADAPTER_IDS,
  createAgentTools,
  createBuiltinRegistry,
  createClaudeCodeAdapter,
  createCommandRunner,
  createLlmClient,
  createOpencodeAdapter,
  createPolicy,
  createProcessExecutor,
  getProjectById,
  getTaskById,
  type LlmClient,
  type LlmClientFactory,
  type PluginRegistry,
  type ProcessExecutor,
  readProjectConfig,
  resolveModelName,
  runAdapter,
  runAgentLoop,
  startTaskWorktree,
  updateTask,
} from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { AppDatabase, RunStarterInput } from "../routes/context";

export interface ProjectRunStarterOptions {
  db: AppDatabase;
  projectRoot: string;
  env: Record<string, string | undefined>;
  homeDir: string;
  llmFactory?: LlmClientFactory;
  fetchImpl?: typeof fetch;
  pluginRegistry?: PluginRegistry;
}

function makeExecutorLlm(
  opts: ProjectRunStarterOptions,
  modelName: string,
  projectRoot: string,
): LlmClient {
  if (opts.llmFactory) {
    return opts.llmFactory({
      model: modelName,
      projectRoot,
      env: opts.env,
      homeDir: opts.homeDir,
    });
  }
  return createLlmClient({
    model: modelName,
    projectRoot,
    env: opts.env,
    homeDir: opts.homeDir,
    ...(opts.fetchImpl !== undefined ? { fetch: opts.fetchImpl } : {}),
  });
}

/**
 * Real run executor for the local server: prepares the task worktree and runs
 * either the built-in agent loop or a supported external adapter.
 */
export function createProjectRunStarter(opts: ProjectRunStarterOptions) {
  const pluginRegistry = opts.pluginRegistry ?? createBuiltinRegistry();
  const builtinAdapters = new Set<string>(BUILTIN_ADAPTER_IDS);
  return async (
    input: RunStarterInput,
  ): Promise<{
    status: "succeeded" | "failed" | "cancelled";
    exitCode: number;
  }> => {
    const task = await getTaskById(opts.db, input.taskId);
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${input.taskId} not found`);
    }
    const project = await getProjectById(opts.db, task.projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Project ${task.projectId} not found`);
    }
    const config = readProjectConfig(project.rootPath);
    const sandboxed = config.sandbox.mode === "docker";
    if (sandboxed) {
      await assertSandboxReady(config.sandbox);
    }
    const started = await startTaskWorktree({ db: opts.db, project, task });
    const worktree = started.worktree.worktreePath;
    await updateTask(opts.db, task.id, { status: "running" });

    let executor: ProcessExecutor | undefined;
    try {
      if (sandboxed) {
        executor = await createProcessExecutor({
          mode: config.sandbox.mode,
          sandbox: config.sandbox,
          runId: input.runId,
          taskId: task.id,
          worktree,
          projectRoot: project.rootPath,
          env: opts.env,
          homeDir: opts.homeDir,
          uid: process.getuid?.() ?? 1000,
          gid: process.getgid?.() ?? 1000,
          workspaceLabel: project.rootPath,
        });
      }
      const agent = input.agent ?? project.agentDefault ?? "builtin";
      let result: { status: "succeeded" | "failed" | "cancelled"; exitCode: number };
      if (agent === "builtin") {
        const modelName = resolveModelName({
          config,
          role: "executor",
          ...(input.model !== undefined ? { override: input.model } : {}),
          projectRoot: project.rootPath,
          env: opts.env,
          homeDir: opts.homeDir,
        });
        const llm = makeExecutorLlm(opts, modelName, project.rootPath);
        const policy = createPolicy({
          policy: {
            allow: config.policy.allow,
            deny: config.policy.deny,
            requireConfirmation: config.policy.requireConfirmation,
          },
          mode: config.policy.mode,
        });
        const tools = createAgentTools({
          worktree,
          signal: input.signal,
          ...(executor !== undefined ? { commandRunner: createCommandRunner(executor) } : {}),
        });
        const loopResult = await runAgentLoop({
          db: opts.db,
          project,
          task,
          runId: input.runId,
          worktree,
          llm,
          policy,
          tools,
          budget: {
            tokens: input.budgetTokens ?? config.budget.tokensPerRun,
            steps: 30,
          },
          model: modelName,
          persistEvents: false,
          signal: input.signal,
          onEvent: input.emit,
        });
        result = {
          status: loopResult.status,
          exitCode: loopResult.status === "succeeded" ? 0 : 1,
        };
      } else if (agent === "opencode" || agent === "claude-code") {
        const adapter = sandboxed
          ? agent === "opencode"
            ? createOpencodeAdapter({ binary: "opencode", processExecutor: executor })
            : createClaudeCodeAdapter({ binary: "claude", processExecutor: executor })
          : await (async () => {
              const info = await pluginRegistry.requireAdapter(agent);
              return agent === "opencode"
                ? createOpencodeAdapter({ binary: info.binary })
                : createClaudeCodeAdapter({ binary: info.binary });
            })();
        const adapterResult = await runAdapter({
          db: opts.db,
          project,
          task,
          runId: input.runId,
          adapter,
          worktree,
          persistEvents: false,
          signal: input.signal,
          onEvent: input.emit,
          ...(executor !== undefined ? { processExecutor: executor } : {}),
        });
        result = {
          status: adapterResult.status,
          exitCode: adapterResult.exitCode,
        };
      } else {
        const adapter = pluginRegistry.getAdapter(agent);
        if (adapter === undefined || builtinAdapters.has(agent)) {
          throw new EkaError(
            "ADAPTER_NOT_IMPLEMENTED",
            `Agent adapter "${agent}" is not available in this build`,
            {
              details: { agent },
              remediation:
                "Use `builtin`, `opencode`, or `claude-code` (see `eka adapters`), or install a plugin adapter.",
            },
          );
        }
        await pluginRegistry.requireAdapter(agent);
        const adapterResult = await runAdapter({
          db: opts.db,
          project,
          task,
          runId: input.runId,
          adapter,
          worktree,
          persistEvents: false,
          signal: input.signal,
          onEvent: input.emit,
          ...(executor !== undefined ? { processExecutor: executor } : {}),
        });
        result = {
          status: adapterResult.status,
          exitCode: adapterResult.exitCode,
        };
      }
      return result;
    } catch (error) {
      const current = await getTaskById(opts.db, task.id).catch(() => undefined);
      if (current && current.status === "running") {
        await updateTask(opts.db, task.id, { status: "failed" }).catch(() => undefined);
      }
      throw error;
    } finally {
      await executor?.cleanup().catch(() => undefined);
    }
  };
}
