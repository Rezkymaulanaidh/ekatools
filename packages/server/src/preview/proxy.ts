import { CSRF_COOKIE, CSRF_HEADER, EkaError, type ErrorCode } from "@ekatools/shared";
import type { ServerWebSocket, Socket } from "bun";
import { parseCookieHeader, safeEqual } from "../middleware/auth";

export const PREVIEW_PATH_PREFIX = "/preview";

/** Session cookie used for the token query-param/cookie fallback. */
export const SESSION_COOKIE = "eka_session";

export interface PreviewLookupResult {
  port: number;
  status: string;
  /** Optional activity hook so the manager's idle timeout stays accurate. */
  onActivity?: () => void;
}

export type PreviewLookup = (previewId: string) => PreviewLookupResult | undefined;

export interface ProxyTunnelOptions {
  /** Called once per tunneled WebSocket for diagnostics (never with secrets). */
  onTunnel?: () => void;
  socketOpts: { highWaterMark: number };
}

export interface ProxyOptions {
  /** Studio session token; required via `token` query param or `eka_session` cookie. */
  token: string;
  /** Origin allowed to embed previews via CSP frame-ancestors (studio origin). */
  studioOrigin?: string | (() => string);
  lookup: PreviewLookup;
  tunnel?: ProxyTunnelOptions;
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "upgrade-insecure-requests",
  "host",
  "content-length",
  "expect",
]);

const DEFAULT_STUDIO_ORIGIN = "http://127.0.0.1:4321";

function errorResponse(status: number, code: ErrorCode | (string & {}), message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

function extractToken(url: URL, request: Request, token: string): boolean {
  const queryToken = url.searchParams.get("token");
  if (queryToken !== null && queryToken.length > 0 && safeEqual(queryToken, token)) return true;
  const cookieHeader = request.headers.get("cookie");
  if (cookieHeader) {
    const cookieToken = parseCookieHeader(cookieHeader, SESSION_COOKIE);
    if (cookieToken !== null && cookieToken.length > 0 && safeEqual(cookieToken, token))
      return true;
  }
  return false;
}

function previewIdFromPath(pathname: string): { previewId: string; rest: string } | null {
  if (pathname !== PREVIEW_PATH_PREFIX && !pathname.startsWith(`${PREVIEW_PATH_PREFIX}/`))
    return null;
  const remainder = pathname.slice(PREVIEW_PATH_PREFIX.length + 1);
  const slashIndex = remainder.indexOf("/");
  const previewId = slashIndex === -1 ? remainder : remainder.slice(0, slashIndex);
  if (previewId.length === 0) return null;
  return { previewId, rest: slashIndex === -1 ? "" : remainder.slice(slashIndex + 1) };
}

const STUDIO_COOKIE_NAMES = new Set([SESSION_COOKIE, CSRF_COOKIE]);

function stripStudioCookies(cookieHeader: string): string | null {
  const kept: string[] = [];
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const equalsIndex = trimmed.indexOf("=");
    const name = (equalsIndex === -1 ? trimmed : trimmed.slice(0, equalsIndex)).trim();
    if (STUDIO_COOKIE_NAMES.has(name)) continue;
    kept.push(trimmed);
  }
  return kept.length > 0 ? kept.join("; ") : null;
}

function sanitizedHeaderEntries(request: Request): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (const [name, value] of request.headers.entries()) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (lower === CSRF_HEADER.toLowerCase()) continue;
    if (lower === "cookie") {
      const clean = stripStudioCookies(value);
      if (clean !== null) entries.push([name, clean]);
      continue;
    }
    entries.push([name, value]);
  }
  return entries;
}

function forwardedPath(rest: string, url: URL): string {
  const params = new URLSearchParams(url.searchParams);
  params.delete("token");
  const query = params.toString();
  return `/${rest}${query.length > 0 ? `?${query}` : ""}`;
}

function forwardHeaders(request: Request, targetBase: string): Headers {
  const headers = new Headers();
  for (const [name, value] of sanitizedHeaderEntries(request)) {
    headers.set(name, value);
  }
  headers.set("host", new URL(targetBase).host);
  return headers;
}

