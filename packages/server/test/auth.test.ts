import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, readError, TEST_TOKEN } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

describe("bearer auth", () => {
  it("returns 401 AUTH_MISSING_TOKEN with requestId when no token is sent", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects");
      expect(response.status).toBe(401);
      expect(response.headers.get("content-type")).toContain("application/json");
      const body = await readError(response);
      expect(body.error.code).toBe("AUTH_MISSING_TOKEN");
      expect(typeof body.error.requestId).toBe("string");
      expect(body.error.requestId.length).toBeGreaterThan(0);
      expect(typeof body.error.remediation).toBe("string");
    } finally {
      close();
    }
  });

  it("treats non-bearer authorization as missing", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects", {
        headers: { Authorization: "Basic abc" },
      });
      expect(response.status).toBe(401);
      expect((await readError(response)).error.code).toBe("AUTH_MISSING_TOKEN");
    } finally {
      close();
    }
  });

  it("returns 401 AUTH_INVALID_TOKEN for a wrong token", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects", {
        headers: { Authorization: "Bearer wrong-token-value" },
      });
      expect(response.status).toBe(401);
      const body = await readError(response);
      expect(body.error.code).toBe("AUTH_INVALID_TOKEN");
      expect(body.error.requestId.length).toBeGreaterThan(0);
    } finally {
      close();
    }
  });

  it("rejects tokens of a different length", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects", {
        headers: { Authorization: `Bearer ${TEST_TOKEN}x` },
      });
      expect(response.status).toBe(401);
      expect((await readError(response)).error.code).toBe("AUTH_INVALID_TOKEN");
    } finally {
      close();
    }
  });

  it("accepts the correct bearer token and leaves health public", async () => {
    const { app, close } = await createTestApp();
    try {
      const projects = await app.request("/api/projects", {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      });
      expect(projects.status).toBe(200);
      const health = await app.request("/api/health");
      expect(health.status).toBe(200);
    } finally {
      close();
    }
  });
});
