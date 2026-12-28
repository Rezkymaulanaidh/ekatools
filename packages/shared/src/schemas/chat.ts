import { z } from "zod";
import { CHAT_MESSAGE_MAX_LENGTH, CHAT_TITLE_MAX_LENGTH } from "../constants";

export const createChatSessionRequestSchema = z.strictObject({
  projectId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(CHAT_TITLE_MAX_LENGTH).optional(),
});

export const sendChatMessageRequestSchema = z.strictObject({
  content: z.string().trim().min(1).max(CHAT_MESSAGE_MAX_LENGTH),
});

export const chatToolDecisionRequestSchema = z.strictObject({
  decision: z.enum(["approve", "deny"]),
});

const chatUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

const exportedChatMessageSchema = z.strictObject({
  id: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128),
  role: z.enum(["user", "assistant"]),
  content: z.string().max(1_000_000),
  thinking: z.string().max(1_000_000).nullable(),
  status: z.enum(["streaming", "complete", "error", "cancelled"]),
  usage: chatUsageSchema.nullable(),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});

const exportedChatToolCallSchema = z.strictObject({
  id: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128),
  messageId: z.string().min(1).max(128),
  toolName: z.enum([
    "read_file",
    "list_dir",
    "search_files",
    "write_file",
    "edit_file",
    "run_command",
  ]),
  input: z.record(z.string(), z.unknown()),
  scope: z.enum(["inside_project", "outside_project"]),
  riskWarning: z.string().nullable(),
  decision: z.enum(["pending", "approved", "denied"]),
  status: z.enum(["pending", "approved", "running", "succeeded", "failed", "denied", "cancelled"]),
  resultText: z.string().nullable(),
  errorText: z.string().nullable(),
  createdAt: z.string().min(1).max(64),
  decidedAt: z.string().min(1).max(64).nullable(),
  finishedAt: z.string().min(1).max(64).nullable(),
});

export const chatSessionExportBundleSchema = z.strictObject({
  schemaVersion: z.literal(1),
  exportedAt: z.string().min(1).max(64),
  session: z.strictObject({
    title: z.string().min(1).max(CHAT_TITLE_MAX_LENGTH),
    createdAt: z.string().min(1).max(64),
    updatedAt: z.string().min(1).max(64),
  }),
  messages: z.array(exportedChatMessageSchema).max(10_000),
  toolCalls: z.array(exportedChatToolCallSchema).max(20_000),
});

export const importChatSessionRequestSchema = z.strictObject({
  projectId: z.string().trim().min(1).optional(),
  bundle: chatSessionExportBundleSchema,
});

export type CreateChatSessionRequest = z.infer<typeof createChatSessionRequestSchema>;
export type SendChatMessageRequest = z.infer<typeof sendChatMessageRequestSchema>;
export type ChatToolDecisionRequest = z.infer<typeof chatToolDecisionRequestSchema>;
export type ChatSessionExportBundleInput = z.infer<typeof chatSessionExportBundleSchema>;
export type ImportChatSessionRequest = z.infer<typeof importChatSessionRequestSchema>;