function rewriteResponseHeaders(headers: Headers, previewId: string, studioOrigin: string): void {
  headers.delete("x-frame-options");
  const csp = headers.get("content-security-policy");
  if (csp !== null) {
    headers.set(
      "content-security-policy",
      csp.replace(/frame-ancestors[^;]*/gi, `frame-ancestors ${studioOrigin}`),
    );
  }
  const setCookies = headers.getSetCookie();
  if (setCookies.length > 0) {
    headers.delete("set-cookie");
    for (const cookie of setCookies) {
      headers.append(
        "set-cookie",
        cookie.replace(/;\s*Path=[^;]*/gi, `; Path=${PREVIEW_PATH_PREFIX}/${previewId}/`),
      );
    }
  }
}

/**
 * WebSocket tunnel (HTTP-level via Bun's native websocket handler):
 * Bun's fetch() cannot upgrade, so the proxy registers a websocket handler on
 * the studio server (see registerPreviewProxy in index.ts). For upgrade
 * requests, it opens a raw TCP socket to the target, replays the client's
 * upgrade request (with the prefix stripped), parses the upstream's 101 +
 * subsequent WS frames, and re-emits payloads via ServerWebSocket#sendText /
 * #sendBinary. Client->upstream, frames are re-masked and written to the
 * raw socket. Text and binary opcodes with 7/16/64-bit lengths are handled;
 * control frames (ping/pong/close) are forwarded as binary payloads.
 * See plan.md §20.3.
 */
export interface PreviewServer {
  upgrade(req: Request, options?: { data?: unknown }): boolean;
}

export function createProxyHandler(
  options: ProxyOptions,
): (request: Request, server: PreviewServer) => Response | Promise<Response> {
  const resolveStudioOrigin = (): string =>
    typeof options.studioOrigin === "function"
      ? options.studioOrigin()
      : (options.studioOrigin ?? DEFAULT_STUDIO_ORIGIN);
  const upgradeHandler = createUpgradeHandler(options, resolveStudioOrigin());
  return async (request, server) => {
    if (request.headers.get("upgrade") !== null) {
      if (upgradeHandler(request, server)) return new Response(null, { status: 101 });
    }
    return forwardHttp(request, options, resolveStudioOrigin());
  };
}

function createUpgradeHandler(
  options: ProxyOptions,
  _studioOrigin: string,
): (request: Request, server: PreviewServer) => boolean {
  return (request, server) => {
    const url = new URL(request.url);
    const match = previewIdFromPath(url.pathname);
    if (match === null) return false;
    if (!extractToken(url, request, options.token)) return false;
    const target = options.lookup(match.previewId);
    if (target === undefined) return false;
    if (request.headers.get("upgrade") === null) return false;
    target.onActivity?.();

    // Bun requires upgrade() to be called synchronously before the fetch
    // handler returns, so the TCP tunnel to the target is opened from the
    // websocket open handler instead of here.
    const replay = buildReplay(request, url, match.rest, target.port);
    const ok = server.upgrade(request, { data: { replay, target, options } });
    return ok;
  };
}

