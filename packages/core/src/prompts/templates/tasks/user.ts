import type { DetectionReport, PrdArtifact, StackArtifact } from "@ekatools/shared";

export interface TasksPromptVars {
  prd: PrdArtifact;
  stack: StackArtifact;
  repoSummary?: string;
  detectedStack: DetectionReport;
  outputLanguage: "en" | "id";
}

export type tasksPromptVars = TasksPromptVars;

function languageLabel(language: "en" | "id"): string {
  return language === "id" ? "Indonesian (Bahasa Indonesia)" : "English";
}

export function tasksUserPrompt(vars: TasksPromptVars): string {
  const requirementIds = vars.prd.requirements.map((requirement) => requirement.id).join(", ");
  const repoSection = vars.repoSummary ? `\nRepository summary:\n${vars.repoSummary}\n` : "";

  return `Break this plan into implementation tasks.

PRD:
${JSON.stringify(vars.prd, null, 2)}

Stack:
${JSON.stringify(vars.stack, null, 2)}

Detected project stack:
${JSON.stringify(vars.detectedStack)}
${repoSection}
Requirement IDs that must all be covered: ${requirementIds}.
Output language: ${languageLabel(vars.outputLanguage)}. Write all prose in ${languageLabel(vars.outputLanguage)}.
Use task IDs T-01, T-02, ...; dependsOn must reference other existing tasks and remain acyclic.`;
}
