import { afterEach, describe, expect, it } from "vitest";
import { clearLiveFrame, setSessionToken, uploadLiveFrame } from "../src/lib/api";
import {
  chooseLiveFrameSize,
  LIVE_CAPTURE_INTERVAL_MS,
  LIVE_FRAME_MAX_BYTES,
  type LiveScreenCaptureDeps,
  type LiveScreenState,
  startLiveScreenCapture,
} from "../src/lib/live-screen";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  setSessionToken(null);
  Reflect.deleteProperty(globalThis, "document");
  Reflect.deleteProperty(globalThis, "URL");
});

interface FakeTrack {
  kind: string;
  stopped: boolean;
  settings: { displaySurface?: string };
  getSettings(): { displaySurface?: string };
  stop(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  emitEnded(): void;
  listenerCount(): number;
}

function fakeTrack(surface: string | undefined = "browser"): FakeTrack {
  const listeners = new Map<string, Set<() => void>>();
  return {
    kind: "video",
    stopped: false,
    settings: surface === undefined ? {} : { displaySurface: surface },
    getSettings() {
      return this.settings;
    },
    stop() {
      this.stopped = true;
    },
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    emitEnded() {
      for (const listener of listeners.get("ended") ?? []) listener();
    },
    listenerCount() {
      return listeners.get("ended")?.size ?? 0;
    },
  };
}

function fakeStream(track: FakeTrack): MediaStream {
  return {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
}

function fakeVideo(width = 1920, height = 1080): HTMLVideoElement {
  return {
    videoWidth: width,
    videoHeight: height,
    muted: false,
    playsInline: false,
    hidden: false,
    srcObject: null,
    play: async () => undefined,
  } as unknown as HTMLVideoElement;
}

function fakeCanvas(blobSizes: number[]) {
  let call = 0;
  const qualities: number[] = [];
  const dimensions: Array<{ width: number; height: number }> = [];
  const drawCalls: unknown[][] = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext() {
      return {
        drawImage(...args: unknown[]) {
          drawCalls.push(args);
        },
      };
    },
    toBlob(
      this: HTMLCanvasElement,
      callback: (blob: Blob | null) => void,
      type?: string,
      quality?: number,
    ) {
      qualities.push(quality ?? 0);
      dimensions.push({ width: this.width, height: this.height });
      const size = blobSizes[Math.min(call, blobSizes.length - 1)] ?? 1024;
      call += 1;
      callback(new Blob([new Uint8Array(size)], { type: type ?? "image/jpeg" }));
    },
  } as unknown as HTMLCanvasElement;
  return { canvas, qualities, dimensions, drawCalls };
}

function fakeTimers() {
  let callback: (() => void) | null = null;
  let delay = -1;
  let cleared = 0;
  const setInterval = ((fn: () => void, ms?: number) => {
    callback = fn;
    delay = ms ?? 0;
    return 1;
  }) as unknown as typeof globalThis.setInterval;
  const clearInterval = (() => {
    cleared += 1;
  }) as unknown as typeof globalThis.clearInterval;
  return {
    setInterval,
    clearInterval,
    tick() {
      callback?.();
    },
    delay: () => delay,
    cleared: () => cleared,
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

function makeDeps(overrides: Partial<LiveScreenCaptureDeps> = {}) {
  const track = fakeTrack();
  const stream = fakeStream(track);
  const video = fakeVideo();
  const canvas = fakeCanvas([1024]);
  const timers = fakeTimers();
  const states: Array<{ state: LiveScreenState; message?: string }> = [];
  const previews: Array<{ url: string | null; blob: Blob | null }> = [];
  let uploads = 0;
  const deps: LiveScreenCaptureDeps = {
    getDisplayMedia: async () => stream,
    createVideo: () => video,
    createCanvas: () => canvas.canvas,
    uploadFrame: async () => {
      uploads += 1;
    },
    clearFrames: async () => undefined,
    onState: (state, message) => {
      states.push({ state, ...(message !== undefined ? { message } : {}) });
    },
    onPreview: (url, blob) => {
      previews.push({ url, blob });
    },
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    createObjectURL: () => "blob:live-1",
    revokeObjectURL: () => undefined,
    ...overrides,
  };
  return {
    deps,
    track,
    stream,
    video,
    canvas,
    timers,
    states,
    previews,
    uploads: () => uploads,
  };
}

describe("chooseLiveFrameSize", () => {
  it("preserves aspect ratio, never upscales, and returns positive integers", () => {
    expect(chooseLiveFrameSize(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(chooseLiveFrameSize(1080, 1920)).toEqual({ width: 720, height: 1280 });
    expect(chooseLiveFrameSize(640, 480)).toEqual({ width: 640, height: 480 });
    expect(chooseLiveFrameSize(1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(chooseLiveFrameSize(3000, 100)).toEqual({ width: 1280, height: 43 });
    expect(chooseLiveFrameSize(0, 0)).toEqual({ width: 1, height: 1 });
    expect(chooseLiveFrameSize(1920, 1080, 640)).toEqual({ width: 640, height: 360 });
  });
});

describe("startLiveScreenCapture", () => {
  it("requests browser-tab video only and reports live state", async () => {
    const fixture = makeDeps();
    let constraints: DisplayMediaStreamOptions | undefined;
    const handle = await startLiveScreenCapture({
      ...fixture.deps,
      getDisplayMedia: async (input) => {
        constraints = input;
        return fixture.stream;
      },
    });
    expect(constraints).toEqual({ video: { displaySurface: "browser" }, audio: false });
    expect(fixture.states.map((entry) => entry.state)).toEqual(["requesting", "live"]);
    expect(fixture.video.hidden).toBe(true);
    expect(fixture.video.muted).toBe(true);
    expect(fixture.video.srcObject).toBe(fixture.stream);
    expect(fixture.timers.delay()).toBe(LIVE_CAPTURE_INTERVAL_MS);
    expect(handle.isActive()).toBe(true);
    await handle.stop();
  });

  it("rejects denied permission with an error state and never uploads", async () => {
    const fixture = makeDeps();
    const denied = new Error("denied");
    denied.name = "NotAllowedError";
    await expect(
      startLiveScreenCapture({
        ...fixture.deps,
        getDisplayMedia: async () => {
          throw denied;
        },
      }),
    ).rejects.toThrow(/permission was denied/i);
    expect(fixture.states.at(-1)?.state).toBe("error");
    expect(fixture.uploads()).toBe(0);
  });

  it("stops tracks and rejects monitor or window surfaces", async () => {
    const fixture = makeDeps();
    const monitorTrack = fakeTrack("monitor");
    await expect(
      startLiveScreenCapture({
        ...fixture.deps,
        getDisplayMedia: async () => fakeStream(monitorTrack),
      }),
    ).rejects.toThrow(/browser tab/i);
    expect(monitorTrack.stopped).toBe(true);
    expect(fixture.states.at(-1)?.state).toBe("error");
    expect(fixture.uploads()).toBe(0);
  });

  it("uploads JPEG frames on ticks and emits previews", async () => {
    const fixture = makeDeps();
    const handle = await startLiveScreenCapture(fixture.deps);
    expect(fixture.uploads()).toBe(0);
    fixture.timers.tick();
    await flush();
    expect(fixture.uploads()).toBe(1);
    expect(fixture.canvas.qualities).toEqual([0.65]);
    expect(fixture.canvas.dimensions).toEqual([{ width: 1280, height: 720 }]);
    expect(fixture.canvas.drawCalls).toHaveLength(1);
    expect(fixture.previews).toHaveLength(1);
    expect(fixture.previews[0]?.url).toBe("blob:live-1");
    expect(fixture.previews[0]?.blob).toBeInstanceOf(Blob);
    expect(fixture.previews[0]?.blob?.type).toBe("image/jpeg");
    await handle.stop();
  });

  it("skips ticks while the document is hidden", async () => {
    let hidden = true;
    const fixture = makeDeps({ isDocumentHidden: () => hidden });
    const handle = await startLiveScreenCapture(fixture.deps);
    fixture.timers.tick();
    await flush();
    expect(fixture.uploads()).toBe(0);
    hidden = false;
    fixture.timers.tick();
    await flush();
    expect(fixture.uploads()).toBe(1);
    await handle.stop();
  });

  it("does not overlap uploads when ticks occur during a pending upload", async () => {
    const resolvers: Array<() => void> = [];
    const fixture = makeDeps();
    let calls = 0;
    const deps: LiveScreenCaptureDeps = {
      ...fixture.deps,
      uploadFrame: async () => {
        calls += 1;
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
      },
    };
    const handle = await startLiveScreenCapture(deps);
    fixture.timers.tick();
    await flush();
    expect(calls).toBe(1);
    fixture.timers.tick();
    await flush();
    expect(calls).toBe(1);
    resolvers.shift()?.();
    await flush();
    expect(fixture.previews).toHaveLength(1);
    fixture.timers.tick();
    await flush();
    expect(calls).toBe(2);
    resolvers.shift()?.();
    await flush();
    expect(fixture.previews).toHaveLength(2);
    await handle.stop();
  });

  it("keeps capture active after upload failure and recovers", async () => {
    let fail = true;
    const fixture = makeDeps();
    const uploads: number[] = [];
    const deps: LiveScreenCaptureDeps = {
      ...fixture.deps,
      uploadFrame: async () => {
        uploads.push(1);
        if (fail) throw new Error("network down");
      },
    };
    const handle = await startLiveScreenCapture(deps);
    fixture.timers.tick();
    await flush();
    expect(handle.isActive()).toBe(true);
    expect(fixture.states.at(-1)).toMatchObject({ state: "error" });
    expect(fixture.states.at(-1)?.message).toContain("network down");
    expect(fixture.previews).toHaveLength(0);
    fail = false;
    fixture.timers.tick();
    await flush();
    expect(uploads).toHaveLength(2);
    expect(fixture.states.at(-1)?.state).toBe("live");
    expect(fixture.previews).toHaveLength(1);
    await handle.stop();
  });

  it("retries lower quality and size, and skips frames still over the limit", async () => {
    const fixture = makeDeps();
    let clears = 0;
    const retryCanvas = fakeCanvas([LIVE_FRAME_MAX_BYTES + 10, 2048]);
    const handle = await startLiveScreenCapture({
      ...fixture.deps,
      createCanvas: () => retryCanvas.canvas,
      clearFrames: async () => {
        clears += 1;
      },
    });
    fixture.timers.tick();
    await flush();
    expect(retryCanvas.qualities).toEqual([0.65, 0.5]);
    expect(retryCanvas.dimensions[1]?.width).toBeLessThan(retryCanvas.dimensions[0]?.width ?? 0);
    expect(fixture.previews).toHaveLength(1);
    await handle.stop();
    expect(clears).toBe(1);

    const skipFixture = makeDeps();
    const skipCanvas = fakeCanvas([
      LIVE_FRAME_MAX_BYTES + 10,
      LIVE_FRAME_MAX_BYTES + 10,
      LIVE_FRAME_MAX_BYTES + 10,
    ]);
    const skip = await startLiveScreenCapture({
      ...skipFixture.deps,
      createCanvas: () => skipCanvas.canvas,
    });
    skipFixture.timers.tick();
    await flush();
    expect(skipCanvas.qualities).toHaveLength(3);
    expect(skipFixture.uploads()).toBe(0);
    expect(skipFixture.previews).toHaveLength(0);
    await skip.stop();
  });

  it("auto-stops when the shared track ends", async () => {
    let clears = 0;
    let revoked = "";
    const fixture = makeDeps({
      clearFrames: async () => {
        clears += 1;
      },
      revokeObjectURL: (url) => {
        revoked = url;
      },
    });
    const handle = await startLiveScreenCapture(fixture.deps);
    fixture.timers.tick();
    await flush();
    expect(fixture.track.listenerCount()).toBe(1);
    fixture.track.emitEnded();
    await flush();
    expect(handle.isActive()).toBe(false);
    expect(fixture.track.stopped).toBe(true);
    expect(fixture.video.srcObject).toBeNull();
    expect(fixture.track.listenerCount()).toBe(0);
    expect(clears).toBe(1);
    expect(revoked).toBe("blob:live-1");
    expect(fixture.states.at(-1)?.state).toBe("stopped");
    expect(fixture.previews.at(-1)).toEqual({ url: null, blob: null });
    fixture.timers.tick();
    await flush();
    expect(fixture.uploads()).toBe(1);
  });

  it("manual stop is idempotent and clears resources and frames once", async () => {
    let clears = 0;
    const revoked: string[] = [];
    const fixture = makeDeps({
      clearFrames: async () => {
        clears += 1;
      },
      revokeObjectURL: (url) => {
        revoked.push(url);
      },
    });
    const handle = await startLiveScreenCapture(fixture.deps);
    fixture.timers.tick();
    await flush();
    await Promise.all([handle.stop(), handle.stop()]);
    await handle.stop();
    expect(handle.isActive()).toBe(false);
    expect(clears).toBe(1);
    expect(fixture.timers.cleared()).toBe(1);
    expect(fixture.track.stopped).toBe(true);
    expect(fixture.video.srcObject).toBeNull();
    expect(revoked).toEqual(["blob:live-1"]);
    expect(fixture.states.filter((entry) => entry.state === "stopped")).toHaveLength(1);
    expect(fixture.previews.at(-1)).toEqual({ url: null, blob: null });
  });
});

describe("live frame api helpers", () => {
  function installFetch(
    handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  ) {
    const original = globalThis.fetch;
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return handler(input, init);
    }) as typeof fetch;
    cleanups.push(() => {
      globalThis.fetch = original;
    });
    return calls;
  }

  it("uploads raw JPEG bytes with auth, CSRF, and JSON response handling", async () => {
    setSessionToken("tok-live");
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { cookie: "eka_csrf=csrf-live" },
    });
    const calls = installFetch(async () =>
      Response.json({ accepted: true, expiresAt: "2026-01-01T00:00:10.000Z" }),
    );
    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" });
    const result = await uploadLiveFrame("chs_1", blob);
    expect(result).toEqual({ accepted: true, expiresAt: "2026-01-01T00:00:10.000Z" });
    const call = calls[0];
    expect(call?.url).toBe("/api/chat/sessions/chs_1/live-screen/frame");
    expect(call?.init?.method).toBe("PUT");
    expect(call?.init?.body).toBe(blob);
    expect(call?.init?.credentials).toBe("same-origin");
    const headers = new Headers(call?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer tok-live");
    expect(headers.get("x-eka-csrf")).toBe("csrf-live");
    expect(headers.get("content-type")).toBe("image/jpeg");
  });

  it("clears frames with DELETE and throws parsed errors", async () => {
    setSessionToken("tok-live");
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { cookie: "eka_csrf=csrf-live" },
    });
    const calls = installFetch(async () => Response.json({ cleared: true }));
    await expect(clearLiveFrame("chs_1")).resolves.toBeUndefined();
    expect(calls[0]?.url).toBe("/api/chat/sessions/chs_1/live-screen");
    expect(calls[0]?.init?.method).toBe("DELETE");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer tok-live");
    expect(headers.get("x-eka-csrf")).toBe("csrf-live");
    expect(headers.get("content-type")).toBeNull();

    cleanupFetch();
    setSessionToken("tok-live");
    installFetch(async () =>
      Response.json(
        { error: { code: "RATE_LIMITED", message: "Too fast", details: { retryAfterMs: 200 } } },
        { status: 429 },
      ),
    );
    await expect(clearLiveFrame("chs_1")).rejects.toMatchObject({
      code: "RATE_LIMITED",
      status: 429,
    });
  });
});

function cleanupFetch(): void {
  const cleanup = cleanups.pop();
  cleanup?.();
}
