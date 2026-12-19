import { type TasksArtifact, tasksArtifactSchema } from "@ekatools/shared";
import { definePrompt, type PromptTemplate } from "../../engine";
import { tasksSystemPrompt } from "./system";
import { type TasksPromptVars, tasksUserPrompt } from "./user";

export * from "./system";
export * from "./user";

export const tasksPrompt: PromptTemplate<TasksArtifact, TasksPromptVars> = definePrompt({
  id: "tasks",
  version: 1,
  system: tasksSystemPrompt,
  user: tasksUserPrompt,
  schema: tasksArtifactSchema,
  maxOutputTokens: 8192,
  temperature: 0.2,
});
