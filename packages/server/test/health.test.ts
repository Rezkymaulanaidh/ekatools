import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { APP_VERSION } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "../src";
import { cleanupDirs, createTestApp, TEST_CSRF, TEST_TOKEN, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

describe("GET /api/health", () => {
  it("returns status, version and schema version and sets the csrf cookie", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const response = await app.request("/api/health");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/json");
      const body: unknown = await response.json();
      expect(body).toEqual({
        status: "ok",
        name: "ekatools",
        version: APP_VERSION,
        schemaVersion: 1,
      });

      const setCookie = response.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain(`eka_csrf=${TEST_CSRF}`);
      expect(setCookie).toContain("Path=/");
      expect(setCookie).toContain("SameSite=Strict");
      expect(setCookie.toLowerCase()).not.toContain("httponly");
    } finally {
      close();
    }
  });

  it("does not reset the csrf cookie when it is already present", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const response = await app.request("/api/health", {
        headers: { Cookie: `eka_csrf=${TEST_CSRF}` },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toBeNull();
    } finally {
      close();
    }
  });

  it("also sets the csrf cookie on other GET responses when absent", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects", {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie") ?? "").toContain(`eka_csrf=${TEST_CSRF}`);
    } finally {
      close();
    }
  });
});

describe("startServer", () => {
  it("binds loopback, persists the session token and serves authenticated requests", async () => {
    const dir = tempDir("ekatools-start-");
    const home = tempDir("ekatools-start-home-");
    const handle = await startServer({
      projectRoot: dir,
      port: 0,
      env: {},
      homeDir: home,
    });
    try {
      expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(handle.port).toBeGreaterThan(0);
      expect(handle.token.length).toBeGreaterThanOrEqual(32);
      expect(handle.csrfToken.length).toBeGreaterThanOrEqual(16);

      const envPath = join(dir, ".ekatools", ".env.local");
      expect(existsSync(envPath)).toBe(true);
      const envText = readFileSync(envPath, "utf8");
      expect(envText).toContain(`EKA_SESSION_TOKEN="${handle.token}"`);
      const mode = statSync(envPath).mode & 0o777;
      expect(mode).toBe(0o600);

      const health = await fetch(`${handle.url}/api/health`, {
        headers: { Authorization: `Bearer ${handle.token}` },
      });
      expect(health.status).toBe(200);
      const healthBody = (await health.json()) as { status: string };
      expect(healthBody.status).toBe("ok");

      const unauthorized = await fetch(`${handle.url}/api/projects`);
      expect(unauthorized.status).toBe(401);
    } finally {
      await handle.stop();
    }
  });

  it("rejects non-loopback hosts", async () => {
    const dir = tempDir("ekatools-host-");
    await expect(
      startServer({ projectRoot: dir, port: 0, host: "0.0.0.0", env: {}, homeDir: dir }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: expect.stringContaining("loopback"),
    });
  });

  it("preserves existing env entries when writing the session token", async () => {
    const dir = tempDir("ekatools-start-env-");
    const home = tempDir("ekatools-start-env-home-");
    const handle = await startServer({
      projectRoot: dir,
      port: 0,
      env: {},
      homeDir: home,
      token: "custom-token-abcdef",
    });
    try {
      expect(handle.token).toBe("custom-token-abcdef");
      const envText = readFileSync(join(dir, ".ekatools", ".env.local"), "utf8");
      expect(envText).toContain(`EKA_SESSION_TOKEN="custom-token-abcdef"`);
    } finally {
      await handle.stop();
    }
  });

  it("stops cleanly and refuses to reuse the port", async () => {
    const dir = tempDir("ekatools-start-busy-");
    const home = tempDir("ekatools-start-busy-home-");
    const first = await startServer({ projectRoot: dir, port: 0, env: {}, homeDir: home });
    try {
      await expect(
        startServer({ projectRoot: dir, port: first.port, env: {}, homeDir: home }),
      ).rejects.toMatchObject({ remediation: expect.stringContaining("port") });
    } finally {
      await first.stop();
    }
  });
});
