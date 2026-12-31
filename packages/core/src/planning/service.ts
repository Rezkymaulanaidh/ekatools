import { resolve } from "node:path";
import {
  type ArtifactDto,
  EkaError,
  extractPrdRequirementIds,
  type PlanResult,
  type PrdContent,
  prdContentSchema,
  type StackArtifact,
  stackSchema,
  type TaskArtifact,
  type TaskDto,
  type TasksArtifact,
  validateArtifactContent,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import type { DbHandle } from "../db/client";
import { getArtifactByKind, saveArtifactVersion } from "../db/repositories/artifacts";
import { getProjectByRootPath, type ProjectRow } from "../db/repositories/projects";
import { getSetting } from "../db/repositories/settings";
import { listTasks, markTasksStale, replaceTasksForProject } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import { loadDesignGuideForPrompt } from "../design/design-md";
import { createLlmClient } from "../llm/providers";
import { resolveModelName } from "../llm/router";
import type { LlmClient, LlmClientFactory } from "../llm/types";
import { createUsageAccumulator } from "../llm/usage";
import { openProject, readProjectConfig } from "../projects/config";
import { detectProject } from "../projects/detect";
import { topologicalOrder, validateTaskGraph } from "./graph";
import { generatePrd, type PlanDeps, type PromptRunSummary } from "./prd";
import { generateStack } from "./stack";
import { computeStaleTaskIds, diffRequirementIds } from "./stale";
import { generateTasks } from "./tasks";

export interface PlanProjectOptions {
  projectRoot: string;
  db?: Kysely<Database>;
  model?: string;
  regenerate?: boolean;
  idea?: string;
  mode?: "auto" | "custom";
  prompt?: string;
  longForm?: boolean;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  llmFactory?: LlmClientFactory;
  onProgress?: (stage: string) => void;
  signal?: AbortSignal;
  now?: () => number;
}

export interface UpdateArtifactResult {
  artifact: ArtifactDto;
  tasks?: TaskDto[];
  staleTaskIds: string[];
}

export interface RegenerateArtifactOptions {
  db?: Kysely<Database>;
  model?: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  llmFactory?: LlmClientFactory;
  signal?: AbortSignal;
}

interface PlanningProject {
  db: Kysely<Database>;
  dbHandle: DbHandle | null;
  project: ProjectRow;
  config: ReturnType<typeof readProjectConfig>;
  rootPath: string;
}

export async function openPlanningProject(
  projectRoot: string,
  opts: {
    db?: Kysely<Database>;
    env?: Record<string, string | undefined>;
    homeDir?: string;
  },
): Promise<PlanningProject> {
  const rootPath = resolve(projectRoot);
  if (opts.db !== undefined) {
    const project = await getProjectByRootPath(opts.db, rootPath);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Project not initialized at ${rootPath}`, {
        remediation: "Run `eka init` first.",
      });
    }
    return {
      db: opts.db,
      dbHandle: null,
      project,
      config: readProjectConfig(rootPath),
      rootPath,
    };
  }
  const opened = openProject(rootPath, {
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.homeDir !== undefined ? { homeDir: opts.homeDir } : {}),
  });
  return {
    db: opened.dbHandle.db,
    dbHandle: opened.dbHandle,
    project: opened.project,
    config: opened.config,
    rootPath: opened.rootPath,
  };
}

async function readProjectIdea(
  db: Kysely<Database>,
  projectId: string,
  raw: string | undefined,
): Promise<string> {
  const scoped = await getSetting(db, `project:${projectId}:idea`);
  const fallback = scoped ?? (await getSetting(db, "idea"));
  return resolveIdea(raw, fallback);
}

function missingArtifactError(kind: "prd" | "stack" | "tasks"): EkaError {
  return new EkaError("NOT_FOUND", `Missing ${kind} artifact`, {
    remediation: "Run `eka plan` to generate the planning artifacts first.",
  });
}

export function parsePrdArtifact(artifact: ArtifactDto): PrdContent {
  const result = prdContentSchema.safeParse(artifact.content);
  if (!result.success) {
    throw new EkaError("VALIDATION_ERROR", "Stored PRD artifact is invalid", {
      details: {
        issues: result.error.issues.map(
          (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
        ),
      },
      remediation: "Regenerate the PRD with `eka plan --regenerate`.",
    });
  }
  return result.data;
}

export function parsePrdOrNull(artifact: ArtifactDto | undefined): PrdContent | null {
  if (!artifact) return null;
  const result = prdContentSchema.safeParse(artifact.content);
  return result.success ? result.data : null;
}

export function parseStackArtifact(artifact: ArtifactDto): StackArtifact {
  const result = stackSchema.safeParse(artifact.content);
  if (!result.success) {
    throw new EkaError("VALIDATION_ERROR", "Stored stack artifact is invalid", {
      details: {
        issues: result.error.issues.map(
          (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
        ),
      },
      remediation: "Regenerate the stack with `eka plan --regenerate`.",
    });
  }
  return result.data;
}

export function assertValidTaskGraph(tasks: TaskArtifact[], requirementIds: string[]): void {
  const issues = validateTaskGraph(tasks, requirementIds);
  if (issues.length > 0) {
    throw new EkaError("VALIDATION_ERROR", "Task graph validation failed", {
      details: { issues: issues.map((issue) => issue.message) },
      remediation: "Fix task IDs, dependencies, or requirement coverage and retry.",
    });
  }
}

function mergeRunUsage(
  accumulator: ReturnType<typeof createUsageAccumulator>,
  result: PromptRunSummary,
): void {
  accumulator.merge({
    promptTokens: result.promptTokens,
    outputTokens: result.outputTokens,
    costUsd: result.costUsd,
    calls: result.calls,
  });
}

function resolveIdea(raw: string | undefined, ideaSetting: string | undefined): string {
  const idea = (raw ?? ideaSetting ?? "").trim();
  if (idea.length === 0) {
    throw new EkaError(
      "VALIDATION_ERROR",
      "No idea provided. Pass --idea or initialize the project with an idea.",
      {
        remediation: 'Pass `--idea "..."` or re-run `eka init --idea "..."`.',
      },
    );
  }
  return idea;
}

function createLlm(
  factory: LlmClientFactory | undefined,
  opts: {
    model: string;
    projectRoot: string;
    env?: Record<string, string | undefined>;
    homeDir?: string;
  },
): LlmClient {
  return (factory ?? createLlmClient)(opts);
}

export async function planProject(opts: PlanProjectOptions): Promise<PlanResult> {
  const opened = await openPlanningProject(opts.projectRoot, opts);
  try {
    const { db, project, config, rootPath } = opened;
    const outputLanguage = project.outputLanguage;

    const idea = await readProjectIdea(db, project.id, opts.idea);
    const model = resolveModelName({
      config,
      role: "planner",
      override: opts.model,
      projectRoot: rootPath,
      env: opts.env,
      homeDir: opts.homeDir,
    });

    const existingPrd = await getArtifactByKind(db, project.id, "prd");
    const existingStack = await getArtifactByKind(db, project.id, "stack");
    const existingTasks = await getArtifactByKind(db, project.id, "tasks");

    if (!opts.regenerate && existingPrd && existingStack && existingTasks) {
      const taskRows = await listTasks(db, project.id);
      return {
        projectId: project.id,
        model,
        artifacts: { prd: existingPrd, stack: existingStack, tasks: existingTasks },
        tasks: taskRows,
        topologicalOrder: topologicalOrder(taskRows),
        staleTaskIds: taskRows
          .filter((task) => task.stale)
          .map((task) => task.id)
          .sort(),
        usage: createUsageAccumulator().summary(),
        generated: false,
      };
    }

    const detectedStack = detectProject(rootPath);
    const llm = createLlm(opts.llmFactory, {
      model,
      projectRoot: rootPath,
      env: opts.env,
      homeDir: opts.homeDir,
    });
    const deps: PlanDeps = {
      db,
      llm,
      model,
      projectRoot: rootPath,
      onProgress: opts.onProgress,
      signal: opts.signal,
    };
    const designGuide = loadDesignGuideForPrompt(rootPath)?.content;
    const mode = opts.mode ?? "auto";
    const brief = opts.prompt?.trim();
    if (mode === "custom" && !brief) {
      throw new EkaError("VALIDATION_ERROR", "Custom planning requires a prompt", {
        remediation: "Draft a prompt in the planning chat or pass --prompt.",
      });
    }
    const prdVars = {
      idea,
      detectedStack,
      outputLanguage,
      mode,
      ...(mode === "custom" && brief ? { brief } : {}),
      ...(opts.longForm !== undefined ? { longForm: opts.longForm } : {}),
      ...(designGuide ? { designGuide } : {}),
    };
    const usage = createUsageAccumulator();
    let prdArtifact = existingPrd;
    let stackArtifact = existingStack;
    let tasksArtifact = existingTasks;
    let generated = false;

    if (opts.regenerate) {
      const prdRun = await generatePrd(deps, prdVars);
      prdArtifact = prdRun.artifact;
      mergeRunUsage(usage, prdRun.result);
      generated = true;

      const stackRun = await generateStack(deps, {
        prd: parsePrdArtifact(prdArtifact),
        detectedStack,
        outputLanguage,
        ...(designGuide ? { designGuide } : {}),
      });
      stackArtifact = stackRun.artifact;
      mergeRunUsage(usage, stackRun.result);

      const tasksRun = await generateTasks(deps, {
        prd: parsePrdArtifact(prdArtifact),
        stack: parseStackArtifact(stackArtifact),
        detectedStack,
        outputLanguage,
        ...(designGuide ? { designGuide } : {}),
      });
      tasksArtifact = tasksRun.artifact;
      mergeRunUsage(usage, tasksRun.result);
    } else {
      if (!prdArtifact) {
        const prdRun = await generatePrd(deps, prdVars);
        prdArtifact = prdRun.artifact;
        mergeRunUsage(usage, prdRun.result);
        generated = true;
      }
      if (!stackArtifact) {
        if (!prdArtifact) throw missingArtifactError("prd");
        const stackRun = await generateStack(deps, {
          prd: parsePrdArtifact(prdArtifact),
          detectedStack,
          outputLanguage,
          ...(designGuide ? { designGuide } : {}),
        });
        stackArtifact = stackRun.artifact;
        mergeRunUsage(usage, stackRun.result);
        generated = true;
      }
      if (!tasksArtifact) {
        if (!prdArtifact) throw missingArtifactError("prd");
        if (!stackArtifact) throw missingArtifactError("stack");
        const tasksRun = await generateTasks(deps, {
          prd: parsePrdArtifact(prdArtifact),
          stack: parseStackArtifact(stackArtifact),
          detectedStack,
          outputLanguage,
          ...(designGuide ? { designGuide } : {}),
        });
        tasksArtifact = tasksRun.artifact;
        mergeRunUsage(usage, tasksRun.result);
        generated = true;
      }
    }

    if (!prdArtifact) throw missingArtifactError("prd");
    if (!stackArtifact) throw missingArtifactError("stack");
    if (!tasksArtifact) throw missingArtifactError("tasks");

    const taskRows = await listTasks(db, project.id);
    return {
      projectId: project.id,
      model,
      artifacts: { prd: prdArtifact, stack: stackArtifact, tasks: tasksArtifact },
      tasks: taskRows,
      topologicalOrder: topologicalOrder(taskRows),
      staleTaskIds: taskRows
        .filter((task) => task.stale)
        .map((task) => task.id)
        .sort(),
      usage: usage.summary(),
      generated,
    };
  } finally {
    opened.dbHandle?.close();
  }
}

export async function updateArtifactContent(
  projectRoot: string,
  kind: "prd" | "stack" | "tasks",
  content: unknown,
  opts: {
    db?: Kysely<Database>;
    env?: Record<string, string | undefined>;
    homeDir?: string;
  } = {},
): Promise<UpdateArtifactResult> {
  const validation = validateArtifactContent(kind, content);
  if (!validation.success) {
    throw new EkaError("VALIDATION_ERROR", `Invalid ${kind} artifact content`, {
      details: { issues: validation.issues },
      remediation: "Fix the artifact content to match the schema and retry.",
    });
  }

  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const { db, project } = opened;
    const projectId = project.id;

    if (kind === "prd") {
      const newPrd = validation.data as PrdContent;
      const existing = await getArtifactByKind(db, projectId, "prd");
      const oldPrd = parsePrdOrNull(existing);
      const diff = diffRequirementIds(oldPrd, newPrd);
      const artifact = await saveArtifactVersion(db, {
        projectId,
        kind: "prd",
        content: newPrd,
        source: "user",
      });
      const tasksBefore = await listTasks(db, projectId);
      let staleTaskIds: string[];
      if (diff.added.length > 0 || diff.removed.length > 0) {
        staleTaskIds = await markTasksStale(db, projectId, "all");
      } else {
        const candidates = computeStaleTaskIds(tasksBefore, diff);
        staleTaskIds = await markTasksStale(db, projectId, candidates);
      }
      const tasks = await listTasks(db, projectId);
      return { artifact, tasks, staleTaskIds };
    }

    if (kind === "stack") {
      const newStack = validation.data as StackArtifact;
      const artifact = await saveArtifactVersion(db, {
        projectId,
        kind: "stack",
        content: newStack,
        source: "user",
      });
      const staleTaskIds = await markTasksStale(db, projectId, "all");
      const tasks = await listTasks(db, projectId);
      return { artifact, tasks, staleTaskIds };
    }

    const newTasks = validation.data as TasksArtifact;
    const prdArtifact = await getArtifactByKind(db, projectId, "prd");
    if (!prdArtifact) {
      throw new EkaError("VALIDATION_ERROR", "Cannot save tasks without a PRD", {
        details: { issues: ["prd: PRD artifact is required before tasks"] },
        remediation: "Create the PRD with `eka plan` first.",
      });
    }
    const prd = parsePrdArtifact(prdArtifact);
    assertValidTaskGraph(newTasks.tasks, extractPrdRequirementIds(prd));

    const artifact = await saveArtifactVersion(db, {
      projectId,
      kind: "tasks",
      content: newTasks,
      source: "user",
    });
    const tasks = await replaceTasksForProject(db, projectId, newTasks.tasks);
    return { artifact, tasks, staleTaskIds: [] };
  } finally {
    opened.dbHandle?.close();
  }
}

export async function regenerateArtifact(
  projectRoot: string,
  kind: "prd" | "stack" | "tasks",
  opts: RegenerateArtifactOptions = {},
): Promise<UpdateArtifactResult> {
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const { db, project, config, rootPath } = opened;
    const projectId = project.id;
    const outputLanguage = project.outputLanguage;
    const model = resolveModelName({
      config,
      role: "planner",
      override: opts.model,
      projectRoot: rootPath,
      env: opts.env,
      homeDir: opts.homeDir,
    });
    const llm = createLlm(opts.llmFactory, {
      model,
      projectRoot: rootPath,
      env: opts.env,
      homeDir: opts.homeDir,
    });
    const detectedStack = detectProject(rootPath);
    const deps: PlanDeps = {
      db,
      llm,
      model,
      projectRoot: rootPath,
      signal: opts.signal,
    };

    const designGuide = loadDesignGuideForPrompt(rootPath)?.content;

    if (kind === "prd") {
      const idea = await readProjectIdea(db, projectId, undefined);
      const previousArtifact = await getArtifactByKind(db, projectId, "prd");
      const previousPrd = parsePrdOrNull(previousArtifact);
      const tasksBefore = await listTasks(db, projectId);
      const prdRun = await generatePrd(deps, {
        idea,
        detectedStack,
        outputLanguage,
        ...(designGuide ? { designGuide } : {}),
      });
      const diff = diffRequirementIds(previousPrd, parsePrdArtifact(prdRun.artifact));
      let staleTaskIds: string[];
      if (diff.added.length > 0 || diff.removed.length > 0) {
        staleTaskIds = await markTasksStale(db, projectId, "all");
      } else {
        staleTaskIds = await markTasksStale(db, projectId, computeStaleTaskIds(tasksBefore, diff));
      }
      const tasks = await listTasks(db, projectId);
      return { artifact: prdRun.artifact, tasks, staleTaskIds };
    }

    if (kind === "stack") {
      const prdArtifact = await getArtifactByKind(db, projectId, "prd");
      if (!prdArtifact) throw missingArtifactError("prd");
      const stackRun = await generateStack(deps, {
        prd: parsePrdArtifact(prdArtifact),
        detectedStack,
        outputLanguage,
        ...(designGuide ? { designGuide } : {}),
      });
      const staleTaskIds = await markTasksStale(db, projectId, "all");
      const tasks = await listTasks(db, projectId);
      return { artifact: stackRun.artifact, tasks, staleTaskIds };
    }

    const prdArtifact = await getArtifactByKind(db, projectId, "prd");
    if (!prdArtifact) throw missingArtifactError("prd");
    const stackArtifact = await getArtifactByKind(db, projectId, "stack");
    if (!stackArtifact) throw missingArtifactError("stack");
    const tasksRun = await generateTasks(deps, {
      prd: parsePrdArtifact(prdArtifact),
      stack: parseStackArtifact(stackArtifact),
      detectedStack,
      outputLanguage,
      ...(designGuide ? { designGuide } : {}),
    });
    return { artifact: tasksRun.artifact, tasks: tasksRun.tasks, staleTaskIds: [] };
  } finally {
    opened.dbHandle?.close();
  }
}
