import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, readError, TEST_TOKEN } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

describe("origin guard and cors", () => {
  it("blocks foreign origins even with a valid token", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects", {
        headers: {
          Authorization: `Bearer ${TEST_TOKEN}`,
          Origin: "https://evil.example",
        },
      });
      expect(response.status).toBe(403);
      const error = await readError(response);
      expect(error.error.code).toBe("EXTERNAL_ORIGIN");
      expect(error.error.requestId.length).toBeGreaterThan(0);
    } finally {
      close();
    }
  });

  it("rejects malformed origin headers", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects", {
        headers: {
          Authorization: `Bearer ${TEST_TOKEN}`,
          Origin: "not a url",
        },
      });
      expect(response.status).toBe(403);
      expect((await readError(response)).error.code).toBe("EXTERNAL_ORIGIN");
    } finally {
      close();
    }
  });

  it("allows loopback origins and adds cors headers", async () => {
    const { app, close } = await createTestApp();
    try {
      for (const origin of [
        "http://127.0.0.1:5173",
        "http://localhost:4321",
        "http://[::1]:5173",
      ]) {
        const response = await app.request("/api/projects", {
          headers: {
            Authorization: `Bearer ${TEST_TOKEN}`,
            Origin: origin,
          },
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("access-control-allow-origin")).toBe(origin);
        expect(response.headers.get("vary")).toContain("Origin");
        expect(response.headers.get("access-control-allow-headers")).toBe(
          "Authorization, Content-Type, X-EKA-CSRF",
        );
        expect(response.headers.get("access-control-allow-methods")).toBe(
          "GET,POST,PUT,PATCH,DELETE,OPTIONS",
        );
      }
    } finally {
      close();
    }
  });

  it("answers preflight OPTIONS with 204 before auth", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects", {
        method: "OPTIONS",
        headers: { Origin: "http://127.0.0.1:5173" },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:5173");
      expect(response.headers.get("access-control-allow-methods")).toContain("OPTIONS");
    } finally {
      close();
    }
  });

  it("rejects preflight from a foreign origin", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects", {
        method: "OPTIONS",
        headers: { Origin: "https://evil.example" },
      });
      expect(response.status).toBe(403);
      expect((await readError(response)).error.code).toBe("EXTERNAL_ORIGIN");
    } finally {
      close();
    }
  });
});
