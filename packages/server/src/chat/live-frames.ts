export const LIVE_FRAME_TTL_MS = 10_000;
export const LIVE_FRAME_MAX_BYTES = 512 * 1024;
export const LIVE_FRAME_MIN_INTERVAL_MS = 500;

export type LiveFramePutResult =
  { ok: true; expiresAt: string } | { ok: false; reason: "rate_limited"; retryAfterMs: number };

interface StoredFrame {
  bytes: Uint8Array;
  expiresAtMs: number;
}

export class LiveFrameStore {
  private readonly ttlMs: number;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly frames = new Map<string, StoredFrame>();
  private readonly lastPutAt = new Map<string, number>();

  constructor(opts: { ttlMs?: number; minIntervalMs?: number; now?: () => number } = {}) {
    this.ttlMs = opts.ttlMs ?? LIVE_FRAME_TTL_MS;
    this.minIntervalMs = opts.minIntervalMs ?? LIVE_FRAME_MIN_INTERVAL_MS;
    this.now = opts.now ?? Date.now;
  }

  put(sessionId: string, bytes: Uint8Array): LiveFramePutResult {
    const now = this.now();
    const existing = this.frames.get(sessionId);
    if (existing && existing.expiresAtMs <= now) {
      this.frames.delete(sessionId);
    }
    const last = this.lastPutAt.get(sessionId);
    if (last !== undefined && now - last < this.minIntervalMs) {
      return {
        ok: false,
        reason: "rate_limited",
        retryAfterMs: this.minIntervalMs - (now - last),
      };
    }
    const expiresAtMs = now + this.ttlMs;
    this.frames.set(sessionId, { bytes, expiresAtMs });
    this.lastPutAt.set(sessionId, now);
    return { ok: true, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  get(sessionId: string): Uint8Array | null {
    const frame = this.frames.get(sessionId);
    if (!frame) return null;
    if (frame.expiresAtMs <= this.now()) {
      this.frames.delete(sessionId);
      return null;
    }
    return frame.bytes;
  }

  has(sessionId: string): boolean {
    return this.get(sessionId) !== null;
  }

  clear(sessionId: string): void {
    this.frames.delete(sessionId);
    this.lastPutAt.delete(sessionId);
  }

  clearAll(): void {
    this.frames.clear();
    this.lastPutAt.clear();
  }
}
