import type { ServerNetworkInfo } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { resolveStudioHost, startServer } from "../src";
import { cleanupDirs, createTestApp, readError, readHeaders, tempDir } from "./helpers";

const PRIVATE_NETWORK: ServerNetworkInfo = {
  host: "192.168.1.20",
  mode: "private",
  port: 4321,
  urls: [{ url: "http://192.168.1.20:4321", kind: "private" }],
};

const PRIVATE_HOST = "192.168.1.20:4321";

afterEach(() => {
  cleanupDirs();
});

describe("resolveStudioHost", () => {
  it("selects a private LAN address for host lan", () => {
    const resolved = resolveStudioHost("lan", () => ({
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      wlan0: [
        { address: "fe80::1234", family: "IPv6", internal: false },
        { address: "192.168.1.77", family: "IPv4", internal: false },
      ],
    }));
    expect(resolved).toEqual({ host: "192.168.1.77", mode: "private", loopback: false });
  });

  it("rejects host lan when there is no private address", () => {
    expect(() =>
      resolveStudioHost("lan", () => ({
        lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
        eth0: [{ address: "8.8.8.8", family: "IPv4", internal: false }],
      })),
    ).toThrow(/private LAN/i);
  });

  it("keeps loopback default and rejects public or wildcard hosts", () => {
    expect(resolveStudioHost(undefined)).toEqual({
      host: "127.0.0.1",
      mode: "loopback",
      loopback: true,
    });
    expect(resolveStudioHost("localhost").mode).toBe("loopback");
    for (const host of ["0.0.0.0", "::", "8.8.8.8", "evil.example"]) {
      expect(() => resolveStudioHost(host)).toThrow(/loopback or private/i);
    }
  });
});

describe("private network studio", () => {
  it("serves health and authenticated network info", async () => {
    const { app, close } = await createTestApp({ network: PRIVATE_NETWORK });
    try {
      const health = await app.request("/api/health", {
        headers: { Host: PRIVATE_HOST },
      });
      expect(health.status).toBe(200);

      const unauthorized = await app.request("/api/network", {
        headers: { Host: PRIVATE_HOST },
      });
      expect(unauthorized.status).toBe(401);

      const response = await app.request("/api/network", {
        headers: { ...readHeaders(), Host: PRIVATE_HOST },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(PRIVATE_NETWORK);
    } finally {
      close();
    }
  });

  it("allows only the exact bound origin", async () => {
    const { app, close } = await createTestApp({ network: PRIVATE_NETWORK });
    try {
      const allowed = await app.request("/api/projects", {
        headers: {
          ...readHeaders(),
          Host: PRIVATE_HOST,
          Origin: "http://192.168.1.20:4321",
        },
      });
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get("access-control-allow-origin")).toBe("http://192.168.1.20:4321");

      for (const origin of [
        "http://192.168.1.21:4321",
        "http://8.8.8.8:4321",
        "http://192.168.1.20:9999",
        "http://127.0.0.1:4321",
        "null",
        "https://evil.example",
      ]) {
        const denied = await app.request("/api/projects", {
          headers: { ...readHeaders(), Host: PRIVATE_HOST, Origin: origin },
        });
        expect(denied.status).toBe(403);
        expect((await readError(denied)).error.code).toBe("EXTERNAL_ORIGIN");
      }
    } finally {
      close();
    }
  });

  it("answers preflight only for the allowed origin", async () => {
    const { app, close } = await createTestApp({ network: PRIVATE_NETWORK });
    try {
      const allowed = await app.request("/api/projects", {
        method: "OPTIONS",
        headers: { Host: PRIVATE_HOST, Origin: "http://192.168.1.20:4321" },
      });
      expect(allowed.status).toBe(204);
      expect(allowed.headers.get("access-control-allow-origin")).toBe("http://192.168.1.20:4321");

      const denied = await app.request("/api/projects", {
        method: "OPTIONS",
        headers: { Host: PRIVATE_HOST, Origin: "http://192.168.2.20:4321" },
      });
      expect(denied.status).toBe(403);
      expect((await readError(denied)).error.code).toBe("EXTERNAL_ORIGIN");
    } finally {
      close();
    }
  });

  it("rejects mismatched or foreign Host headers", async () => {
    const { app, close } = await createTestApp({ network: PRIVATE_NETWORK });
    try {
      for (const host of [
        "evil.example",
        "evil.example:4321",
        "192.168.1.21:4321",
        "192.168.1.20:9999",
        "127.0.0.1:4321",
      ]) {
        const response = await app.request("/api/health", { headers: { Host: host } });
        expect(response.status).toBe(403);
        expect((await readError(response)).error.code).toBe("EXTERNAL_HOST");
      }
    } finally {
      close();
    }
  });

  it("keeps loopback host and origin behavior working", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/network", { headers: readHeaders() });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ host: "127.0.0.1", mode: "loopback" });

      const badHost = await app.request("/api/health", {
        headers: { Host: "evil.example:4321" },
      });
      expect(badHost.status).toBe(403);
      expect((await readError(badHost)).error.code).toBe("EXTERNAL_HOST");
    } finally {
      close();
    }
  });
});

describe("startServer host fields", () => {
  it("reports host, mode and urls for loopback binds", async () => {
    const dir = tempDir("ekatools-network-start-");
    const home = tempDir("ekatools-network-home-");
    const handle = await startServer({
      projectRoot: dir,
      port: 0,
      host: "localhost",
      env: {},
      homeDir: home,
    });
    try {
      expect(handle.host).toBe("localhost");
      expect(handle.mode).toBe("loopback");
      expect(handle.url).toBe(`http://localhost:${handle.port}`);
      expect(handle.urls).toEqual([{ url: `http://localhost:${handle.port}`, kind: "local" }]);
    } finally {
      await handle.stop();
    }
  });

  it("rejects public hosts before binding", async () => {
    const dir = tempDir("ekatools-network-invalid-");
    await expect(
      startServer({ projectRoot: dir, port: 0, host: "8.8.8.8", env: {}, homeDir: dir }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});
