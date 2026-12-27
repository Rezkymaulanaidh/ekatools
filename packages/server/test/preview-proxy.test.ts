import { describe, expect, it } from "vitest";
import { safeEqual } from "../src/middleware/auth";
import { createProxyHandler, previewWebSocketHandlers } from "../src/preview/proxy";

const TOKEN = "test-token-0123456789abcdef";
const FAKE_SERVER = { upgrade: () => false };

function makeLookup(port: number, opts: { onActivity?: () => void } = {}) {
  const calls: string[] = [];
  const lookup = (previewId: string) => {
    calls.push(previewId);
    if (previewId !== "pv_1") return undefined;
    return {
      port,
      status: "ready",
      ...(opts.onActivity ? { onActivity: opts.onActivity } : {}),
    };
  };
  return { lookup, calls };
}

describe("safeEqual", () => {
  it("is false for different length", () => {
    expect(safeEqual("a", "ab")).toBe(false);
  });
});

describe("createProxyHandler prefix strip + auth", () => {
  it("requires token (query param or cookie)", async () => {
    const handler = createProxyHandler({
      token: TOKEN,
      lookup: () => ({ port: 1, status: "ready" }),
    });
    const noToken = await handler(new Request("http://x/preview/pv_1/"), FAKE_SERVER);
    expect(noToken.status).toBe(401);
    const badToken = await handler(new Request("http://x/preview/pv_1/?token=wrong"), FAKE_SERVER);
    expect(badToken.status).toBe(401);
  });
});