function buildReplay(request: Request, url: URL, rest: string, port: number): string {
  const replayLines = [
    `${request.method} ${forwardedPath(rest, url)} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    "Connection: Upgrade",
    "Upgrade: websocket",
  ];
  for (const [name, value] of sanitizedHeaderEntries(request)) {
    replayLines.push(`${name}: ${value}`);
  }
  return `${replayLines.join("\r\n")}\r\n\r\n`;
}

function openTunnel(
  ws: ServerWebSocket<{ replay: string; target: PreviewLookupResult; options: ProxyOptions }>,
): void {
  const { replay, target, options } = ws.data;
  let opened = false;
  let frameBuffer = Buffer.alloc(0);
  Bun.connect({
    hostname: "127.0.0.1",
    port: target.port,
    socket: {
      ...(options.tunnel?.socketOpts ?? {}),
      open(socket) {
        socket.write(replay);
      },
      data(socket, chunk) {
        const text = new TextDecoder().decode(chunk);
        if (!opened) {
          if (!/^HTTP\/1\.1 101/i.test(text)) {
            socket.end();
            ws.close(1002, "upgrade refused");
            return;
          }
          const headEnd = text.indexOf("\r\n\r\n");
          if (headEnd === -1) return;
          opened = true;
          options.tunnel?.onTunnel?.();
          frameBuffer = chunk.slice(headEnd + 4);
        } else {
          frameBuffer = Buffer.concat([frameBuffer, chunk]);
        }
        while (frameBuffer.length >= 2) {
          const first = frameBuffer[0] ?? 0;
          const second = frameBuffer[1] ?? 0;
          const opcode = first & 0x0f;
          let len = second & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (frameBuffer.length < 4) break;
            len = frameBuffer.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (frameBuffer.length < 10) break;
            const big = frameBuffer.readBigUInt64BE(2);
            if (big > BigInt(Number.MAX_SAFE_INTEGER)) break;
            len = Number(big);
            offset = 10;
          }
          if (frameBuffer.length < offset + len) break;
          const payload = frameBuffer.slice(offset, offset + len);
          frameBuffer = frameBuffer.slice(offset + len);
          if (opcode === 1) ws.sendText(new TextDecoder().decode(payload));
          else if (opcode === 2) ws.sendBinary(payload);
        }
      },
      close() {
        ws.close(1001, "upstream closed");
      },
      error(socket, error) {
        socket.end();
        ws.close(1011, "upstream error");
        if (error) {
          // Diagnostics only; the tunnel carries no secrets.
          console.error("[preview-proxy] tunnel error", String(error));
        }
      },
    },
  }).then((socket) => {
    tunnelSockets.set(ws, socket);
  });
}

const tunnelSockets = new WeakMap<
  ServerWebSocket<{ replay: string; target: PreviewLookupResult; options: ProxyOptions }>,
  Socket
>();

/** Handlers to wire into Bun.serve's `websocket` option for the studio server. */
export const previewWebSocketHandlers = {
  open(
    ws: ServerWebSocket<{ replay: string; target: PreviewLookupResult; options: ProxyOptions }>,
  ): void {
    openTunnel(ws);
  },
  message(
    ws: ServerWebSocket<{ replay: string; target: PreviewLookupResult; options: ProxyOptions }>,
    message: string | Uint8Array,
  ): void {
    const socket = tunnelSockets.get(ws);
    if (socket === undefined) return;
    const payload = Buffer.from(
      typeof message === "string" ? message : Buffer.from(message).toString("utf8"),
    );
    const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
    const masked = Buffer.from(payload.map((b, i) => b ^ (mask[i % 4] ?? 0)));
    let header: Buffer;
    if (payload.length < 126) {
      header = Buffer.from([0x81, 0x80 | payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    socket.write(Buffer.concat([header, mask, masked]));
  },
  close(
    ws: ServerWebSocket<{ replay: string; target: PreviewLookupResult; options: ProxyOptions }>,
  ): void {
    const socket = tunnelSockets.get(ws);
    if (socket !== undefined) socket.end();
  },
};

async function forwardHttp(
  request: Request,
  options: ProxyOptions,
  studioOrigin: string,
): Promise<Response> {
  const url = new URL(request.url);
  const match = previewIdFromPath(url.pathname);
  if (match === null) {
    return errorResponse(404, "NOT_FOUND", "Preview proxy path requires /preview/<previewId>/");
  }
  if (!extractToken(url, request, options.token)) {
    return errorResponse(401, "AUTH_MISSING_TOKEN", "Missing preview session token");
  }
  const target = options.lookup(match.previewId);
  if (target === undefined) {
    return errorResponse(404, "PREVIEW_NOT_FOUND", `Unknown preview ${match.previewId}`);
  }
  target.onActivity?.();

  const targetBase = `http://127.0.0.1:${target.port}`;
  const upstreamPath = forwardedPath(match.rest, url);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  try {
    const upstream = await fetch(targetBase + upstreamPath, {
      method: request.method,
      headers: forwardHeaders(request, targetBase),
      ...(hasBody ? { body: request.body, ...(request.body ? { duplex: "half" } : {}) } : {}),
      redirect: "manual",
    });
    const rewritten = new Headers(upstream.headers);
    rewriteResponseHeaders(rewritten, match.previewId, studioOrigin);
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: rewritten,
    });
  } catch (error) {
    if (error instanceof EkaError) throw error;
    return errorResponse(
      502,
      "PREVIEW_UPSTREAM_UNAVAILABLE",
      `Preview ${match.previewId} is not accepting connections on port ${target.port}`,
    );
  }
}
