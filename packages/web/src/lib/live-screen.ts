import {
  type ChatLiveScreenCapability,
  detectModelVisionSupport,
  resolveVisionCapability,
  type VisionOverride,
} from "@ekatools/shared";

export const LIVE_FRAME_MAX_EDGE = 1280;
export const LIVE_FRAME_MAX_BYTES = 512 * 1024;
export const LIVE_FRAME_INITIAL_QUALITY = 0.65;
export const LIVE_CAPTURE_INTERVAL_MS = 1500;

export type LiveScreenState = "idle" | "requesting" | "live" | "stopped" | "error";

export interface LiveScreenCaptureHandle {
  stop(): Promise<void>;
  isActive(): boolean;
}

export interface LiveScreenCaptureDeps {
  getDisplayMedia: (constraints: DisplayMediaStreamOptions) => Promise<MediaStream>;
  createVideo: () => HTMLVideoElement;
  createCanvas: () => HTMLCanvasElement;
  uploadFrame: (blob: Blob) => Promise<void>;
  clearFrames: () => Promise<void>;
  onState: (state: LiveScreenState, message?: string) => void;
  onPreview: (url: string | null, blob: Blob | null) => void;
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  isDocumentHidden?: () => boolean;
  intervalMs?: number;
}

export function liveScreenDisabledReason(
  capability: ChatLiveScreenCapability,
  hasCaptureApi: boolean,
): string | null {
  if (!hasCaptureApi) {
    return "This browser does not expose browser-tab screen capture.";
  }
  if (capability.override === "disabled" || capability.reason === "override_disabled") {
    return "Live screen is disabled in project settings.";
  }
  if (capability.reason === "unresolved_model" || capability.model === null) {
    return "Choose an executor model to enable live screen.";
  }
  if (!capability.supported || capability.reason === "unsupported_model") {
    return "The selected chat model does not accept image input.";
  }
  return null;
}

export function visionOverrideSummary(
  model: string | null,
  override: VisionOverride,
): { supported: boolean; reason: string; warning: string | null } {
  const resolved = resolveVisionCapability({ model, override });
  const detected = model ? detectModelVisionSupport(model) : false;
  let warning: string | null = null;
  if (override === "disabled" || resolved.reason === "override_disabled") {
    warning = "Live screen is disabled for this project.";
  } else if (resolved.reason === "unresolved_model" || !model) {
    warning = "Choose an executor model to enable live screen.";
  } else if (override === "enabled" && !detected) {
    warning =
      "This model is not recognized as vision-capable. Frames will be sent, but the provider may reject them.";
  } else if (!resolved.supported) {
    warning = "This model does not appear to accept image input.";
  }
  return { supported: resolved.supported, reason: resolved.reason, warning };
}

export function visionOverridePatch(override: VisionOverride): {
  liveScreen: { visionOverride: VisionOverride };
} {
  return { liveScreen: { visionOverride: override } };
}

export function chooseLiveFrameSize(
  width: number,
  height: number,
  maxEdge = LIVE_FRAME_MAX_EDGE,
): { width: number; height: number } {
  const safeWidth = Number.isFinite(width) && width >= 1 ? Math.floor(width) : 1;
  const safeHeight = Number.isFinite(height) && height >= 1 ? Math.floor(height) : 1;
  const safeMax = Number.isFinite(maxEdge) && maxEdge >= 1 ? Math.floor(maxEdge) : 1;
  if (safeWidth <= safeMax && safeHeight <= safeMax) {
    return { width: safeWidth, height: safeHeight };
  }
  const scale = Math.min(safeMax / safeWidth, safeMax / safeHeight);
  return {
    width: Math.min(safeMax, Math.max(1, Math.round(safeWidth * scale))),
    height: Math.min(safeMax, Math.max(1, Math.round(safeHeight * scale))),
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  return "Unknown error";
}

function startErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "NotAllowedError") return "Screen sharing permission was denied.";
    if (error.name === "NotFoundError" || error.name === "AbortError") {
      return "No browser tab was selected to share.";
    }
  }
  return `Live screen capture could not start: ${errorMessage(error)}`;
}

function stopAllTracks(stream: MediaStream): void {
  try {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Keep stopping the remaining tracks.
      }
    }
  } catch {
    // The stream may already be released by the browser.
  }
}

