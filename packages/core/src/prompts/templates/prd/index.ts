import { type PrdArtifact, prdSchema } from "@ekatools/shared";
import { z } from "zod";
import { definePrompt, type PromptTemplate } from "../../engine";
import { prdSystemPrompt } from "./system";
import { type PrdPromptVars, prdUserPrompt } from "./user";

export * from "./system";
export * from "./user";

export const prdMarkdownOutputSchema = z.strictObject({
  markdown: z.string().trim().min(1),
});

export const prdOutputSchema = z.union([prdMarkdownOutputSchema, prdSchema]);

export type PrdPromptOutput = { markdown: string } | PrdArtifact;

export const prdPrompt: PromptTemplate<PrdPromptOutput, PrdPromptVars> = definePrompt({
  id: "prd",
  version: 2,
  system: prdSystemPrompt,
  user: prdUserPrompt,
  schema: prdOutputSchema,
  maxOutputTokens: 8192,
  temperature: 0.2,
});
