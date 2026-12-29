import type {
  ChatActiveTurnDto,
  ChatCancelResponse,
  ChatDecisionResponse,
  ChatEvent,
  ChatLiveScreenCapability,
  ChatMessageDto,
  ChatSessionDto,
  ChatSessionExportBundle,
  ChatSessionsResponse,
  ChatSnapshot,
  ChatToolCallDto,
  SendChatMessageResponse,
} from "@ekatools/shared";
import { VISION_FAMILY_GUIDANCE } from "@ekatools/shared";
import {
  type ChangeEvent,
  type PointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  apiFetch,
  clearLiveFrame,
  getSessionToken,
  parseApiErrorResponse,
  uploadLiveFrame,
} from "../../lib/api";
import {
  applyChatEvent,
  type ChatPanelPosition,
  type ChatStorage,
  type ChatViewportSize,
  chatExportFilename,
  chatScopeKey,
  clampChatPanelPosition,
  computeLargeChatPanelRect,
  loadChatMinimized,
  loadChatPanelPosition,
  saveChatMinimized,
  saveChatPanelPosition,
} from "../../lib/chat";
import { describeChatToolCall } from "../../lib/chat-tools";
import {
  type LiveScreenCaptureHandle,
  type LiveScreenState,
  liveScreenDisabledReason,
  startLiveScreenCapture,
} from "../../lib/live-screen";
import { useProject } from "../../lib/queries";
import { Icon } from "../Icon";

const PANEL_WIDTH = 384;
const PANEL_HEIGHT = 560;
const PANEL_SIZE = { width: PANEL_WIDTH, height: PANEL_HEIGHT };
const COMPACT_BREAKPOINT = 640;
const EMPTY_LIVE_SCREEN: ChatLiveScreenCapability = {
  model: null,
  supported: false,
  override: "auto",
  reason: "unresolved_model",
  frameAvailable: false,
};

type ChatPanelMode = "floating" | "large" | "fullscreen";

export interface ChatCommand {
  kind: "open" | "new";
  nonce: number;
}

export interface ChatWidgetProps {
  projectId: string | null;
  onOpenSettings?: () => void;
  command?: ChatCommand | null;
}

interface UiError {
  message: string;
  code?: string;
  remediation?: string;
}

interface SseFrame {
  event: string;
  data: string;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

function currentViewport(): ChatViewportSize {
  if (typeof window === "undefined") return { width: 1280, height: 800 };
  return { width: window.innerWidth, height: window.innerHeight };
}

function getSafeStorage(): ChatStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function defaultPanelPosition(viewport: ChatViewportSize): ChatPanelPosition {
  return clampChatPanelPosition(
    {
      x: viewport.width - PANEL_WIDTH - 20,
      y: viewport.height - PANEL_HEIGHT - 20,
    },
    PANEL_SIZE,
    viewport,
  );
}

function toUiError(error: unknown): UiError {
  if (error instanceof ApiError) {
    return {
      message: error.message,
      code: error.code,
      ...(error.remediation ? { remediation: error.remediation } : {}),
    };
  }
  if (error instanceof Error) return { message: error.message || "Request failed" };
  return { message: "Request failed" };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function parseSseFrame(raw: string): SseFrame | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0 || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    }
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}

function sortSessions(sessions: readonly ChatSessionDto[]): ChatSessionDto[] {
  return [...sessions].sort(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) ||
      right.createdAt.localeCompare(left.createdAt),
  );
}

function sortMessages(messages: ChatMessageDto[]): ChatMessageDto[] {
  return [...messages].sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  );
}

function mergeMessages(
  existing: readonly ChatMessageDto[],
  incoming: readonly ChatMessageDto[],
): ChatMessageDto[] {
  const merged = new Map<string, ChatMessageDto>();
  for (const message of existing) merged.set(message.id, message);
  for (const message of incoming) {
    if (!merged.has(message.id)) merged.set(message.id, message);
  }
  return sortMessages([...merged.values()]);
}

function toolStatusLabel(call: ChatToolCallDto): string {
  switch (call.status) {
    case "pending":
      return "Awaiting approval";
    case "approved":
    case "running":
      return "Running";
    case "succeeded":
      return "Done";
    case "failed":
      return "Failed";
    case "denied":
      return "Denied";
    case "cancelled":
      return "Cancelled";
  }
}

function toolStatusClass(call: ChatToolCallDto): string {
  switch (call.status) {
    case "pending":
      return "border-status-warn-border bg-status-warn-bg text-status-warn-text";
    case "approved":
    case "running":
      return "border-status-info-border bg-status-info-bg text-status-info-text";
    case "succeeded":
      return "border-status-ok-border bg-status-ok-bg text-status-ok-text";
    case "failed":
    case "denied":
      return "border-status-danger-border bg-status-danger-bg text-status-danger-text";
    case "cancelled":
      return "border-status-neutral-border bg-status-neutral-bg text-status-neutral-text";
  }
}

function activityLabel(
  activeTurn: ChatActiveTurnDto,
  toolCalls: readonly ChatToolCallDto[],
): string {
  switch (activeTurn.status) {
    case "thinking":
      return "Thinking…";
    case "streaming":
      return "Streaming response…";
    case "waiting_approval":
      return "Waiting for approval";
    case "running_tool": {
      const running = toolCalls.find((call) => call.id === activeTurn.pendingToolCallId);
      return `Running ${running?.toolName ?? "tool"}`;
    }
  }
}

function isSettingsAuthError(error: UiError): boolean {
  return error.code === "AUTH_NO_MODEL_CONFIGURED" || error.code === "AUTH_MISSING_KEY";
}

