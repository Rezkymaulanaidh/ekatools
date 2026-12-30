import {
  type ArtifactDto,
  type DetectionReport,
  extractPrdRequirementIds,
  type PrdContent,
  type StackArtifact,
  type TaskDto,
  type TasksArtifact,
} from "@ekatools/shared";
import { saveArtifactVersion } from "../db/repositories/artifacts";
import { replaceTasksForProject } from "../db/repositories/tasks";
import { recordUsage } from "../llm/usage";
import { PromptValidationError, runPrompt } from "../prompts/engine";
import { promptHash } from "../prompts/registry";
import { tasksPrompt } from "../prompts/templates/tasks";
import { validateTaskGraph } from "./graph";
import {
  type PlanDeps,
  type PromptRunSummary,
  persistPromptRaw,
  requirePlanProjectId,
  summarizeRun,
} from "./prd";

export interface GenerateTasksVars {
  prd: PrdContent;
  stack: StackArtifact;
  repoSummary?: string;
  detectedStack: DetectionReport;
  outputLanguage: "en" | "id";
  designGuide?: string;
}

export async function generateTasks(
  deps: PlanDeps,
  vars: GenerateTasksVars,
): Promise<{ artifact: ArtifactDto; tasks: TaskDto[]; result: PromptRunSummary }> {
  deps.onProgress?.("tasks");
  const projectId = await requirePlanProjectId(deps);
  const requirementIds = extractPrdRequirementIds(vars.prd);
  try {
    const run = await runPrompt<TasksArtifact, GenerateTasksVars>(tasksPrompt, vars, {
      llm: deps.llm,
      model: deps.model,
      signal: deps.signal,
      validate: (value) =>
        validateTaskGraph(value.tasks, requirementIds).map((issue) => issue.message),
    });
    const artifact = await saveArtifactVersion(deps.db, {
      projectId,
      kind: "tasks",
      content: run.value,
      source: "model",
      model: deps.model,
      promptHash: promptHash(tasksPrompt),
    });
    const tasks = await replaceTasksForProject(deps.db, projectId, run.value.tasks);
    const result = summarizeRun(deps.model, run.usage);
    await recordUsage(deps.db, {
      promptTokens: result.promptTokens,
      outputTokens: result.outputTokens,
      costUsd: result.costUsd,
    });
    return { artifact, tasks, result };
  } catch (error) {
    if (error instanceof PromptValidationError) {
      persistPromptRaw(error, deps.projectRoot, "tasks");
    }
    throw error;
  }
}
