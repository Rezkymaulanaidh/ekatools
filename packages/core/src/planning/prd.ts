import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type ArtifactDto,
  type DetectionReport,
  EkaError,
  type PrdContent,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { saveArtifactVersion } from "../db/repositories/artifacts";
import { getProjectByRootPath } from "../db/repositories/projects";
import type { Database } from "../db/schema";
import type { LlmClient } from "../llm/types";
import { estimateCostUsd, recordUsage } from "../llm/usage";
import { PromptValidationError, runPrompt } from "../prompts/engine";
import { promptHash } from "../prompts/registry";
import { prdPrompt } from "../prompts/templates/prd";
import { generateLongFormPrd, shouldUseLongForm } from "./prd-longform";

export type PlanStage = "prd" | "stack" | "tasks";

export interface PlanDeps {
  db: Kysely<Database>;
  llm: LlmClient;
  model: string;
  projectRoot: string;
  onProgress?: (stage: PlanStage) => void;
  signal?: AbortSignal;
}

export interface PromptRunSummary {
  promptTokens: number;
  outputTokens: number;
  costUsd: number | null;
  calls: number;
  model: string;
}

export interface GeneratePrdVars {
  idea: string;
  brief?: string;
  mode?: "auto" | "custom";
  longForm?: boolean;
  detectedStack: DetectionReport;
  outputLanguage: "en" | "id";
  designGuide?: string;
}

function prdContentFromOutput(output: { markdown: string } | PrdContent): PrdContent {
  if (typeof output === "string") return output;
  if ("markdown" in output) return output.markdown;
  return output;
}

export async function requirePlanProjectId(deps: PlanDeps): Promise<string> {
  const rootPath = resolve(deps.projectRoot);
  const project = await getProjectByRootPath(deps.db, rootPath);
  if (!project) {
    throw new EkaError("NOT_FOUND", `Project not initialized at ${rootPath}`, {
      remediation: "Run `eka init` first.",
    });
  }
  return project.id;
}

export function summarizeRun(
  model: string,
  usage: { inputTokens: number; outputTokens: number; calls: number },
): PromptRunSummary {
  return {
    promptTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: estimateCostUsd(model, usage.inputTokens, usage.outputTokens),
    calls: usage.calls,
    model,
  };
}

export function persistPromptRaw(
  error: PromptValidationError,
  projectRoot: string,
  kind: PlanStage,
): PromptValidationError {
  const rawDirectory = join(projectRoot, ".ekatools", "artifacts", "raw");
  mkdirSync(rawDirectory, { recursive: true });
  const timestamp = new Date().toISOString().replace(/:/g, "-");
  const rawPath = join(rawDirectory, `${kind}-${timestamp}.txt`);
  writeFileSync(rawPath, error.raw, "utf8");

  const existing =
    typeof error.details === "object" && error.details !== null && !Array.isArray(error.details)
      ? (error.details as Record<string, unknown>)
      : {};
  error.details = { ...existing, rawPath };
  return error;
}

export async function generatePrd(
  deps: PlanDeps,
  vars: GeneratePrdVars,
): Promise<{ artifact: ArtifactDto; result: PromptRunSummary }> {
  deps.onProgress?.("prd");
  const projectId = await requirePlanProjectId(deps);
  try {
    const longForm = shouldUseLongForm({
      longForm: vars.longForm,
      mode: vars.mode,
      prompt: vars.brief,
    });
    let content: PrdContent;
    let usage: { inputTokens: number; outputTokens: number; calls: number };
    if (longForm) {
      const staged = await generateLongFormPrd(deps, vars);
      content = staged.markdown;
      usage = staged.usage;
    } else {
      const run = await runPrompt(prdPrompt, vars, {
        llm: deps.llm,
        model: deps.model,
        signal: deps.signal,
      });
      content = prdContentFromOutput(run.value);
      usage = run.usage;
    }
    const artifact = await saveArtifactVersion(deps.db, {
      projectId,
      kind: "prd",
      content,
      source: "model",
      model: deps.model,
      promptHash: promptHash(prdPrompt),
    });
    const result = summarizeRun(deps.model, usage);
    await recordUsage(deps.db, {
      promptTokens: result.promptTokens,
      outputTokens: result.outputTokens,
      costUsd: result.costUsd,
    });
    return { artifact, result };
  } catch (error) {
    if (error instanceof PromptValidationError) {
      persistPromptRaw(error, deps.projectRoot, "prd");
    }
    throw error;
  }
}
