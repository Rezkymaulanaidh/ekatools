import { afterEach, describe, expect, it } from "vitest";
import {
  authHeaders,
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  TEST_CSRF,
  TEST_TOKEN,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const body = { name: "Demo App" };

describe("csrf protection on mutations", () => {
  it("rejects a mutation without csrf header or cookie", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const response = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body,
        csrf: false,
      });
      expect(response.status).toBe(403);
      const error = await readError(response);
      expect(error.error.code).toBe("AUTH_CSRF_INVALID");
      expect(error.error.requestId.length).toBeGreaterThan(0);
    } finally {
      close();
    }
  });

  it("rejects a mutation with only the csrf header", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const response = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body,
        csrf: false,
        headers: { "X-EKA-CSRF": TEST_CSRF },
      });
      expect(response.status).toBe(403);
      expect((await readError(response)).error.code).toBe("AUTH_CSRF_INVALID");
    } finally {
      close();
    }
  });

  it("rejects a mutation with only the csrf cookie", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const response = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body,
        csrf: false,
        headers: { Cookie: `eka_csrf=${TEST_CSRF}` },
      });
      expect(response.status).toBe(403);
      expect((await readError(response)).error.code).toBe("AUTH_CSRF_INVALID");
    } finally {
      close();
    }
  });

  it("rejects mismatched csrf values", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const response = await app.request("/api/projects", {
        method: "POST",
        headers: {
          ...authHeaders(),
          "X-EKA-CSRF": "wrong-csrf",
          Cookie: `eka_csrf=${TEST_CSRF}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(403);
      expect((await readError(response)).error.code).toBe("AUTH_CSRF_INVALID");
    } finally {
      close();
    }
  });

  it("allows a mutation with matching header and cookie", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const response = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body,
      });
      expect(response.status).toBe(201);
    } finally {
      close();
    }
  });

  it("does not require csrf for GET requests", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects", {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      });
      expect(response.status).toBe(200);
    } finally {
      close();
    }
  });
});
