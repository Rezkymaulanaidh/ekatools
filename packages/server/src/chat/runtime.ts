import { join, resolve } from "node:path";
import {
  type ChatToolRuntimeContext,
  type ChatTurnAuditEvent,
  createLlmClient,
  getProjectById,
  type LlmChatClient,
  readEnvFile,
  readProjectConfig,
  recordAuditEvent,
  resolveModelName,
} from "@ekatools/core";
import {
  type ChatLiveScreenCapability,
  type ChatSessionDto,
  defaultProjectConfig,
  EkaError,
  type ProjectConfig,
  resolveVisionCapability,
  type VisionOverride,
} from "@ekatools/shared";
import type { RouteContext } from "../routes/context";

export interface ChatRuntime {
  llm: LlmChatClient;
  toolContext: ChatToolRuntimeContext;
  audit: (event: ChatTurnAuditEvent) => Promise<void> | void;
}

const SECRET_KEY_PATTERN = /(KEY|TOKEN|SECRET|PASSWORD)/i;
const SECRET_MIN_LENGTH = 8;

export function collectKnownSecrets(env: Record<string, string | undefined>): string[] {
  const secrets = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    if (!SECRET_KEY_PATTERN.test(key)) continue;
    if (typeof value !== "string" || value.length < SECRET_MIN_LENGTH) continue;
    secrets.add(value);
  }
  return [...secrets];
}

function workspaceConfig(projectRoot: string): ProjectConfig {
  try {
    return readProjectConfig(projectRoot);
  } catch {
    return defaultProjectConfig({ id: "workspace", name: "Workspace" });
  }
}

export async function resolveChatLiveScreenCapability(
  ctx: RouteContext,
  session: ChatSessionDto,
  frameAvailable: boolean,
): Promise<ChatLiveScreenCapability> {
  let override: VisionOverride = "auto";
  let model: string | null = null;
  try {
    let rootPath: string;
    let config: ProjectConfig;
    if (session.projectId !== null) {
      const project = await getProjectById(ctx.db, session.projectId);
      if (!project) throw new Error("Project not found");
      rootPath = resolve(project.rootPath);
      config = readProjectConfig(rootPath);
      override = config.liveScreen.visionOverride;
    } else {
      rootPath = ctx.projectRoot;
      config = workspaceConfig(ctx.projectRoot);
      override = "auto";
    }
    model = resolveModelName({
      config,
      role: "executor",
      projectRoot: rootPath,
      env: ctx.env,
      homeDir: ctx.homeDir,
    });
  } catch {
    return {
      model: null,
      supported: false,
      override,
      reason: "unresolved_model",
      frameAvailable,
    };
  }
  return {
    model,
    ...resolveVisionCapability({ model, override }),
    override,
    frameAvailable,
  };
}

export async function resolveChatRuntime(
  ctx: RouteContext,
  session: ChatSessionDto,
): Promise<ChatRuntime> {
  let rootPath: string;
  let config: ProjectConfig;
  if (session.projectId !== null) {
    const project = await getProjectById(ctx.db, session.projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Session ${session.id} not found`);
    }
    rootPath = resolve(project.rootPath);
    config = readProjectConfig(rootPath);
  } else {
    rootPath = ctx.projectRoot;
    config = workspaceConfig(ctx.projectRoot);
  }

  const model = resolveModelName({
    config,
    role: "executor",
    projectRoot: rootPath,
    env: ctx.env,
    homeDir: ctx.homeDir,
  });

  const llm = ctx.llmFactory
    ? ctx.llmFactory({
        model,
        projectRoot: rootPath,
        env: ctx.env,
        homeDir: ctx.homeDir,
      })
    : createLlmClient({
        model,
        projectRoot: rootPath,
        env: ctx.env,
        homeDir: ctx.homeDir,
        ...(ctx.fetchImpl !== undefined ? { fetch: ctx.fetchImpl } : {}),
      });

  if (typeof llm.streamChat !== "function") {
    throw new EkaError("INTERNAL_ERROR", "Configured LLM client does not support streaming");
  }

  const envFileValues = {
    ...readEnvFile(join(rootPath, ".ekatools", ".env.local")),
    ...readEnvFile(join(ctx.homeDir, ".config", "ekatools", ".env")),
  };
  const knownSecrets = [
    ...new Set([...collectKnownSecrets(ctx.env), ...collectKnownSecrets(envFileValues)]),
  ];
  const toolContext: ChatToolRuntimeContext = {
    projectRoot: session.projectId !== null ? rootPath : null,
    homeDir: ctx.homeDir,
    policy: config.policy,
    knownSecrets,
    db: ctx.db,
    projectId: session.projectId,
  };

  const audit = async (event: ChatTurnAuditEvent): Promise<void> => {
    if (session.projectId === null) return;
    await recordAuditEvent(ctx.db, {
      projectId: session.projectId,
      type: event.type,
      payload: {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        scope: event.scope,
        status: event.status,
      },
    });
  };

  return {
    llm: llm as LlmChatClient,
    toolContext,
    audit,
  };
}
