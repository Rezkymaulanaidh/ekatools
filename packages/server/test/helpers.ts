import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createBuiltinRegistry,
  type InitProjectResult,
  initProject,
  type LlmClientFactory,
  openProject,
  replaceTasksForProject,
  saveArtifactVersion,
} from "@ekatools/core";
import type {
  ArtifactDto,
  PrdArtifact,
  ProjectConfig,
  StackArtifact,
  TasksArtifact,
} from "@ekatools/shared";
import { type AppHandle, type AppOptions, createApp } from "../src/app";
import { prdContent, stackContent, tasksContent } from "./fixtures";

export const TEST_TOKEN = "test-token-0123456789abcdef";
export const TEST_CSRF = "test-csrf-0123456789abcdef";

const dirs: string[] = [];

export function tempDir(prefix = "ekatools-server-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

export function cleanupDirs(): void {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface TestAppOptions {
  projectRoot?: string;
  init?: boolean;
  name?: string;
  idea?: string;
  outputLanguage?: "en" | "id" | "auto";
  env?: Record<string, string | undefined>;
  homeDir?: string;
  llmFactory?: LlmClientFactory;
  fetchImpl?: typeof fetch;
  webDistPath?: string;
  runStarter?: AppOptions["runStarter"];
  schedulerStarter?: AppOptions["schedulerStarter"];
  schedulerIntervalMs?: number;
  maxConcurrentRuns?: number;
  dockerCli?: AppOptions["dockerCli"];
  adapterDetector?: AppOptions["adapterDetector"];
  previewManager?: AppOptions["previewManager"];
  deployEngine?: AppOptions["deployEngine"];
  notifyDesktop?: AppOptions["notifyDesktop"];
  chatRunner?: AppOptions["chatRunner"];
  pluginRegistry?: AppOptions["pluginRegistry"];
  network?: AppOptions["network"];
  now?: AppOptions["now"];
}

export interface TestApp {
  dir: string;
  homeDir: string;
  app: AppHandle["app"];
  handle: AppHandle;
  init: InitProjectResult | null;
  close(): void;
}

export async function createTestApp(opts: TestAppOptions = {}): Promise<TestApp> {
  const dir = opts.projectRoot ?? tempDir();
  const homeDir = opts.homeDir ?? tempDir();
  const init =
    opts.init === false
      ? null
      : await initProject({
          rootPath: dir,
          name: opts.name ?? "Invoice App",
          idea: opts.idea ?? "Create invoices for freelancers",
          outputLanguage: opts.outputLanguage ?? "en",
        });

  const handle = await createApp({
    projectRoot: dir,
    token: TEST_TOKEN,
    csrfToken: TEST_CSRF,
    env: opts.env ?? {},
    homeDir,
    ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.webDistPath ? { webDistPath: opts.webDistPath } : {}),
    ...(opts.runStarter ? { runStarter: opts.runStarter } : {}),
    ...(opts.schedulerStarter ? { schedulerStarter: opts.schedulerStarter } : {}),
    ...(opts.schedulerIntervalMs !== undefined
      ? { schedulerIntervalMs: opts.schedulerIntervalMs }
      : {}),
    ...(opts.maxConcurrentRuns !== undefined ? { maxConcurrentRuns: opts.maxConcurrentRuns } : {}),
    ...(opts.dockerCli ? { dockerCli: opts.dockerCli } : {}),
    ...(opts.adapterDetector ? { adapterDetector: opts.adapterDetector } : {}),
    ...(opts.previewManager ? { previewManager: opts.previewManager } : {}),
    ...(opts.deployEngine ? { deployEngine: opts.deployEngine } : {}),
    ...(opts.notifyDesktop ? { notifyDesktop: opts.notifyDesktop } : {}),
    ...(opts.chatRunner ? { chatRunner: opts.chatRunner } : {}),
    pluginRegistry: opts.pluginRegistry ?? createBuiltinRegistry(),
    ...(opts.network ? { network: opts.network } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });

  await handle.ready();

  return {
    dir,
    homeDir,
    app: handle.app,
    handle,
    init,
    close: () => handle.close(),
  };
}

export function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${TEST_TOKEN}`,
    Cookie: `eka_csrf=${TEST_CSRF}`,
    "X-EKA-CSRF": TEST_CSRF,
    ...extra,
  };
}

export function readHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${TEST_TOKEN}`, ...extra };
}

export async function jsonRequest(
  app: AppHandle["app"],
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    rawBody?: string;
    auth?: boolean;
    csrf?: boolean;
  } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.auth !== false) headers.Authorization = `Bearer ${TEST_TOKEN}`;
  if (options.csrf !== false && options.method && options.method !== "GET") {
    headers.Cookie = `eka_csrf=${TEST_CSRF}`;
    headers["X-EKA-CSRF"] = TEST_CSRF;
  }
  if (options.body !== undefined || options.rawBody !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  return app.request(path, {
    method: options.method ?? "GET",
    headers,
    ...(options.rawBody !== undefined
      ? { body: options.rawBody }
      : options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
  });
}

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    remediation?: string;
    requestId: string;
  };
}

export async function readError(response: Response): Promise<ErrorBody> {
  return (await response.json()) as ErrorBody;
}

export interface SeedPlanOptions {
  projectRoot?: string;
  prd?: PrdArtifact;
  stack?: StackArtifact;
  tasks?: TasksArtifact;
  name?: string;
}

export interface SeededPlan {
  dir: string;
  homeDir: string;
  projectId: string;
  prd: ArtifactDto;
  stack: ArtifactDto;
  tasks: ArtifactDto;
  config: ProjectConfig;
}

export async function seedPlan(opts: SeedPlanOptions = {}): Promise<SeededPlan> {
  const dir = opts.projectRoot ?? tempDir();
  const homeDir = tempDir();
  const init = await initProject({
    rootPath: dir,
    name: opts.name ?? "Invoice App",
    idea: "Create invoices for freelancers",
    outputLanguage: "en",
  });
  const prd = opts.prd ?? prdContent;
  const stack = opts.stack ?? stackContent;
  const tasks = opts.tasks ?? tasksContent;

  const opened = openProject(dir);
  try {
    const db = opened.dbHandle.db;
    const prdArtifact = await saveArtifactVersion(db, {
      projectId: init.project.id,
      kind: "prd",
      content: prd,
      source: "model",
      model: "openai/gpt-4.1",
      promptHash: "hash-prd",
    });
    const stackArtifact = await saveArtifactVersion(db, {
      projectId: init.project.id,
      kind: "stack",
      content: stack,
      source: "model",
      model: "openai/gpt-4.1",
      promptHash: "hash-stack",
    });
    const tasksArtifact = await saveArtifactVersion(db, {
      projectId: init.project.id,
      kind: "tasks",
      content: tasks,
      source: "model",
      model: "openai/gpt-4.1",
      promptHash: "hash-tasks",
    });
    await replaceTasksForProject(db, init.project.id, tasks.tasks);
    return {
      dir,
      homeDir,
      projectId: init.project.id,
      prd: prdArtifact,
      stack: stackArtifact,
      tasks: tasksArtifact,
      config: init.config,
    };
  } finally {
    opened.dbHandle.close();
  }
}