describe("proxy upstream behavior", () => {
  it("strips prefix, forwards method/body/headers, rewrites headers and cookies", async () => {
    let seen: {
      method: string;
      path: string;
      search: string;
      headers: Record<string, string>;
      body: string;
    } | null = null;
    const upstream = Bun.serve({
      port: 0,
      async fetch(req) {
        const upstreamUrl = new URL(req.url);
        seen = {
          method: req.method,
          path: upstreamUrl.pathname,
          search: upstreamUrl.search,
          headers: Object.fromEntries(req.headers.entries()),
          body: req.body === null ? "" : await req.text(),
        };
        return new Response("upstream-body", {
          status: 201,
          headers: {
            "X-Frame-Options": "DENY",
            "Content-Security-Policy": "frame-ancestors 'none'; default-src 'self'",
            "Set-Cookie": "app_sid=abc; Path=/; HttpOnly",
          },
        });
      },
    });
    const { lookup, calls } = makeLookup(upstream.port as number);
    let activity = 0;
    const handler = createProxyHandler({
      token: TOKEN,
      lookup: (id) => {
        const r = lookup(id);
        return r ? { ...r, onActivity: () => activity++ } : undefined;
      },
    });
    const res = await handler(
      new Request(`http://x/preview/pv_1/some/path?token=${TOKEN}&foo=bar`, {
        method: "POST",
        headers: {
          "X-Custom": "v",
          "Content-Type": "text/plain",
          Cookie: `eka_session=${TOKEN}; eka_csrf=csrf-secret; app_sid=keep`,
          "X-Eka-Csrf": "csrf-secret",
        },
        body: "hello",
      }),
      FAKE_SERVER,
    );
    expect(seen).not.toBeNull();
    const s = seen as unknown as {
      method: string;
      path: string;
      search: string;
      headers: Record<string, string>;
      body: string;
    };
    expect(s.method).toBe("POST");
    expect(s.path).toBe("/some/path");
    expect(s.search).toBe("?foo=bar");
    expect(s.body).toBe("hello");
    expect(s.headers["x-custom"]).toBe("v");
    expect(s.headers.cookie).toBe("app_sid=keep");
    expect(s.headers["x-eka-csrf"]).toBeUndefined();
    expect(calls).toContain("pv_1");
    expect(activity).toBe(1);
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("upstream-body");
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("content-security-policy")).toBe(
      "frame-ancestors http://127.0.0.1:4321; default-src 'self'",
    );
    expect(res.headers.get("set-cookie")).toBe("app_sid=abc; Path=/preview/pv_1/; HttpOnly");
    upstream.stop(true);
  });

  it("accepts token via cookie", async () => {
    const upstream = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    const { lookup } = makeLookup(upstream.port as number);
    const handler = createProxyHandler({ token: TOKEN, lookup });
    const res = await handler(
      new Request("http://x/preview/pv_1/", { headers: { Cookie: `eka_session=${TOKEN}` } }),
      FAKE_SERVER,
    );
    expect(res.status).toBe(200);
    upstream.stop(true);
  });

  it("returns 404 for unknown previewId", async () => {
    const handler = createProxyHandler({ token: TOKEN, lookup: () => undefined });
    const res = await handler(new Request(`http://x/preview/pv_nope/?token=${TOKEN}`), FAKE_SERVER);
    expect(res.status).toBe(404);
  });

  it("returns 502 when upstream refuses connection", async () => {
    const dead = Bun.serve({ port: 0, fetch: () => new Response("x") });
    const port = dead.port as number;
    dead.stop(true);
    const handler = createProxyHandler({ token: TOKEN, lookup: () => ({ port, status: "ready" }) });
    const res = await handler(new Request(`http://x/preview/pv_1/?token=${TOKEN}`), FAKE_SERVER);
    expect(res.status).toBe(502);
  });

  it("does not forward hop-by-hop headers", async () => {
    let seen: Record<string, string> = {};
    const upstream = Bun.serve({
      port: 0,
      async fetch(req) {
        seen = Object.fromEntries(req.headers.entries());
        return new Response("ok");
      },
    });
    const { lookup } = makeLookup(upstream.port as number);
    const handler = createProxyHandler({ token: TOKEN, lookup });
    await handler(
      new Request(`http://x/preview/pv_1/?token=${TOKEN}`, {
        headers: { Connection: "keep-alive", "Upgrade-Insecure-Requests": "1", "X-Test-Hop": "v" },
      }),
      FAKE_SERVER,
    );
    expect(seen["upgrade-insecure-requests"]).toBeUndefined();
    expect(seen["x-test-hop"]).toBe("v");
    upstream.stop(true);
  });

  it("forwards websocket echo through the proxy without leaking the token", async () => {
    let upstreamPath = "";
    const upstream = Bun.serve({
      port: 0,
      fetch(req, server) {
        const url = new URL(req.url);
        upstreamPath = `${url.pathname}${url.search}`;
        if (server.upgrade(req)) return;
        return new Response("ok");
      },
      websocket: {
        message(ws, m) {
          ws.send(typeof m === "string" ? m : Buffer.from(m).toString("utf8"));
        },
      },
    });
    let tunneled = 0;
    const handler = createProxyHandler({
      token: TOKEN,
      lookup: () => ({ port: upstream.port as number, status: "ready" }),
      tunnel: {
        onTunnel: () => tunneled++,
        socketOpts: { highWaterMark: 64 * 1024 },
      },
    });
    const server = Bun.serve({
      port: 0,
      fetch: (req, srv) => {
        const res = handler(req, srv);
        return res;
      },
      websocket: {
        open(ws) {
          previewWebSocketHandlers.open(
            ws as unknown as Parameters<typeof previewWebSocketHandlers.open>[0],
          );
        },
        message(ws, message) {
          previewWebSocketHandlers.message(
            ws as unknown as Parameters<typeof previewWebSocketHandlers.message>[0],
            message as string | Uint8Array,
          );
        },
        close(ws) {
          previewWebSocketHandlers.close(
            ws as unknown as Parameters<typeof previewWebSocketHandlers.close>[0],
          );
        },
      },
    });
    const ws = new WebSocket(
      `ws://127.0.0.1:${server.port}/preview/pv_1/ws?token=${TOKEN}&foo=bar`,
    );
    await new Promise((r, j) => {
      ws.onopen = () => r(null);
      ws.onerror = () => j(new Error("ws failed"));
    });
    ws.send("echo-me");
    const reply = await new Promise<string>((r, j) => {
      ws.onmessage = (e) => r(String(e.data));
      ws.onerror = () => j(new Error("ws failed"));
    });
    expect(reply).toBe("echo-me");
    expect(tunneled).toBe(1);
    expect(upstreamPath).toBe("/ws?foo=bar");
    ws.close();
    await server.stop(true);
    upstream.stop(true);
  });
});
