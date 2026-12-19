import { type PrdArtifact, prdSchema } from "@ekatools/shared";
import { definePrompt, type PromptTemplate } from "../../engine";
import { prdSystemPrompt } from "./system";
import { type PrdPromptVars, prdUserPrompt } from "./user";

export * from "./system";
export * from "./user";

export const prdPrompt: PromptTemplate<PrdArtifact, PrdPromptVars> = definePrompt({
  id: "prd",
  version: 1,
  system: prdSystemPrompt,
  user: prdUserPrompt,
  schema: prdSchema,
  maxOutputTokens: 4096,
  temperature: 0.2,
});
