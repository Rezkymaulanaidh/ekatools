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

export type CreateChatSessionRequest = z.infer<typeof createChatSessionRequestSchema>;
export type SendChatMessageRequest = z.infer<typeof sendChatMessageRequestSchema>;
export type ChatToolDecisionRequest = z.infer<typeof chatToolDecisionRequestSchema>;
