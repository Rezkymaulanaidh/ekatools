import { readProjectConfig } from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  authHeaders,
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  TEST_CSRF,
  TEST_TOKEN,
  tempDir,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const stubAdapters = [
  {
    id: "opencode" as const,
    binary: "opencode",
    available: true,
    version: "1.2.3",
    flags: [],
    installHint: "npm i -g opencode-ai",
  },
  {
    id: "claude-code" as const,
    binary: "claude",
    available: false,
    version: null,
    flags: [],
    installHint: "npm i -g @anthropic-ai/claude-code",
  },
];

describe("GET /api/adapters", () => {
  it("requires a bearer token", async () => {
    const testApp = await createTestApp({ init: false });
    try {
      const res = await testApp.app.request("/api/adapters");
      expect(res.status).toBe(401);
    } finally {
      testApp.close();
    }
  });

  it("requires CSRF for POST", async () => {
    const dir = tempDir("eka-adapters-");
    const testApp = await createTestApp({ projectRoot: dir, init: true });
    try {
      const res = await testApp.app.request(`/api/projects/any/adapter-ack`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ acknowledged: true }),
      });
      expect(res.status).toBe(403);
      const body = await readError(res);
      expect(body.error.code).toBe("AUTH_CSRF_INVALID");
    } finally {
      testApp.close();
    }
  });

  it("returns the availability list from the detector", async () => {
    const testApp = await createTestApp({
      init: false,
      adapterDetector: async () => stubAdapters,
    });
    try {
      const res = await jsonRequest(testApp.app, "/api/adapters");
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        adapters: Array<{
          id: string;
          binary: string;
          available: boolean;
          version: string | null;
          installHint: string;
        }>;
      };
      expect(body.adapters).toHaveLength(2);
      expect(body.adapters[0]).toEqual({
        id: "opencode",
        binary: "opencode",
        available: true,
        version: "1.2.3",
        installHint: "npm i -g opencode-ai",
      });
      expect(body.adapters[1]?.available).toBe(false);
      expect(body.adapters[1]?.version).toBeNull();
    } finally {
      testApp.close();
    }
  });
});

describe("POST /api/projects/:id/adapter-ack", () => {
  it("returns 404 for an unknown project", async () => {
    const dir = tempDir("eka-adapters-");
    const testApp = await createTestApp({ projectRoot: dir, init: true });
    try {
      const res = await jsonRequest(testApp.app, "/api/projects/proj_missing/adapter-ack", {
        method: "POST",
        body: { acknowledged: true },
      });
      expect(res.status).toBe(404);
      const body = await readError(res);
      expect(body.error.code).toBe("NOT_FOUND");
    } finally {
      testApp.close();
    }
  });

  it("persists the isolation acknowledgment", async () => {
    const dir = tempDir("eka-adapters-");
    const testApp = await createTestApp({ projectRoot: dir, init: true });
    const projectId = testApp.init?.project.id;
    expect(projectId).toBeDefined();
    try {
      const res = await jsonRequest(
        testApp.app,
        `/api/projects/${projectId as string}/adapter-ack`,
        { method: "POST", body: { acknowledged: true } },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { acknowledged: boolean };
      expect(body.acknowledged).toBe(true);
      const config = readProjectConfig(dir);
      expect(config.adapterIsolationAck).toBe(true);
    } finally {
      testApp.close();
    }
  });

  it("rejects a non-boolean body", async () => {
    const dir = tempDir("eka-adapters-");
    const testApp = await createTestApp({ projectRoot: dir, init: true });
    const projectId = testApp.init?.project.id;
    try {
      const res = await jsonRequest(
        testApp.app,
        `/api/projects/${projectId as string}/adapter-ack`,
        { method: "POST", body: { acknowledged: "yes" } },
      );
      expect(res.status).toBe(400);
      const body = await readError(res);
      expect(body.error.code).toBe("VALIDATION_ERROR");
    } finally {
      testApp.close();
    }
  });
});

describe("auth header shape", () => {
  it("exposes the expected token/csrf pair", () => {
    expect(TEST_TOKEN).toMatch(/^test-token-/);
    expect(TEST_CSRF).toMatch(/^test-csf-|^test-csrf-/);
    const headers = authHeaders();
    expect(headers.Authorization).toContain("Bearer");
  });
});