function downloadChatBundle(filename: string, bundle: ChatSessionExportBundle): void {
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function ChatWidget({ projectId, onOpenSettings, command = null }: ChatWidgetProps) {
  const [open, setOpen] = useState(false);
  const [panelMode, setPanelMode] = useState<ChatPanelMode>("floating");
  const [minimized, setMinimized] = useState<boolean>(() => {
    const storage = getSafeStorage();
    if (!storage) return false;
    try {
      return loadChatMinimized(storage);
    } catch {
      return false;
    }
  });
  const [viewport, setViewport] = useState<ChatViewportSize>(() => currentViewport());
  const [position, setPosition] = useState<ChatPanelPosition>(() => {
    const storage = getSafeStorage();
    const saved = storage ? loadChatPanelPosition(storage) : null;
    const vp = currentViewport();
    return clampChatPanelPosition(saved ?? defaultPanelPosition(vp), PANEL_SIZE, vp);
  });
  const [dragging, setDragging] = useState(false);
  const [sessions, setSessions] = useState<ChatSessionDto[]>([]);
  const [archivedSessions, setArchivedSessions] = useState<ChatSessionDto[]>([]);
  const [archivedSelection, setArchivedSelection] = useState("");
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<ChatSnapshot | null>(null);
  const [draft, setDraft] = useState("");
  const [mutating, setMutating] = useState(false);
  const [pendingDeleteSessionId, setPendingDeleteSessionId] = useState<string | null>(null);
  const [pendingDeleteMessageId, setPendingDeleteMessageId] = useState<string | null>(null);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [sending, setSending] = useState(false);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [snapshotVersion, setSnapshotVersion] = useState(0);
  const [liveState, setLiveState] = useState<LiveScreenState>("idle");
  const [liveMessage, setLiveMessage] = useState<string | null>(null);
  const [livePreview, setLivePreview] = useState<string | null>(null);
  const [liveInfoOpen, setLiveInfoOpen] = useState(false);

  const scopeKey = chatScopeKey(projectId);
  const projectQuery = useProject(projectId);

  const openRef = useRef(open);
  const scopeRef = useRef(scopeKey);
  const currentSessionIdRef = useRef<string | null>(currentSessionId);
  const positionRef = useRef(position);
  const sendingRef = useRef(false);
  const creatingRef = useRef(false);
  const cancellingRef = useRef(false);
  const decidingRef = useRef<string | null>(null);
  const mutatingRef = useRef(false);
  const dragRef = useRef<DragState | null>(null);
  const lastNonFullscreenModeRef = useRef<"floating" | "large">("floating");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sessionsAbortRef = useRef<AbortController | null>(null);
  const snapshotAbortRef = useRef<AbortController | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const sendAbortRef = useRef<AbortController | null>(null);
  const actionAbortRef = useRef<AbortController | null>(null);
  const cancelAbortRef = useRef<AbortController | null>(null);
  const liveHandleRef = useRef<LiveScreenCaptureHandle | null>(null);
  const liveSessionRef = useRef<string | null>(null);
  const liveScopeRef = useRef<string | null>(null);
  const lastCommandNonceRef = useRef(0);
  const pendingNewChatRef = useRef(false);

  useEffect(() => {
    openRef.current = open;
    scopeRef.current = scopeKey;
    currentSessionIdRef.current = currentSessionId;
    positionRef.current = position;
  }, [open, scopeKey, currentSessionId, position]);

  const stopLiveScreen = useCallback(async () => {
    const sessionId = liveSessionRef.current;
    const handle = liveHandleRef.current;
    liveSessionRef.current = null;
    liveScopeRef.current = null;
    liveHandleRef.current = null;
    if (handle) {
      try {
        await handle.stop();
      } catch {
        // Capture cleanup is best-effort.
      }
    }
    if (sessionId !== null) {
      try {
        await clearLiveFrame(sessionId);
      } catch {
        // Clearing an expired or deleted session frame is best-effort.
      }
    }
    setLivePreview(null);
  }, []);

  useEffect(() => {
    if (liveScopeRef.current !== null && liveScopeRef.current !== scopeKey) {
      void stopLiveScreen();
    }
  }, [scopeKey, stopLiveScreen]);

  useEffect(() => {
    if (liveSessionRef.current !== null && liveSessionRef.current !== currentSessionId) {
      void stopLiveScreen();
    }
  }, [currentSessionId, stopLiveScreen]);

  useEffect(() => {
    const onResize = () => setViewport(currentViewport());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    setPosition((previous) => {
      const clamped = clampChatPanelPosition(previous, PANEL_SIZE, viewport);
      return clamped.x === previous.x && clamped.y === previous.y ? previous : clamped;
    });
  }, [viewport]);

  const compact = viewport.width < COMPACT_BREAKPOINT;
  const isLarge = panelMode === "large";
  const isFullscreen = panelMode === "fullscreen";
  const expandedHeight = Math.min(PANEL_HEIGHT, Math.max(240, viewport.height - 16));
  const compactExpandedHeight = Math.min(
    expandedHeight,
    Math.max(240, Math.round(viewport.height * 0.8)),
  );
  const clampedPosition = useMemo(
    () => clampChatPanelPosition(position, PANEL_SIZE, viewport),
    [position, viewport],
  );
  const largeRect = useMemo(() => computeLargeChatPanelRect(viewport), [viewport]);

  useEffect(() => {
    if (!open || panelMode !== "fullscreen") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setPanelMode(lastNonFullscreenModeRef.current);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, panelMode]);

  const refreshSessionsForScope = useCallback(
    async (projectAtStart: string | null, scopeAtStart: string, signal?: AbortSignal) => {
      try {
        const query =
          projectAtStart === null ? "" : `?projectId=${encodeURIComponent(projectAtStart)}`;
        const archivedQuery =
          projectAtStart === null
            ? "?archived=true"
            : `?projectId=${encodeURIComponent(projectAtStart)}&archived=true`;
        const [response, archivedResponse] = await Promise.all([
          apiFetch<ChatSessionsResponse>(`/chat/sessions${query}`, {
            ...(signal ? { signal } : {}),
          }),
          apiFetch<ChatSessionsResponse>(`/chat/sessions${archivedQuery}`, {
            ...(signal ? { signal } : {}),
          }),
        ]);
        if (signal?.aborted || scopeRef.current !== scopeAtStart) return;
        setSessions(sortSessions(response.sessions));
        setArchivedSessions(sortSessions(archivedResponse.sessions));
      } catch {
        // Background refresh failures leave the current session list untouched.
      }
    },
    [],
  );

  useEffect(() => {
    for (const ref of [
      sessionsAbortRef,
      snapshotAbortRef,
      streamAbortRef,
      sendAbortRef,
      actionAbortRef,
      cancelAbortRef,
    ]) {
      ref.current?.abort();
      ref.current = null;
    }
    sendingRef.current = false;
    creatingRef.current = false;
    cancellingRef.current = false;
    decidingRef.current = null;
    mutatingRef.current = false;
    setSessions([]);
    setArchivedSessions([]);
    setArchivedSelection("");
    setPendingDeleteSessionId(null);
    setPendingDeleteMessageId(null);
    setMutating(false);
    setSnapshot(null);
    setCurrentSessionId(null);
    setDraft("");
    setError(null);
    setLoadingSessions(false);
    setLoadingSnapshot(false);
    setSending(false);
    setCreating(false);
    setCancelling(false);
    setDecidingId(null);
    if (!open) return;

    const scopeAtStart = scopeKey;
    const controller = new AbortController();
    sessionsAbortRef.current = controller;
    setLoadingSessions(true);
    void (async () => {
      try {
        const query = projectId === null ? "" : `?projectId=${encodeURIComponent(projectId)}`;
        const archivedQuery =
          projectId === null
            ? "?archived=true"
            : `?projectId=${encodeURIComponent(projectId)}&archived=true`;
        const [response, archivedResponse] = await Promise.all([
          apiFetch<ChatSessionsResponse>(`/chat/sessions${query}`, {
            signal: controller.signal,
          }),
          apiFetch<ChatSessionsResponse>(`/chat/sessions${archivedQuery}`, {
            signal: controller.signal,
          }),
        ]);
        if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
        const sorted = sortSessions(response.sessions);
        setSessions(sorted);
        setArchivedSessions(sortSessions(archivedResponse.sessions));
        const first = sorted[0]?.id ?? null;
        currentSessionIdRef.current = first;
        setCurrentSessionId(first);
      } catch (caught) {
        if (
          isAbortError(caught) ||
          controller.signal.aborted ||
          scopeRef.current !== scopeAtStart
        ) {
          return;
        }
        setError(toUiError(caught));
      } finally {
        if (sessionsAbortRef.current === controller) {
          sessionsAbortRef.current = null;
          if (scopeRef.current === scopeAtStart) setLoadingSessions(false);
        }
      }
    })();
    return () => {
      controller.abort();
      if (sessionsAbortRef.current === controller) sessionsAbortRef.current = null;
    };
  }, [open, projectId, scopeKey]);

  useEffect(() => {
    if (!open || currentSessionId === null || sendingRef.current) {
      if (currentSessionId === null) setSnapshot(null);
      setLoadingSnapshot(false);
      return;
    }
    const sessionId = currentSessionId;
    const scopeAtStart = scopeKey;
    // `snapshotVersion` is an invalidation token bumped after terminal events or conflicts.
    void snapshotVersion;
    const controller = new AbortController();
    snapshotAbortRef.current = controller;
    setLoadingSnapshot(true);
    void (async () => {
      try {
        const data = await apiFetch<ChatSnapshot>(
          `/chat/sessions/${encodeURIComponent(sessionId)}`,
          { signal: controller.signal },
        );
        if (
          controller.signal.aborted ||
          scopeRef.current !== scopeAtStart ||
          currentSessionIdRef.current !== sessionId
        ) {
          return;
        }
        setSnapshot(data);
      } catch (caught) {
        if (
          isAbortError(caught) ||
          controller.signal.aborted ||
          scopeRef.current !== scopeAtStart
        ) {
          return;
        }
        setError(toUiError(caught));
      } finally {
        if (snapshotAbortRef.current === controller) {
          snapshotAbortRef.current = null;
          if (scopeRef.current === scopeAtStart && currentSessionIdRef.current === sessionId) {
            setLoadingSnapshot(false);
          }
        }
      }
    })();
    return () => {
      controller.abort();
      if (snapshotAbortRef.current === controller) snapshotAbortRef.current = null;
    };
  }, [open, currentSessionId, scopeKey, snapshotVersion]);

  useEffect(() => {
    if (!open || currentSessionId === null) return;
    const sessionId = currentSessionId;
    const scopeAtStart = scopeKey;
    const projectAtStart = projectId;
    const controller = new AbortController();
    streamAbortRef.current?.abort();
    streamAbortRef.current = controller;

    const run = async () => {
      const token = getSessionToken();
      if (!token) return;
      const decoder = new TextDecoder();
      while (
        !controller.signal.aborted &&
        openRef.current &&
        scopeRef.current === scopeAtStart &&
        currentSessionIdRef.current === sessionId
      ) {
        let response: Response;
        try {
          response = await fetch(`/api/chat/sessions/${encodeURIComponent(sessionId)}/events`, {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "text/event-stream",
            },
            signal: controller.signal,
          });
        } catch (caught) {
          if (controller.signal.aborted || isAbortError(caught)) return;
          await delay(600, controller.signal);
          continue;
        }
        if (!response.ok) {
          let apiError: ApiError;
          try {
            apiError = await parseApiErrorResponse(response);
          } catch {
            apiError = new ApiError(`Could not connect to chat stream (${response.status})`, {
              code: `HTTP_${response.status}`,
              status: response.status,
            });
          }
          if (apiError.status === 404 || apiError.status === 401 || apiError.status === 403) {
            if (scopeRef.current === scopeAtStart && currentSessionIdRef.current === sessionId) {
              setError(toUiError(apiError));
            }
            return;
          }
          if (scopeRef.current === scopeAtStart && currentSessionIdRef.current === sessionId) {
            setError(toUiError(apiError));
          }
          await delay(1200, controller.signal);
          continue;
        }
        const reader = response.body?.getReader();
        if (!reader) {
          await delay(500, controller.signal);
          continue;
        }
        let buffer = "";
        try {
          while (!controller.signal.aborted) {
            const read = await reader.read();
            if (read.done) break;
            buffer += decoder.decode(read.value, { stream: true });
            let boundary = buffer.indexOf("\n\n");
            while (boundary !== -1) {
              const rawFrame = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              boundary = buffer.indexOf("\n\n");
              const frame = parseSseFrame(rawFrame);
              if (!frame) continue;
              if (scopeRef.current !== scopeAtStart || currentSessionIdRef.current !== sessionId) {
                return;
              }
              let data: unknown;
              try {
                data = JSON.parse(frame.data) as unknown;
              } catch {
                continue;
              }
              if (frame.event === "snapshot") {
                const nextSnapshot = data as ChatSnapshot;
                if (nextSnapshot?.session?.id === sessionId) setSnapshot(nextSnapshot);
                continue;
              }
              const event = data as ChatEvent;
              if (!event || typeof event !== "object" || event.sessionId !== sessionId) continue;
              setSnapshot((previous) =>
                previous && previous.session.id === sessionId
                  ? applyChatEvent(previous, event)
                  : previous,
              );
              if (
                event.type === "turn.completed" ||
                event.type === "turn.failed" ||
                event.type === "turn.cancelled"
              ) {
                setSnapshotVersion((version) => version + 1);
                void refreshSessionsForScope(projectAtStart, scopeAtStart, controller.signal);
              }
            }
          }
        } catch (caught) {
          if (controller.signal.aborted || isAbortError(caught)) return;
        } finally {
          try {
            await reader.cancel();
          } catch {
            // The reader may already be closed.
          }
        }
        if (
          !controller.signal.aborted &&
          openRef.current &&
          scopeRef.current === scopeAtStart &&
          currentSessionIdRef.current === sessionId
        ) {
          await delay(500, controller.signal);
        }
      }
    };
    void run();
    return () => {
      controller.abort();
      if (streamAbortRef.current === controller) streamAbortRef.current = null;
    };
  }, [open, currentSessionId, scopeKey, projectId, refreshSessionsForScope]);

  useEffect(() => {
    return () => {
      openRef.current = false;
      scopeRef.current = "__unmounted__";
      void stopLiveScreen();
      for (const ref of [
        sessionsAbortRef,
        snapshotAbortRef,
        streamAbortRef,
        sendAbortRef,
        actionAbortRef,
        cancelAbortRef,
      ]) {
        ref.current?.abort();
        ref.current = null;
      }
    };
  }, [stopLiveScreen]);

  const activeTurn = snapshot?.activeTurn ?? null;
  const capability = snapshot?.liveScreen ?? EMPTY_LIVE_SCREEN;
  const hasCaptureApi =
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getDisplayMedia === "function" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function" &&
    typeof URL.revokeObjectURL === "function";
  const liveDisabledReason = liveScreenDisabledReason(capability, hasCaptureApi);
  const liveActive =
    liveState === "requesting" ||
    liveState === "live" ||
    (liveState === "error" && liveHandleRef.current !== null && liveSessionRef.current !== null);
  const canStartLive = currentSessionId !== null && liveDisabledReason === null && !liveActive;
  const scopeLabel =
    projectId === null ? "Workspace" : (projectQuery.data?.project.name ?? "Project");
  const canSend =
    draft.trim().length > 0 &&
    !sending &&
    !creating &&
    !loadingSessions &&
    !loadingSnapshot &&
    activeTurn === null;

  const scrollKey = `${snapshot?.messages.length ?? 0}:${activeTurn?.text.length ?? 0}:${activeTurn?.thinking.length ?? 0}:${snapshot?.toolCalls.length ?? 0}`;
  useEffect(() => {
    void scrollKey;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [scrollKey]);

  const handleStartLiveScreen = async () => {
    if (currentSessionId === null || liveDisabledReason !== null || liveActive) return;
    const sessionId = currentSessionId;
    const captureScope = scopeKey;
    setLiveMessage(null);
    setLivePreview(null);
    setLiveState("requesting");
    liveSessionRef.current = sessionId;
    liveScopeRef.current = captureScope;
    try {
      const handle = await startLiveScreenCapture({
        getDisplayMedia: (constraints) => navigator.mediaDevices.getDisplayMedia(constraints),
        createVideo: () => document.createElement("video"),
        createCanvas: () => document.createElement("canvas"),
        uploadFrame: async (blob) => {
          await uploadLiveFrame(sessionId, blob);
        },
        clearFrames: () => clearLiveFrame(sessionId),
        onState: (state, message) => {
          if (liveSessionRef.current !== sessionId) return;
          if (state === "stopped") {
            liveSessionRef.current = null;
            liveScopeRef.current = null;
            liveHandleRef.current = null;
          }
          setLiveState(state);
          setLiveMessage(message ?? null);
        },
        onPreview: (url) => {
          if (liveSessionRef.current === sessionId) setLivePreview(url);
        },
        setInterval: ((fn: () => void, ms?: number) =>
          window.setInterval(fn, ms)) as unknown as typeof setInterval,
        clearInterval: ((id: number) =>
          window.clearInterval(id)) as unknown as typeof clearInterval,
        createObjectURL: (blob) => URL.createObjectURL(blob),
        revokeObjectURL: (url) => URL.revokeObjectURL(url),
        isDocumentHidden: () => document.visibilityState === "hidden",
      });
      if (liveSessionRef.current !== sessionId || liveScopeRef.current !== captureScope) {
        await handle.stop().catch(() => undefined);
        await clearLiveFrame(sessionId).catch(() => undefined);
        return;
      }
      liveHandleRef.current = handle;
    } catch (caught) {
      if (liveSessionRef.current === sessionId) {
        liveSessionRef.current = null;
        liveScopeRef.current = null;
        liveHandleRef.current = null;
        setLivePreview(null);
        setLiveState("error");
        setLiveMessage(caught instanceof Error ? caught.message : "Live screen could not start.");
      }
    }
  };

  const handleStopLiveScreen = async () => {
    await stopLiveScreen();
  };

  const handleSelectSession = (id: string) => {
    if (
      id.length === 0 ||
      id === currentSessionIdRef.current ||
      sendingRef.current ||
      creatingRef.current
    ) {
      return;
    }
    void stopLiveScreen();
    snapshotAbortRef.current?.abort();
    streamAbortRef.current?.abort();
    currentSessionIdRef.current = id;
    setSnapshot(null);
    setError(null);
    setDraft("");
    setPendingDeleteSessionId(null);
    setPendingDeleteMessageId(null);
    setArchivedSelection("");
    setCurrentSessionId(id);
  };

  const handleSend = async () => {
    const content = draft.trim();
    if (
      content.length === 0 ||
      sendingRef.current ||
      creatingRef.current ||
      loadingSessions ||
      loadingSnapshot ||
      activeTurn !== null
    ) {
      return;
    }
    const scopeAtStart = scopeRef.current;
    const projectAtStart = projectId;
    const controller = new AbortController();
    sendAbortRef.current = controller;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    try {
      let currentSession: ChatSessionDto | null =
        snapshot?.session ?? sessions.find((session) => session.id === currentSessionId) ?? null;
      if (currentSession === null) {
        const created = await apiFetch<{ session: ChatSessionDto }>("/chat/sessions", {
          method: "POST",
          body: projectAtStart !== null ? { projectId: projectAtStart } : {},
          signal: controller.signal,
        });
        if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
        currentSession = created.session;
        const createdSession = currentSession;
        currentSessionIdRef.current = createdSession.id;
        setSessions((previous) =>
          sortSessions([
            createdSession,
            ...previous.filter((session) => session.id !== createdSession.id),
          ]),
        );
        setSnapshot({
          session: createdSession,
          messages: [],
          toolCalls: [],
          activeTurn: null,
          liveScreen: EMPTY_LIVE_SCREEN,
        });
        setCurrentSessionId(createdSession.id);
      }
      const sessionForSnapshot = currentSession;
      const sessionId = sessionForSnapshot.id;
      const response = await apiFetch<SendChatMessageResponse>(
        `/chat/sessions/${encodeURIComponent(sessionId)}/messages`,
        {
          method: "POST",
          body: { content },
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
      setSnapshot((previous) => {
        const base =
          previous && previous.session.id === sessionId
            ? previous
            : {
                session: sessionForSnapshot,
                messages: [],
                toolCalls: [],
                activeTurn: null,
                liveScreen: EMPTY_LIVE_SCREEN,
              };
        return {
          ...base,
          messages: mergeMessages(base.messages, [response.userMessage, response.assistantMessage]),
          activeTurn: base.activeTurn ?? response.activeTurn,
        };
      });
      setDraft("");
      void refreshSessionsForScope(projectAtStart, scopeAtStart, controller.signal);
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || scopeRef.current !== scopeAtStart) {
        return;
      }
      setError(toUiError(caught));
      if (
        caught instanceof ApiError &&
        (caught.code === "CONFLICT_CHAT_TURN_ACTIVE" || caught.code === "CONFLICT_CHAT_TOOL_CALL")
      ) {
        setSnapshotVersion((version) => version + 1);
        void refreshSessionsForScope(projectAtStart, scopeAtStart, controller.signal);
      }
    } finally {
      if (sendAbortRef.current === controller) {
        sendAbortRef.current = null;
        sendingRef.current = false;
        if (scopeRef.current === scopeAtStart) setSending(false);
      }
    }
  };

  const handleNewChat = async () => {
    if (creatingRef.current || sendingRef.current) return;
    const scopeAtStart = scopeRef.current;
    const projectAtStart = projectId;
    sessionsAbortRef.current?.abort();
    sessionsAbortRef.current = null;
    const controller = new AbortController();
    sendAbortRef.current?.abort();
    sendAbortRef.current = controller;
    creatingRef.current = true;
    setCreating(true);
    setError(null);
    try {
      const created = await apiFetch<{ session: ChatSessionDto }>("/chat/sessions", {
        method: "POST",
        body: projectAtStart !== null ? { projectId: projectAtStart } : {},
        signal: controller.signal,
      });
      if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
      const newSession = created.session;
      void stopLiveScreen();
      snapshotAbortRef.current?.abort();
      streamAbortRef.current?.abort();
      currentSessionIdRef.current = newSession.id;
      setSessions((previous) =>
        sortSessions([newSession, ...previous.filter((session) => session.id !== newSession.id)]),
      );
      setCurrentSessionId(newSession.id);
      setSnapshot({
        session: newSession,
        messages: [],
        toolCalls: [],
        activeTurn: null,
        liveScreen: EMPTY_LIVE_SCREEN,
      });
      setDraft("");
      setLoadingSnapshot(false);
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || scopeRef.current !== scopeAtStart) {
        return;
      }
      setError(toUiError(caught));
    } finally {
      if (sendAbortRef.current === controller) {
        sendAbortRef.current = null;
        creatingRef.current = false;
        if (scopeRef.current === scopeAtStart) setCreating(false);
      }
    }
  };

  const handleDeleteSession = async (id: string) => {
    if (id.length === 0 || sendingRef.current || creatingRef.current || mutatingRef.current) {
      return;
    }
    if (pendingDeleteSessionId !== id) {
      setPendingDeleteSessionId(id);
      setPendingDeleteMessageId(null);
      return;
    }
    const scopeAtStart = scopeRef.current;
    const controller = new AbortController();
    actionAbortRef.current = controller;
    mutatingRef.current = true;
    setMutating(true);
    setError(null);
    try {
      await apiFetch<{ deleted: boolean }>(`/chat/sessions/${encodeURIComponent(id)}`, {
        method: "DELETE",
        signal: controller.signal,
      });
      if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
      if (liveSessionRef.current === id) await stopLiveScreen();
      const remaining = sessions.filter((session) => session.id !== id);
      setSessions(remaining);
      setArchivedSessions((previous) => previous.filter((session) => session.id !== id));
      if (currentSessionIdRef.current === id) {
        snapshotAbortRef.current?.abort();
        streamAbortRef.current?.abort();
        const nextId = remaining[0]?.id ?? null;
        currentSessionIdRef.current = nextId;
        setCurrentSessionId(nextId);
        setSnapshot(null);
        setDraft("");
      }
      setPendingDeleteSessionId(null);
      setPendingDeleteMessageId(null);
      setArchivedSelection((selected) => (selected === id ? "" : selected));
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || scopeRef.current !== scopeAtStart) {
        return;
      }
      setPendingDeleteSessionId(null);
      setError(toUiError(caught));
    } finally {
      if (actionAbortRef.current === controller) {
        actionAbortRef.current = null;
        mutatingRef.current = false;
        if (scopeRef.current === scopeAtStart) setMutating(false);
      }
    }
  };

  const handleArchiveSession = async () => {
    const id = currentSessionIdRef.current;
    if (
      id === null ||
      activeTurn !== null ||
      sendingRef.current ||
      creatingRef.current ||
      mutatingRef.current
    ) {
      return;
    }
    const scopeAtStart = scopeRef.current;
    const controller = new AbortController();
    actionAbortRef.current = controller;
    mutatingRef.current = true;
    setMutating(true);
    setError(null);
    try {
      const archived = await apiFetch<{ session: ChatSessionDto }>(
        `/chat/sessions/${encodeURIComponent(id)}/archive`,
        { method: "POST", body: {}, signal: controller.signal },
      );
      if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
      void stopLiveScreen();
      const remaining = sessions.filter((session) => session.id !== id);
      setSessions(remaining);
      setArchivedSessions((previous) =>
        sortSessions([
          archived.session,
          ...previous.filter((session) => session.id !== archived.session.id),
        ]),
      );
      snapshotAbortRef.current?.abort();
      streamAbortRef.current?.abort();
      const nextId = remaining[0]?.id ?? null;
      currentSessionIdRef.current = nextId;
      setCurrentSessionId(nextId);
      setSnapshot(null);
      setDraft("");
      setPendingDeleteSessionId(null);
      setPendingDeleteMessageId(null);
      setArchivedSelection("");
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || scopeRef.current !== scopeAtStart) {
        return;
      }
      setError(toUiError(caught));
    } finally {
      if (actionAbortRef.current === controller) {
        actionAbortRef.current = null;
        mutatingRef.current = false;
        if (scopeRef.current === scopeAtStart) setMutating(false);
      }
    }
  };

  const handleRestoreSession = async () => {
    const id = archivedSelection;
    if (id.length === 0 || sendingRef.current || creatingRef.current || mutatingRef.current) {
      return;
    }
    const scopeAtStart = scopeRef.current;
    const controller = new AbortController();
    actionAbortRef.current = controller;
    mutatingRef.current = true;
    setMutating(true);
    setError(null);
    try {
      const restored = await apiFetch<{ session: ChatSessionDto }>(
        `/chat/sessions/${encodeURIComponent(id)}/restore`,
        { method: "POST", body: {}, signal: controller.signal },
      );
      if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
      void stopLiveScreen();
      snapshotAbortRef.current?.abort();
      streamAbortRef.current?.abort();
      setArchivedSessions((previous) => previous.filter((session) => session.id !== id));
      setSessions((previous) =>
        sortSessions([
          restored.session,
          ...previous.filter((session) => session.id !== restored.session.id),
        ]),
      );
      currentSessionIdRef.current = restored.session.id;
      setCurrentSessionId(restored.session.id);
      setSnapshot(null);
      setDraft("");
      setArchivedSelection("");
      setPendingDeleteSessionId(null);
      setPendingDeleteMessageId(null);
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || scopeRef.current !== scopeAtStart) {
        return;
      }
      setError(toUiError(caught));
    } finally {
      if (actionAbortRef.current === controller) {
        actionAbortRef.current = null;
        mutatingRef.current = false;
        if (scopeRef.current === scopeAtStart) setMutating(false);
      }
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    const sessionId = currentSessionIdRef.current;
    if (
      sessionId === null ||
      activeTurn !== null ||
      sendingRef.current ||
      creatingRef.current ||
      mutatingRef.current
    ) {
      return;
    }
    if (pendingDeleteMessageId !== messageId) {
      setPendingDeleteMessageId(messageId);
      setPendingDeleteSessionId(null);
      return;
    }
    const scopeAtStart = scopeRef.current;
    const controller = new AbortController();
    actionAbortRef.current = controller;
    mutatingRef.current = true;
    setMutating(true);
    setError(null);
    try {
      await apiFetch<{ deleted: boolean }>(
        `/chat/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}`,
        { method: "DELETE", signal: controller.signal },
      );
      if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
      setSnapshot((previous) =>
        previous && previous.session.id === sessionId
          ? {
              ...previous,
              messages: previous.messages.filter((message) => message.id !== messageId),
              toolCalls: previous.toolCalls.filter((call) => call.messageId !== messageId),
            }
          : previous,
      );
      setPendingDeleteMessageId(null);
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || scopeRef.current !== scopeAtStart) {
        return;
      }
      setPendingDeleteMessageId(null);
      setError(toUiError(caught));
    } finally {
      if (actionAbortRef.current === controller) {
        actionAbortRef.current = null;
        mutatingRef.current = false;
        if (scopeRef.current === scopeAtStart) setMutating(false);
      }
    }
  };

  const handleExportSession = async () => {
    const id = currentSessionIdRef.current;
    if (id === null || sendingRef.current || creatingRef.current || mutatingRef.current) {
      return;
    }
    const session =
      snapshot?.session.id === id ? snapshot.session : sessions.find((item) => item.id === id);
    if (!session) return;
    const scopeAtStart = scopeRef.current;
    const controller = new AbortController();
    actionAbortRef.current = controller;
    mutatingRef.current = true;
    setMutating(true);
    setError(null);
    try {
      const bundle = await apiFetch<ChatSessionExportBundle>(
        `/chat/sessions/${encodeURIComponent(id)}/export`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
      downloadChatBundle(chatExportFilename(session), bundle);
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || scopeRef.current !== scopeAtStart) {
        return;
      }
      setError(toUiError(caught));
    } finally {
      if (actionAbortRef.current === controller) {
        actionAbortRef.current = null;
        mutatingRef.current = false;
        if (scopeRef.current === scopeAtStart) setMutating(false);
      }
    }
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (sendingRef.current || creatingRef.current || mutatingRef.current) return;
    const scopeAtStart = scopeRef.current;
    const projectAtStart = projectId;
    const controller = new AbortController();
    actionAbortRef.current = controller;
    mutatingRef.current = true;
    setMutating(true);
    setError(null);
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        setError({ message: "Import file is not valid JSON." });
        return;
      }
      const imported = await apiFetch<{ session: ChatSessionDto }>("/chat/sessions/import", {
        method: "POST",
        body: {
          ...(projectAtStart !== null ? { projectId: projectAtStart } : {}),
          bundle: parsed,
        },
        signal: controller.signal,
      });
      if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
      snapshotAbortRef.current?.abort();
      streamAbortRef.current?.abort();
      currentSessionIdRef.current = imported.session.id;
      setCurrentSessionId(imported.session.id);
      setSessions((previous) =>
        sortSessions([
          imported.session,
          ...previous.filter((session) => session.id !== imported.session.id),
        ]),
      );
      setSnapshot(null);
      setDraft("");
      setArchivedSelection("");
      setPendingDeleteSessionId(null);
      setPendingDeleteMessageId(null);
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || scopeRef.current !== scopeAtStart) {
        return;
      }
      setError(toUiError(caught));
    } finally {
      if (actionAbortRef.current === controller) {
        actionAbortRef.current = null;
        mutatingRef.current = false;
        if (scopeRef.current === scopeAtStart) setMutating(false);
      }
    }
  };

  const handleDecision = async (toolCallId: string, decision: "approve" | "deny") => {
    if (currentSessionId === null || decidingRef.current !== null) return;
    const scopeAtStart = scopeRef.current;
    const projectAtStart = projectId;
    const sessionId = currentSessionId;
    const controller = new AbortController();
    actionAbortRef.current = controller;
    decidingRef.current = toolCallId;
    setDecidingId(toolCallId);
    setError(null);
    try {
      await apiFetch<ChatDecisionResponse>(
        `/chat/sessions/${encodeURIComponent(sessionId)}/tool-calls/${encodeURIComponent(toolCallId)}/decision`,
        {
          method: "POST",
          body: { decision },
          signal: controller.signal,
        },
      );
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || scopeRef.current !== scopeAtStart) {
        return;
      }
      setError(toUiError(caught));
      if (caught instanceof ApiError && caught.code === "CONFLICT_CHAT_TOOL_CALL") {
        setSnapshotVersion((version) => version + 1);
        void refreshSessionsForScope(projectAtStart, scopeAtStart, controller.signal);
      }
    } finally {
      if (actionAbortRef.current === controller) {
        actionAbortRef.current = null;
        if (decidingRef.current === toolCallId) decidingRef.current = null;
        if (scopeRef.current === scopeAtStart) setDecidingId(null);
      }
    }
  };

  const handleCancel = async () => {
    if (
      currentSessionId === null ||
      activeTurn === null ||
      cancellingRef.current ||
      cancelAbortRef.current !== null
    ) {
      return;
    }
    const scopeAtStart = scopeRef.current;
    const projectAtStart = projectId;
    const sessionId = currentSessionId;
    const controller = new AbortController();
    cancelAbortRef.current = controller;
    cancellingRef.current = true;
    setCancelling(true);
    setError(null);
    try {
      await apiFetch<ChatCancelResponse>(`/chat/sessions/${encodeURIComponent(sessionId)}/cancel`, {
        method: "POST",
        body: {},
        signal: controller.signal,
      });
      if (controller.signal.aborted || scopeRef.current !== scopeAtStart) return;
      setSnapshotVersion((version) => version + 1);
      void refreshSessionsForScope(projectAtStart, scopeAtStart, controller.signal);
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || scopeRef.current !== scopeAtStart) {
        return;
      }
      setError(toUiError(caught));
    } finally {
      if (cancelAbortRef.current === controller) {
        cancelAbortRef.current = null;
        cancellingRef.current = false;
        if (scopeRef.current === scopeAtStart) setCancelling(false);
      }
    }
  };

  const updateMinimized = (next: boolean) => {
    setMinimized(next);
    const storage = getSafeStorage();
    if (storage) saveChatMinimized(storage, next);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: commands run once per nonce, not when callbacks change
  useEffect(() => {
    if (!command || command.nonce === lastCommandNonceRef.current) return;
    lastCommandNonceRef.current = command.nonce;
    setOpen(true);
    updateMinimized(false);
    if (command.kind === "new") {
      if (openRef.current) {
        void handleNewChat();
      } else {
        pendingNewChatRef.current = true;
      }
    }
  }, [command]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: create a pending chat once the panel opens
  useEffect(() => {
    if (!open || !pendingNewChatRef.current) return;
    pendingNewChatRef.current = false;
    void handleNewChat();
  }, [open]);

  const toggleMinimized = () => {
    updateMinimized(!minimized);
  };

  const toggleLarge = () => {
    if (panelMode === "fullscreen") return;
    if (panelMode === "large") {
      setPanelMode("floating");
      return;
    }
    updateMinimized(false);
    setPanelMode("large");
  };

  const toggleFullscreen = () => {
    if (panelMode === "fullscreen") {
      setPanelMode(lastNonFullscreenModeRef.current);
      return;
    }
    lastNonFullscreenModeRef.current = panelMode === "large" ? "large" : "floating";
    updateMinimized(false);
    setPanelMode("fullscreen");
  };

  const closePanel = () => {
    setOpen(false);
    if (panelMode === "fullscreen") setPanelMode(lastNonFullscreenModeRef.current);
  };

  const handleResetPosition = () => {
    const vp = currentViewport();
    const next = defaultPanelPosition(vp);
    positionRef.current = next;
    setPosition(next);
    const storage = getSafeStorage();
    if (storage) saveChatPanelPosition(storage, next);
  };

  const handleHeaderPointerDown = (event: PointerEvent<HTMLFieldSetElement>) => {
    if (compact || panelMode !== "floating" || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button")) return;
    event.preventDefault();
    const vp = currentViewport();
    const origin = clampChatPanelPosition(positionRef.current, PANEL_SIZE, vp);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: origin.x,
      originY: origin.y,
    };
    setDragging(true);
  };

  const handleHeaderPointerMove = (event: PointerEvent<HTMLFieldSetElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const vp = currentViewport();
    const next = clampChatPanelPosition(
      {
        x: drag.originX + event.clientX - drag.startX,
        y: drag.originY + event.clientY - drag.startY,
      },
      PANEL_SIZE,
      vp,
    );
    positionRef.current = next;
    setPosition(next);
  };

  const finishDrag = (event: PointerEvent<HTMLFieldSetElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture can already be released by the browser.
    }
    const vp = currentViewport();
    const next = clampChatPanelPosition(positionRef.current, PANEL_SIZE, vp);
    positionRef.current = next;
    setPosition(next);
    const storage = getSafeStorage();
    if (storage) saveChatPanelPosition(storage, next);
  };

  const handleHeaderKeyDown = (event: ReactKeyboardEvent<HTMLFieldSetElement>) => {
    if (compact || panelMode !== "floating") return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button")) return;
    const step = event.shiftKey ? 32 : 8;
    let dx = 0;
    let dy = 0;
    if (event.key === "ArrowLeft") dx = -step;
    else if (event.key === "ArrowRight") dx = step;
    else if (event.key === "ArrowUp") dy = -step;
    else if (event.key === "ArrowDown") dy = step;
    else return;
    event.preventDefault();
    const vp = currentViewport();
    const next = clampChatPanelPosition(
      { x: positionRef.current.x + dx, y: positionRef.current.y + dy },
      PANEL_SIZE,
      vp,
    );
    positionRef.current = next;
    setPosition(next);
    const storage = getSafeStorage();
    if (storage) saveChatPanelPosition(storage, next);
  };

  const panelStyle = isFullscreen
    ? undefined
    : isLarge
      ? {
          left: largeRect.left,
          top: largeRect.top,
          width: largeRect.width,
          height: largeRect.height,
        }
      : compact
        ? minimized
          ? undefined
          : { height: compactExpandedHeight }
        : {
            left: clampedPosition.x,
            top: clampedPosition.y,
            width: PANEL_WIDTH,
            ...(minimized ? {} : { height: expandedHeight }),
          };

  const iconButtonClass = "eka-button eka-button-quiet h-8 w-8 min-h-0 shrink-0 p-0";
  const activeIconButtonClass = `${iconButtonClass} bg-accent-soft text-accent-strong hover:bg-accent-soft hover:text-accent-strong`;

  return (
    <>
      {!open ? (
        <button
          type="button"
          aria-label="Open AI agent chat"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className="fixed bottom-4 right-4 z-50 inline-flex h-12 items-center gap-2 rounded-full border border-accent-strong bg-accent px-4 text-sm font-medium text-accent-foreground shadow-[var(--eka-shadow-overlay)] transition-[transform,background-color] duration-150 ease-[var(--eka-ease)] hover:-translate-y-0.5 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--eka-focus)]"
        >
          <Icon name="message" size={16} />
          AI agent
        </button>
      ) : null}

      {open ? (
        <section
          role="dialog"
          aria-label="AI agent chat panel"
          aria-modal={isFullscreen ? true : undefined}
          className={
            isFullscreen
              ? "fixed inset-0 z-50 flex flex-col overflow-hidden bg-surface"
              : `fixed z-40 flex flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--eka-shadow-overlay)] ${
                  compact && !isLarge ? "inset-x-2 bottom-4" : ""
                }`
          }
          style={panelStyle}
        >
          <fieldset
            aria-label={
              compact || panelMode !== "floating"
                ? "Chat panel header"
                : "Move chat panel (use arrow keys)"
            }
            tabIndex={compact || panelMode !== "floating" ? undefined : 0}
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            onKeyDown={handleHeaderKeyDown}
            className={`m-0 flex min-w-0 touch-none select-none items-center justify-between gap-2 border-x-0 border-t-0 border-b border-line ${
              isFullscreen ? "px-4 py-3 sm:px-6" : "px-3 py-2"
            } ${compact || panelMode !== "floating" ? "" : dragging ? "cursor-grabbing" : "cursor-grab"}`}
          >
            <div
              className={`flex min-w-0 flex-1 items-center justify-between gap-2 ${
                isFullscreen ? "mx-auto max-w-[860px]" : ""
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-base font-medium leading-none text-ink">
                    AI agent
                  </h2>
                  <span className="eka-chip hidden sm:inline-flex">Local tools</span>
                </div>
                <p className="mt-1 truncate font-mono text-[11px] text-muted">{scopeLabel}</p>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {!compact && panelMode === "floating" ? (
                  <button
                    type="button"
                    aria-label="Reset chat panel position"
                    title="Reset position"
                    onClick={handleResetPosition}
                    className={iconButtonClass}
                  >
                    <Icon name="refresh" size={15} />
                  </button>
                ) : null}
                {!isFullscreen ? (
                  <button
                    type="button"
                    aria-label={isLarge ? "Restore chat panel size" : "Enlarge chat panel"}
                    title={isLarge ? "Restore size" : "Enlarge"}
                    aria-pressed={isLarge}
                    onClick={toggleLarge}
                    className={isLarge ? activeIconButtonClass : iconButtonClass}
                  >
                    <Icon name={isLarge ? "shrink" : "expand"} size={15} />
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label={isFullscreen ? "Exit fullscreen chat" : "Open chat fullscreen"}
                  title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                  aria-pressed={isFullscreen}
                  onClick={toggleFullscreen}
                  className={isFullscreen ? activeIconButtonClass : iconButtonClass}
                >
                  <Icon name={isFullscreen ? "fullscreen-exit" : "fullscreen"} size={15} />
                </button>
                {panelMode === "floating" ? (
                  <button
                    type="button"
                    aria-label={minimized ? "Expand chat panel" : "Minimize chat panel"}
                    title={minimized ? "Expand" : "Minimize"}
                    onClick={toggleMinimized}
                    className={iconButtonClass}
                  >
                    <Icon name={minimized ? "chevron-down" : "minus"} size={15} />
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label="Close chat panel"
                  title="Close"
                  onClick={closePanel}
                  className={iconButtonClass}
                >
                  <Icon name="x" size={16} />
                </button>
              </div>
            </div>
          </fieldset>

          {!minimized ? (
            <div
              className={`flex min-h-0 flex-1 flex-col ${
                isFullscreen ? "mx-auto w-full max-w-[860px]" : ""
              }`}
            >
              <div className="border-b border-line bg-canvas px-3 py-2 font-mono text-[11px] leading-relaxed text-muted">
                Approved tools run on this machine with your user permissions.
              </div>

              <div className="flex items-center gap-2 border-b border-line px-3 py-2">
                <select
                  aria-label="Chat history"
                  className="eka-select min-w-0 flex-1 text-xs"
                  value={currentSessionId ?? ""}
                  disabled={loadingSessions || sending || creating || sessions.length === 0}
                  onChange={(event) => handleSelectSession(event.target.value)}
                >
                  {sessions.length === 0 ? <option value="">No chats yet</option> : null}
                  {sessions.length > 0 && currentSessionId === null ? (
                    <option value="" disabled>
                      Select chat
                    </option>
                  ) : null}
                  {sessions.map((session) => (
                    <option key={session.id} value={session.id}>
                      {session.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={creating || sending}
                  onClick={() => void handleNewChat()}
                  className="eka-button eka-button-secondary px-2.5 py-1.5 text-xs"
                >
                  {creating ? "Creating…" : "New chat"}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
                <button
                  type="button"
                  disabled={
                    currentSessionId === null ||
                    activeTurn !== null ||
                    sending ||
                    creating ||
                    mutating
                  }
                  onClick={() => void handleArchiveSession()}
                  className="eka-button eka-button-secondary px-2.5 py-1.5 text-xs"
                >
                  Archive
                </button>
                <button
                  type="button"
                  disabled={
                    currentSessionId === null ||
                    activeTurn !== null ||
                    sending ||
                    creating ||
                    mutating
                  }
                  onClick={() =>
                    currentSessionId !== null
                      ? void handleDeleteSession(currentSessionId)
                      : undefined
                  }
                  className="eka-button eka-button-secondary px-2.5 py-1.5 text-xs"
                >
                  {pendingDeleteSessionId === currentSessionId ? "Confirm delete" : "Delete chat"}
                </button>
                <button
                  type="button"
                  disabled={
                    currentSessionId === null || sending || creating || mutating || loadingSnapshot
                  }
                  onClick={() => void handleExportSession()}
                  className="eka-button eka-button-secondary px-2.5 py-1.5 text-xs"
                >
                  Export
                </button>
                <label className="eka-button eka-button-secondary cursor-pointer px-2.5 py-1.5 text-xs">
                  Import
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(event) => void handleImportFile(event)}
                  />
                </label>
                <div className="ml-auto flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!canStartLive}
                    title={liveDisabledReason ?? "Share a browser tab with chat"}
                    aria-describedby={liveDisabledReason ? "live-screen-reason" : undefined}
                    onClick={() => void handleStartLiveScreen()}
                    className="eka-button eka-button-secondary px-2.5 py-1.5 text-xs"
                  >
                    <Icon name="screen" size={14} />
                    {liveState === "live"
                      ? "Live screen active"
                      : liveState === "requesting"
                        ? "Starting…"
                        : "Live screen"}
                  </button>
                  <button
                    type="button"
                    aria-expanded={liveInfoOpen}
                    aria-controls="live-screen-info"
                    title="Live screen information"
                    onClick={() => setLiveInfoOpen((open) => !open)}
                    className="eka-button eka-button-secondary px-2 py-1.5 text-xs"
                  >
                    Info
                  </button>
                </div>
                {liveDisabledReason ? (
                  <span
                    id="live-screen-reason"
                    className="basis-full text-[11px] leading-relaxed text-muted"
                  >
                    {liveDisabledReason}
                  </span>
                ) : null}
                {capability.frameAvailable ? (
                  <span className="basis-full text-[11px] leading-relaxed text-muted">
                    A recent tab frame is ready for the next message.
                  </span>
                ) : null}
                {liveState === "error" && liveMessage && !liveActive ? (
                  <span
                    role="status"
                    className="basis-full text-[11px] leading-relaxed text-status-danger-text"
                  >
                    {liveMessage}
                  </span>
                ) : null}
              </div>

              {liveInfoOpen ? (
                <section
                  id="live-screen-info"
                  role="dialog"
                  aria-label="Live screen information"
                  className="space-y-2 border-b border-line bg-canvas px-3 py-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-ink">Share a browser tab</h3>
                    <button
                      type="button"
                      aria-label="Close live screen information"
                      onClick={() => setLiveInfoOpen(false)}
                      className="eka-icon-button"
                    >
                      <Icon name="x" size={14} />
                    </button>
                  </div>
                  <p className="leading-relaxed text-muted">
                    Choose one browser tab. Frames are captured about every 1.5 seconds and are sent
                    only with your next chat request to the selected AI provider. Frames stay in
                    memory for up to 10 seconds, are never saved, logged, audited or exported, and
                    are cleared when you stop or leave the chat.
                  </p>
                  <p className="leading-relaxed text-muted">
                    Live screen works only with browser tabs, not windows or entire screens.
                  </p>
                  <div>
                    <p className="mb-1 font-medium text-ink">
                      Models with recognized vision support
                    </p>
                    <ul className="space-y-1 leading-relaxed text-muted">
                      {VISION_FAMILY_GUIDANCE.map((entry) => (
                        <li key={entry.family}>
                          <span className="font-medium text-ink">{entry.family}:</span>{" "}
                          {entry.models}
                        </li>
                      ))}
                    </ul>
                  </div>
                </section>
              ) : null}

              {archivedSessions.length > 0 ? (
                <div className="flex items-center gap-2 border-b border-line px-3 py-2">
                  <select
                    aria-label="Archived chats"
                    className="eka-select min-w-0 flex-1 text-xs"
                    value={archivedSelection}
                    disabled={mutating || sending || creating}
                    onChange={(event) => setArchivedSelection(event.target.value)}
                  >
                    <option value="">Archived chats ({archivedSessions.length})</option>
                    {archivedSessions.map((session) => (
                      <option key={session.id} value={session.id}>
                        {session.title}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!archivedSelection || mutating || sending || creating}
                    onClick={() => void handleRestoreSession()}
                    className="eka-button eka-button-secondary px-2.5 py-1.5 text-xs"
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    disabled={!archivedSelection || mutating || sending || creating}
                    onClick={() =>
                      archivedSelection.length > 0
                        ? void handleDeleteSession(archivedSelection)
                        : undefined
                    }
                    className="eka-button eka-button-secondary px-2.5 py-1.5 text-xs"
                  >
                    {pendingDeleteSessionId === archivedSelection ? "Confirm delete" : "Delete"}
                  </button>
                </div>
              ) : null}

              {error ? (
                <div
                  role="alert"
                  className="border-b border-status-danger-border bg-status-danger-bg px-3 py-2 text-xs leading-relaxed text-status-danger-text"
                >
                  <p className="font-semibold">{error.message}</p>
                  {error.remediation ? <p className="mt-0.5">{error.remediation}</p> : null}
                  <p className="mt-0.5">
                    {isSettingsAuthError(error)
                      ? "Update model settings and retry."
                      : "Fix the issue and retry."}
                  </p>
                  {isSettingsAuthError(error) && onOpenSettings ? (
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="eka-button eka-button-secondary mt-1.5 px-2.5 py-1 text-xs"
                    >
                      Open Settings
                    </button>
                  ) : null}
                </div>
              ) : null}

              <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
                {loadingSessions ? (
                  <p className="text-center text-xs text-muted">Loading chats…</p>
                ) : null}
                {loadingSnapshot && snapshot === null ? (
                  <p className="text-center text-xs text-muted">Loading conversation…</p>
                ) : null}
                {!loadingSessions && !loadingSnapshot && snapshot === null ? (
                  <p className="rounded-xl border border-dashed border-line bg-canvas px-3 py-6 text-center text-xs text-muted">
                    No chats yet. Send a message to begin.
                  </p>
                ) : null}
                {snapshot &&
                snapshot.messages.length === 0 &&
                snapshot.activeTurn === null &&
                !loadingSnapshot ? (
                  <p className="rounded-xl border border-dashed border-line bg-canvas px-3 py-6 text-center text-xs text-muted">
                    Start a new conversation with your local AI agent.
                  </p>
                ) : null}

                {snapshot?.messages.map((message) => {
                  const currentActive =
                    snapshot.activeTurn?.messageId === message.id ? snapshot.activeTurn : null;
                  const toolCalls = snapshot.toolCalls.filter(
                    (call) => call.messageId === message.id,
                  );

                  if (message.role === "user") {
                    return (
                      <div
                        key={message.id}
                        className="group relative flex flex-col items-end gap-1"
                      >
                        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-ink px-3 py-2 text-sm leading-relaxed text-canvas">
                          {message.content}
                        </div>
                        <button
                          type="button"
                          disabled={activeTurn !== null || sending || creating || mutating}
                          onClick={() => void handleDeleteMessage(message.id)}
                          className={`eka-button eka-button-quiet px-2 py-0.5 text-[11px] transition-opacity sm:absolute sm:-bottom-7 sm:right-0 sm:z-10 sm:bg-surface ${
                            pendingDeleteMessageId === message.id
                              ? "opacity-100"
                              : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                          }`}
                        >
                          {pendingDeleteMessageId === message.id
                            ? "Confirm delete"
                            : "Delete message"}
                        </button>
                      </div>
                    );
                  }

                  const content =
                    currentActive && currentActive.text.length > 0
                      ? currentActive.text
                      : message.content;
                  const thinking =
                    currentActive && currentActive.thinking.length > 0
                      ? currentActive.thinking
                      : (message.thinking ?? "");
                  const bubbleClass =
                    message.status === "error"
                      ? "border-status-danger-border bg-status-danger-bg text-status-danger-text"
                      : message.status === "cancelled"
                        ? "border-line bg-canvas text-muted"
                        : "border-line bg-canvas text-ink";

                  return (
                    <article key={message.id} className="group relative space-y-2">
                      <div className="flex justify-end sm:absolute sm:-top-7 sm:right-0 sm:z-10">
                        <button
                          type="button"
                          disabled={activeTurn !== null || sending || creating || mutating}
                          onClick={() => void handleDeleteMessage(message.id)}
                          className={`eka-button eka-button-quiet px-2 py-0.5 text-[11px] transition-opacity sm:bg-surface ${
                            pendingDeleteMessageId === message.id
                              ? "opacity-100"
                              : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                          }`}
                        >
                          {pendingDeleteMessageId === message.id
                            ? "Confirm delete"
                            : "Delete message"}
                        </button>
                      </div>
                      {content.length > 0 ? (
                        <div
                          className={`whitespace-pre-wrap break-words rounded-xl rounded-bl-sm border px-3 py-2 text-sm leading-relaxed ${bubbleClass}`}
                        >
                          {content}
                        </div>
                      ) : currentActive ? (
                        <div className="rounded-xl rounded-bl-sm border border-line bg-canvas px-3 py-2 text-sm text-muted">
                          …
                        </div>
                      ) : message.status === "cancelled" ? (
                        <div className="rounded-xl rounded-bl-sm border border-line bg-canvas px-3 py-2 text-sm text-muted">
                          Cancelled before a response was produced.
                        </div>
                      ) : null}

                      {thinking.length > 0 || currentActive ? (
                        <details className="rounded-lg border border-line bg-canvas/70 px-2.5 py-2">
                          <summary className="cursor-pointer font-mono text-[11px] font-semibold text-muted">
                            Thinking / Activity
                          </summary>
                          <div className="mt-2 space-y-1.5">
                            {currentActive ? (
                              <p className="font-mono text-[11px] text-accent-strong">
                                {activityLabel(currentActive, snapshot.toolCalls)}
                              </p>
                            ) : null}
                            {thinking.length > 0 ? (
                              <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted">
                                {thinking}
                              </p>
                            ) : null}
                          </div>
                        </details>
                      ) : null}

                      {toolCalls.length > 0 ? (
                        <div className="space-y-2">
                          {toolCalls.map((call) => {
                            const isPending =
                              call.decision === "pending" && call.status === "pending";
                            const description = describeChatToolCall(call.toolName, call.input);
                            return (
                              <div
                                key={call.id}
                                className="eka-tool-transition rounded-lg border border-line bg-surface p-2.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span className="font-mono text-[11px] font-semibold text-ink">
                                      {description.title}
                                    </span>
                                    {call.scope === "outside_project" ? (
                                      <span className="eka-chip border-status-warn-border bg-status-warn-bg text-status-warn-text">
                                        Outside project
                                      </span>
                                    ) : null}
                                  </div>
                                  <span
                                    className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${toolStatusClass(call)}`}
                                  >
                                    {toolStatusLabel(call)}
                                  </span>
                                </div>
                                {description.summary.length > 0 ? (
                                  <div className="mt-1.5 break-words font-mono text-[11px] leading-relaxed text-muted">
                                    {description.summary}
                                  </div>
                                ) : null}
                                {call.riskWarning ? (
                                  <p className="mt-1.5 text-[11px] leading-relaxed text-status-warn-text">
                                    {call.riskWarning}
                                  </p>
                                ) : null}
                                {isPending ? (
                                  <div className="mt-2 flex flex-wrap gap-1.5">
                                    <button
                                      type="button"
                                      disabled={decidingId !== null}
                                      onClick={() => void handleDecision(call.id, "approve")}
                                      className="eka-button eka-button-primary px-2.5 py-1.5 text-xs"
                                    >
                                      {decidingId === call.id ? "Working…" : "Approve"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={decidingId !== null}
                                      onClick={() => void handleDecision(call.id, "deny")}
                                      className="eka-button eka-button-secondary px-2.5 py-1.5 text-xs"
                                    >
                                      {decidingId === call.id ? "Working…" : "Deny"}
                                    </button>
                                  </div>
                                ) : null}
                                {call.errorText ? (
                                  <p
                                    className={`mt-2 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed ${
                                      call.status === "denied" || call.status === "failed"
                                        ? "text-status-danger-text"
                                        : "text-muted"
                                    }`}
                                  >
                                    {call.errorText}
                                  </p>
                                ) : null}
                                {call.resultText ? (
                                  <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-canvas px-2 py-1.5 font-mono text-[11px] leading-relaxed text-ink">
                                    {call.resultText}
                                  </pre>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>

              {liveActive ? (
                <div className="eka-tool-transition border-t border-line bg-canvas px-3 py-2.5">
                  <div className="flex items-start gap-2.5">
                    {livePreview ? (
                      <img
                        src={livePreview}
                        alt="Latest shared tab frame"
                        className="h-12 w-20 rounded-lg border border-line object-cover"
                      />
                    ) : (
                      <div className="flex h-12 w-20 items-center justify-center rounded-lg border border-line bg-panel text-muted">
                        <Icon name="screen" size={16} />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="eka-live-pulse inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-status-danger-text">
                          <span className="h-1.5 w-1.5 rounded-full bg-current" />
                          LIVE
                        </span>
                        {snapshot?.liveScreen.frameAvailable ? (
                          <span className="text-[11px] text-muted">Frame cached</span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-muted">
                        The selected AI provider receives fresh tab frames. Frames are not saved by
                        ekatools.
                      </p>
                      {liveState === "error" && liveMessage ? (
                        <p
                          role="status"
                          className="mt-1.5 rounded-lg border border-status-danger-border bg-status-danger-bg px-2 py-1.5 text-[11px] leading-relaxed text-status-danger-text"
                        >
                          {liveMessage}
                        </p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleStopLiveScreen()}
                      className="eka-button eka-button-secondary px-2.5 py-1.5 text-xs"
                    >
                      <Icon name="stop" size={12} />
                      Stop
                    </button>
                  </div>
                </div>
              ) : null}

              <form
                className="border-t border-line p-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSend();
                }}
              >
                <textarea
                  aria-label="Message"
                  className={`eka-textarea resize-none text-sm ${
                    isLarge || isFullscreen ? "min-h-[5.25rem]" : "min-h-[4.5rem]"
                  }`}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void handleSend();
                    }
                  }}
                  placeholder="Ask the agent to explain or change something…"
                  disabled={creating || sending}
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-muted">
                    Enter to send · Shift+Enter for newline
                  </span>
                  <div className="flex items-center gap-1.5">
                    {activeTurn !== null ? (
                      <button
                        type="button"
                        disabled={cancelling}
                        onClick={() => void handleCancel()}
                        className="eka-button eka-button-secondary px-2.5 py-1.5 text-xs"
                      >
                        {cancelling ? "Stopping…" : "Stop"}
                      </button>
                    ) : null}
                    <button
                      type="submit"
                      disabled={!canSend}
                      className="eka-button eka-button-primary px-3 py-1.5 text-xs"
                    >
                      {sending ? "Sending…" : "Send"}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
