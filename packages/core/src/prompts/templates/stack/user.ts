import type { DetectionReport, PrdArtifact } from "@ekatools/shared";

export interface StackPromptVars {
  prd: PrdArtifact;
  detectedStack: DetectionReport;
  outputLanguage: "en" | "id";
}

export type stackPromptVars = StackPromptVars;

function languageLabel(language: "en" | "id"): string {
  return language === "id" ? "Indonesian (Bahasa Indonesia)" : "English";
}

export function stackUserPrompt(vars: StackPromptVars): string {
  return `Recommend a technical stack for this PRD:
${JSON.stringify(vars.prd, null, 2)}

Detected project stack:
${JSON.stringify(vars.detectedStack)}

Output language: ${languageLabel(vars.outputLanguage)}. Write all prose in ${languageLabel(vars.outputLanguage)}.
Define primary runtime, framework, UI, database and deploy choices, justify them in rationale, list alternatives, risks and install commands.`;
}
