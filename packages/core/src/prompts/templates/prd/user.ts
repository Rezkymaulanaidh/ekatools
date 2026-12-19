import type { DetectionReport } from "@ekatools/shared";

export interface PrdPromptVars {
  idea: string;
  constraints?: Record<string, string>;
  detectedStack: DetectionReport;
  outputLanguage: "en" | "id";
}

function languageLabel(language: "en" | "id"): string {
  return language === "id" ? "Indonesian (Bahasa Indonesia)" : "English";
}

export function prdUserPrompt(vars: PrdPromptVars): string {
  const constraintLines =
    vars.constraints && Object.keys(vars.constraints).length > 0
      ? Object.entries(vars.constraints)
          .map(([key, value]) => `- ${key}: ${value}`)
          .join("\n")
      : "- None specified";

  return `Create a Product Requirements Document for the following idea:
${vars.idea}

Constraints:
${constraintLines}

Detected project stack:
${JSON.stringify(vars.detectedStack)}

Output language: ${languageLabel(vars.outputLanguage)}. Write all prose in ${languageLabel(vars.outputLanguage)}.
Use requirement IDs R-01, R-02, ... and ensure each requirement has at least one testable acceptance criterion.`;
}
