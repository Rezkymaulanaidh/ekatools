import type {
  ChatActiveTurnDto,
  ChatEvent,
  ChatMessageDto,
  ChatSessionDto,
  ChatSnapshot,
  ChatToolCallDto,
} from "@ekatools/shared";

export const CHAT_POSITION_STORAGE_KEY = "eka.chat.panel.position";
export const CHAT_MINIMIZED_STORAGE_KEY = "eka.chat.panel.minimized";

export interface ChatPanelPosition {
  x: number;
  y: number;
}

export interface ChatPanelSize {
  width: number;
  height: number;
}

export interface ChatViewportSize {
  width: number;
  height: number;
}

export interface ChatStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ChatPanelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function computeLargeChatPanelRect(viewport: ChatViewportSize): ChatPanelRect {
  const margin = viewport.width < 640 ? 8 : 24;
  const width = Math.min(880, Math.max(0, viewport.width - margin * 2));
  const height = Math.min(820, Math.max(0, viewport.height - margin * 2));
  return {
    left: Math.max(0, Math.round((viewport.width - width) / 2)),
    top: Math.max(0, Math.round((viewport.height - height) / 2)),
    width: Math.min(width, viewport.width),
    height: Math.min(height, viewport.height),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function clampChatPanelPosition(
  position: ChatPanelPosition,
  panel: ChatPanelSize,
  viewport: ChatViewportSize,
  margin = 8,
): ChatPanelPosition {
  const maxX = Math.max(margin, viewport.width - panel.width - margin);
  const maxY = Math.max(margin, viewport.height - panel.height - margin);
  return {
    x: clamp(position.x, margin, maxX),
    y: clamp(position.y, margin, maxY),
  };
}

export function parseChatPanelPosition(raw: string | null): ChatPanelPosition | null {
  if (raw === null || raw.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const candidate = parsed as { x?: unknown; y?: unknown };
    if (
      typeof candidate.x !== "number" ||
      typeof candidate.y !== "number" ||
      !Number.isFinite(candidate.x) ||
      !Number.isFinite(candidate.y)
    ) {
      return null;
    }
    return { x: candidate.x, y: candidate.y };
  } catch {
    return null;
  }
}

export function loadChatPanelPosition(storage: ChatStorage): ChatPanelPosition | null {
  try {
    return parseChatPanelPosition(storage.getItem(CHAT_POSITION_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function saveChatPanelPosition(storage: ChatStorage, position: ChatPanelPosition): void {
  try {
    storage.setItem(CHAT_POSITION_STORAGE_KEY, JSON.stringify(position));
  } catch {
    // Storage can be unavailable in private browsing modes.
  }
}

export function loadChatMinimized(storage: ChatStorage): boolean {
  try {
    return storage.getItem(CHAT_MINIMIZED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveChatMinimized(storage: ChatStorage, minimized: boolean): void {
  try {
    storage.setItem(CHAT_MINIMIZED_STORAGE_KEY, minimized ? "true" : "false");
  } catch {
    // Storage can be unavailable in private browsing modes.
  }
}

export function chatScopeKey(projectId: string | null): string {
  return projectId === null ? "workspace" : `project:${projectId}`;
}

export function chatExportFilename(session: Pick<ChatSessionDto, "id" | "title">): string {
  const slug = session.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `ekatools-chat-${slug.length > 0 ? slug : session.id}.json`;
}

function isStreamingAssistant(message: ChatMessageDto): boolean {
  return message.role === "assistant" && message.status === "streaming";
}

function upsertById<T extends { id: string }>(items: T[], next: T): T[] {
  const index = items.findIndex((item) => item.id === next.id);
  if (index === -1) return [...items, next];
  const copy = items.slice();
  copy[index] = next;
  return copy;
}

function replaceMessage(messages: ChatMessageDto[], next: ChatMessageDto): ChatMessageDto[] {
  return upsertById(messages, next);
}

function withDelta(
  message: ChatMessageDto,
  field: "content" | "thinking",
  delta: string,
): ChatMessageDto {
  return { ...message, [field]: (message[field] ?? "") + delta };
}

function emptyActiveTurn(
  sessionId: string,
  event: Extract<ChatEvent, { type: "turn.started" }>,
): ChatActiveTurnDto {
  return {
    sessionId,
    messageId: event.messageId,
    userMessageId: event.userMessageId,
    status: "thinking",
    text: "",
    thinking: "",
    pendingToolCallId: null,
    startedAt: event.at,
  };
}

export function applyChatEvent(snapshot: ChatSnapshot, event: ChatEvent): ChatSnapshot {
  if (event.sessionId !== snapshot.session.id) return snapshot;

  switch (event.type) {
    case "turn.started": {
      const activeTurn =
        snapshot.activeTurn?.messageId === event.messageId
          ? snapshot.activeTurn
          : emptyActiveTurn(snapshot.session.id, event);
      return { ...snapshot, activeTurn };
    }
    case "thinking.delta": {
      const activeTurn = snapshot.activeTurn
        ? {
            ...snapshot.activeTurn,
            messageId: event.messageId,
            thinking: snapshot.activeTurn.thinking + event.delta,
          }
        : snapshot.activeTurn;
      const messages = snapshot.messages.map((message) =>
        message.id === event.messageId && isStreamingAssistant(message)
          ? withDelta(message, "thinking", event.delta)
          : message,
      );
      return { ...snapshot, activeTurn, messages };
    }
    case "text.delta": {
      const activeTurn = snapshot.activeTurn
        ? {
            ...snapshot.activeTurn,
            messageId: event.messageId,
            text: snapshot.activeTurn.text + event.delta,
            status: "streaming" as const,
          }
        : snapshot.activeTurn;
      const messages = snapshot.messages.map((message) =>
        message.id === event.messageId && isStreamingAssistant(message)
          ? withDelta(message, "content", event.delta)
          : message,
      );
      return { ...snapshot, activeTurn, messages };
    }
    case "tool.call": {
      const activeTurn = snapshot.activeTurn
        ? {
            ...snapshot.activeTurn,
            messageId: event.messageId,
            status: "waiting_approval" as const,
            pendingToolCallId: event.toolCall.id,
          }
        : snapshot.activeTurn;
      return {
        ...snapshot,
        activeTurn,
        toolCalls: upsertById(snapshot.toolCalls, event.toolCall),
      };
    }
    case "tool.started": {
      const activeTurn = snapshot.activeTurn
        ? {
            ...snapshot.activeTurn,
            messageId: event.messageId,
            status: "running_tool" as const,
            pendingToolCallId: event.toolCall.id,
          }
        : snapshot.activeTurn;
      return {
        ...snapshot,
        activeTurn,
        toolCalls: upsertById(snapshot.toolCalls, event.toolCall),
      };
    }
    case "tool.result":
    case "tool.denied": {
      const activeTurn = snapshot.activeTurn
        ? {
            ...snapshot.activeTurn,
            pendingToolCallId:
              snapshot.activeTurn.pendingToolCallId === event.toolCall.id
                ? null
                : snapshot.activeTurn.pendingToolCallId,
            status:
              snapshot.activeTurn.status === "running_tool" ||
              snapshot.activeTurn.status === "waiting_approval"
                ? ("thinking" as const)
                : snapshot.activeTurn.status,
          }
        : snapshot.activeTurn;
      return {
        ...snapshot,
        activeTurn,
        toolCalls: upsertById(snapshot.toolCalls, event.toolCall),
      };
    }
    case "message.completed": {
      return {
        ...snapshot,
        messages: replaceMessage(snapshot.messages, event.message),
      };
    }
    case "turn.completed":
    case "turn.failed":
    case "turn.cancelled": {
      return {
        ...snapshot,
        activeTurn:
          snapshot.activeTurn && snapshot.activeTurn.messageId !== event.messageId
            ? snapshot.activeTurn
            : null,
      };
    }
    default:
      return snapshot;
  }
}

function inputString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value : "";
}

export function formatChatToolTarget(toolCall: ChatToolCallDto): string {
  const { input } = toolCall;
  switch (toolCall.toolName) {
    case "read_file":
    case "list_dir":
    case "write_file":
    case "edit_file":
      return inputString(input, "path") || ".";
    case "search_files": {
      const query = inputString(input, "query");
      const path = inputString(input, "path") || ".";
      const glob = inputString(input, "glob");
      return glob ? `"${query}" in ${path} (${glob})` : `"${query}" in ${path}`;
    }
    case "run_command": {
      const command = inputString(input, "command");
      const cwd = inputString(input, "cwd");
      return cwd ? `${command} (cwd: ${cwd})` : command;
    }
    default:
      return toolCall.toolName;
  }
}
