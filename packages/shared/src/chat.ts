export const CHAT_TOOL_NAMES = [
  "read_file",
  "list_dir",
  "search_files",
  "write_file",
  "edit_file",
  "run_command",
  "git_diff",
  "git_log",
  "project_summary",
  "read_artifact",
  "task_details",
] as const;
export type ChatToolName = (typeof CHAT_TOOL_NAMES)[number];

export const CHAT_MESSAGE_ROLES = ["user", "assistant"] as const;
export type ChatMessageRole = (typeof CHAT_MESSAGE_ROLES)[number];

export const CHAT_MESSAGE_STATUSES = ["streaming", "complete", "error", "cancelled"] as const;
export type ChatMessageStatus = (typeof CHAT_MESSAGE_STATUSES)[number];

export const CHAT_TOOL_SCOPES = ["inside_project", "outside_project"] as const;
export type ChatToolScope = (typeof CHAT_TOOL_SCOPES)[number];

export const CHAT_TOOL_DECISIONS = ["pending", "approved", "denied"] as const;
export type ChatToolDecision = (typeof CHAT_TOOL_DECISIONS)[number];

export const CHAT_TOOL_STATUSES = [
  "pending",
  "approved",
  "running",
  "succeeded",
  "failed",
  "denied",
  "cancelled",
] as const;
export type ChatToolStatus = (typeof CHAT_TOOL_STATUSES)[number];

export const CHAT_ACTIVE_TURN_STATUSES = [
  "thinking",
  "streaming",
  "waiting_approval",
  "running_tool",
] as const;
export type ChatActiveTurnStatus = (typeof CHAT_ACTIVE_TURN_STATUSES)[number];

export interface ChatUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ChatSessionDto {
  id: string;
  projectId: string | null;
  title: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatSessionExportBundle {
  schemaVersion: 1;
  exportedAt: string;
  session: {
    title: string;
    createdAt: string;
    updatedAt: string;
  };
  messages: ChatMessageDto[];
  toolCalls: ChatToolCallDto[];
}

export interface ChatMessageDto {
  id: string;
  sessionId: string;
  role: ChatMessageRole;
  content: string;
  thinking: string | null;
  status: ChatMessageStatus;
  usage: ChatUsage | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatToolCallDto {
  id: string;
  sessionId: string;
  messageId: string;
  toolName: ChatToolName;
  input: Record<string, unknown>;
  scope: ChatToolScope;
  riskWarning: string | null;
  decision: ChatToolDecision;
  status: ChatToolStatus;
  resultText: string | null;
  errorText: string | null;
  createdAt: string;
  decidedAt: string | null;
  finishedAt: string | null;
}

export interface ChatActiveTurnDto {
  sessionId: string;
  messageId: string;
  userMessageId: string;
  status: ChatActiveTurnStatus;
  text: string;
  thinking: string;
  pendingToolCallId: string | null;
  startedAt: string;
}

export interface ChatLiveScreenCapability {
  model: string | null;
  supported: boolean;
  override: import("./vision").VisionOverride;
  reason:
    | "detected"
    | "override_enabled"
    | "override_disabled"
    | "unsupported_model"
    | "unresolved_model";
  frameAvailable: boolean;
}

export interface ChatSnapshot {
  session: ChatSessionDto;
  messages: ChatMessageDto[];
  toolCalls: ChatToolCallDto[];
  activeTurn: ChatActiveTurnDto | null;
  liveScreen?: ChatLiveScreenCapability;
}

export interface ChatSessionsResponse {
  sessions: ChatSessionDto[];
}

export interface SendChatMessageResponse {
  userMessage: ChatMessageDto;
  assistantMessage: ChatMessageDto;
  activeTurn: ChatActiveTurnDto;
}

export interface ChatDecisionResponse {
  toolCallId: string;
  decision: "approve" | "deny";
}

export interface ChatCancelResponse {
  cancelled: boolean;
}

interface ChatEventBase {
  sessionId: string;
  at: string;
}

export type ChatEvent =
  | (ChatEventBase & { type: "turn.started"; messageId: string; userMessageId: string })
  | (ChatEventBase & { type: "thinking.delta"; messageId: string; delta: string })
  | (ChatEventBase & { type: "text.delta"; messageId: string; delta: string })
  | (ChatEventBase & { type: "tool.call"; messageId: string; toolCall: ChatToolCallDto })
  | (ChatEventBase & { type: "tool.started"; messageId: string; toolCall: ChatToolCallDto })
  | (ChatEventBase & { type: "tool.result"; messageId: string; toolCall: ChatToolCallDto })
  | (ChatEventBase & { type: "tool.denied"; messageId: string; toolCall: ChatToolCallDto })
  | (ChatEventBase & { type: "message.completed"; message: ChatMessageDto })
  | (ChatEventBase & { type: "turn.completed"; messageId: string })
  | (ChatEventBase & { type: "turn.failed"; messageId: string; error: string })
  | (ChatEventBase & { type: "turn.cancelled"; messageId: string });
