import { type StackArtifact, stackSchema } from "@ekatools/shared";
import { definePrompt, type PromptTemplate } from "../../engine";
import { stackSystemPrompt } from "./system";
import { type StackPromptVars, stackUserPrompt } from "./user";

export * from "./system";
export * from "./user";

export const stackPrompt: PromptTemplate<StackArtifact, StackPromptVars> = definePrompt({
  id: "stack",
  version: 1,
  system: stackSystemPrompt,
  user: stackUserPrompt,
  schema: stackSchema,
  maxOutputTokens: 4096,
  temperature: 0.2,
});
