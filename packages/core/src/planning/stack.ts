import type { ArtifactDto, DetectionReport, PrdArtifact } from "@ekatools/shared";
import { saveArtifactVersion } from "../db/repositories/artifacts";
import { recordUsage } from "../llm/usage";
import { PromptValidationError, runPrompt } from "../prompts/engine";
import { promptHash } from "../prompts/registry";
import { stackPrompt } from "../prompts/templates/stack";
import {
  type PlanDeps,
  type PromptRunSummary,
  persistPromptRaw,
  requirePlanProjectId,
  summarizeRun,
} from "./prd";

export interface GenerateStackVars {
  prd: PrdArtifact;
  detectedStack: DetectionReport;
  outputLanguage: "en" | "id";
  designGuide?: string;
}

export async function generateStack(
  deps: PlanDeps,
  vars: GenerateStackVars,
): Promise<{ artifact: ArtifactDto; result: PromptRunSummary }> {
  deps.onProgress?.("stack");
  const projectId = await requirePlanProjectId(deps);
  try {
    const run = await runPrompt(stackPrompt, vars, {
      llm: deps.llm,
      model: deps.model,
      signal: deps.signal,
    });
    const artifact = await saveArtifactVersion(deps.db, {
      projectId,
      kind: "stack",
      content: run.value,
      source: "model",
      model: deps.model,
      promptHash: promptHash(stackPrompt),
    });
    const result = summarizeRun(deps.model, run.usage);
    await recordUsage(deps.db, {
      promptTokens: result.promptTokens,
      outputTokens: result.outputTokens,
      costUsd: result.costUsd,
    });
    return { artifact, result };
  } catch (error) {
    if (error instanceof PromptValidationError) {
      persistPromptRaw(error, deps.projectRoot, "stack");
    }
    throw error;
  }
}