function videoTracks(stream: MediaStream): MediaStreamTrack[] {
  try {
    const tracks = typeof stream.getVideoTracks === "function" ? stream.getVideoTracks() : [];
    if (tracks.length > 0) return tracks;
  } catch {
    // Fall back to all tracks below.
  }
  try {
    return stream.getTracks();
  } catch {
    return [];
  }
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

async function captureFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
): Promise<Blob | null> {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    sourceWidth < 1 ||
    sourceHeight < 1
  ) {
    return null;
  }
  const context = canvas.getContext("2d");
  if (!context) return null;
  const base = chooseLiveFrameSize(sourceWidth, sourceHeight);
  const attempts = [
    { width: base.width, height: base.height, quality: LIVE_FRAME_INITIAL_QUALITY },
    {
      width: Math.max(1, Math.round(base.width * 0.75)),
      height: Math.max(1, Math.round(base.height * 0.75)),
      quality: 0.5,
    },
    {
      width: Math.max(1, Math.round(base.width * 0.5)),
      height: Math.max(1, Math.round(base.height * 0.5)),
      quality: 0.4,
    },
  ];
  for (const attempt of attempts) {
    canvas.width = attempt.width;
    canvas.height = attempt.height;
    context.drawImage(video, 0, 0, attempt.width, attempt.height);
    const blob = await canvasToBlob(canvas, "image/jpeg", attempt.quality);
    if (!blob) return null;
    if (blob.size <= LIVE_FRAME_MAX_BYTES) return blob;
  }
  return null;
}

export async function startLiveScreenCapture(
  deps: LiveScreenCaptureDeps,
): Promise<LiveScreenCaptureHandle> {
  let state: LiveScreenState = "idle";
  const setState = (next: LiveScreenState, message?: string): void => {
    state = next;
    deps.onState(next, message);
  };

  setState("requesting");
  let stream: MediaStream;
  try {
    stream = await deps.getDisplayMedia({
      video: { displaySurface: "browser" },
      audio: false,
    } as DisplayMediaStreamOptions);
  } catch (error) {
    const message = startErrorMessage(error);
    setState("error", message);
    throw new Error(message);
  }

  const track = videoTracks(stream)[0];
  let displaySurface: string | undefined;
  try {
    displaySurface = track?.getSettings?.().displaySurface;
  } catch {
    displaySurface = undefined;
  }
  if (displaySurface !== "browser") {
    stopAllTracks(stream);
    const message =
      "Only browser tab sharing is supported for live screen. Choose a browser tab and try again.";
    setState("error", message);
    throw new Error(message);
  }

  const video = deps.createVideo();
  video.muted = true;
  video.playsInline = true;
  video.hidden = true;
  video.srcObject = stream;
  try {
    const playResult = video.play?.();
    if (playResult && typeof playResult.then === "function") {
      await playResult.catch(() => undefined);
    }
  } catch {
    // Muted playback failures are surfaced as missing frames on the next tick.
  }
  const canvas = deps.createCanvas();

  let active = true;
  let uploading = false;
  let previewUrl: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopPromise: Promise<void> | null = null;
  const endedTracks = videoTracks(stream);

  const revokeUrl = (url: string): void => {
    try {
      const revoke = deps.revokeObjectURL ?? ((value: string) => URL.revokeObjectURL(value));
      revoke(url);
    } catch {
      // Revocation is best effort.
    }
  };

  const showPreview = (blob: Blob): void => {
    try {
      const create = deps.createObjectURL ?? ((value: Blob) => URL.createObjectURL(value));
      const url = create(blob);
      const previous = previewUrl;
      previewUrl = url;
      deps.onPreview(url, blob);
      if (previous && previous !== url) revokeUrl(previous);
    } catch {
      // Preview failures must not stop frame uploads.
    }
  };

  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;
    active = false;
    if (timer !== null) {
      deps.clearInterval(timer);
      timer = null;
    }
    for (const endedTrack of endedTracks) {
      try {
        endedTrack.removeEventListener?.("ended", handleEnded);
      } catch {
        // Listener cleanup is best effort.
      }
    }
    stopAllTracks(stream);
    try {
      video.srcObject = null;
    } catch {
      // Ignore detached video elements.
    }
    if (previewUrl) {
      revokeUrl(previewUrl);
      previewUrl = null;
    }
    try {
      deps.onPreview(null, null);
    } catch {
      // Ignore preview listener failures during cleanup.
    }
    stopPromise = (async () => {
      try {
        await deps.clearFrames();
      } catch {
        // Clearing is idempotent on the server; capture still stops locally.
      } finally {
        setState("stopped");
      }
    })();
    return stopPromise;
  };

  const handleEnded = (): void => {
    void stop();
  };

  for (const endedTrack of endedTracks) {
    try {
      endedTrack.addEventListener?.("ended", handleEnded);
    } catch {
      // Some tracks may not support listeners.
    }
  }

  const tick = async (): Promise<void> => {
    if (!active || uploading || deps.isDocumentHidden?.() === true) return;
    uploading = true;
    try {
      const blob = await captureFrame(video, canvas);
      if (!blob || !active) return;
      await deps.uploadFrame(blob);
      if (!active) return;
      showPreview(blob);
      if (state === "error") setState("live");
    } catch (error) {
      if (active && state !== "error") {
        setState("error", `Live screen frame upload failed: ${errorMessage(error)}`);
      }
    } finally {
      uploading = false;
    }
  };

  timer = deps.setInterval(() => {
    void tick();
  }, deps.intervalMs ?? LIVE_CAPTURE_INTERVAL_MS);
  setState("live");

  return {
    stop,
    isActive: () => active,
  };
}
