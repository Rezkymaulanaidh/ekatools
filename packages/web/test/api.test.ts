import { afterEach, describe, expect, it } from "vitest";
import {
  ApiError,
  apiFetch,
  buildApiHeaders,
  captureTokenFromLocation,
  getSessionToken,
  setSessionToken,
} from "../src/lib/api";
import { TOKEN_STORAGE_KEY } from "../src/lib/token";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  setSessionToken(null);
  Reflect.deleteProperty(globalThis, "sessionStorage");
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
});

function installFetch(
  handler: (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>,
) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const mock = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return handler(input, init);
  }) as typeof fetch;
  globalThis.fetch = mock;
  cleanups.push(() => {
    globalThis.fetch = original;
  });
  return { calls };
}

interface SessionStorageStub {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly values: Record<string, string>;
}

function installSessionStorage(): SessionStorageStub {
  const values: Record<string, string> = {};
  const storage: SessionStorageStub = {
    values,
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => {
      values[key] = value;
    },
    removeItem: (key) => {
      delete values[key];
    },
  };
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: storage,
  });
  cleanups.push(() => {
    setSessionToken(null);
  });
  return storage;
}

describe("session token storage", () => {
  it("sets, gets, and clears the token without browser globals", () => {
    expect(getSessionToken()).toBeNull();
    setSessionToken("tok-1");
    expect(getSessionToken()).toBe("tok-1");
    setSessionToken(null);
    expect(getSessionToken()).toBeNull();
  });

  it("uses sessionStorage when it is available", () => {
    const storage = installSessionStorage();
    setSessionToken("stored-token");
    expect(storage.values[TOKEN_STORAGE_KEY]).toBe("stored-token");
    expect(getSessionToken()).toBe("stored-token");
    setSessionToken(null);
    expect(storage.values[TOKEN_STORAGE_KEY]).toBeUndefined();
    expect(getSessionToken()).toBeNull();
  });

  it("captures a token from window.location and strips it from the URL", () => {
    const storage = installSessionStorage();
    const replaced: Array<{ data: unknown; title: string; url: string | URL | null | undefined }> =
      [];
    const fakeWindow = {
      location: {
        href: "http://127.0.0.1:4321/p/p1/plan?token=captured-token&tab=tasks#graph",
      },
      history: {
        replaceState: (data: unknown, title: string, url?: string | URL | null) => {
          replaced.push({ data, title, url });
        },
      },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: fakeWindow,
    });

    captureTokenFromLocation();

    expect(storage.values[TOKEN_STORAGE_KEY]).toBe("captured-token");
    expect(getSessionToken()).toBe("captured-token");
    expect(replaced).toHaveLength(1);
    expect(String(replaced[0]?.url)).toBe("http://127.0.0.1:4321/p/p1/plan?tab=tasks#graph");
  });

  it("does nothing when no window exists", () => {
    expect(() => captureTokenFromLocation()).not.toThrow();
  });
});

describe("buildApiHeaders", () => {
  it("adds only the bearer token for GET requests", () => {
    expect(buildApiHeaders({ token: "tok", csrf: "csrf", method: "GET", hasBody: false })).toEqual({
      Authorization: "Bearer tok",
    });
  });

  it("adds bearer, CSRF, and JSON content type for mutations with bodies", () => {
    expect(
      buildApiHeaders({ token: "tok", csrf: "csrf-1", method: "POST", hasBody: true }),
    ).toEqual({
      Authorization: "Bearer tok",
      "X-EKA-CSRF": "csrf-1",
      "Content-Type": "application/json",
    });
  });

  it("handles lowercase mutation methods and missing csrf with an empty header", () => {
    expect(buildApiHeaders({ token: "tok", csrf: null, method: "patch", hasBody: false })).toEqual({
      Authorization: "Bearer tok",
      "X-EKA-CSRF": "",
    });
  });

  it("omits Authorization when the token is missing", () => {
    expect(buildApiHeaders({ token: null, csrf: null, method: "GET", hasBody: false })).toEqual({});
  });
});

describe("ApiError", () => {
  it("exposes code, status, details, and remediation fields", () => {
    const error = new ApiError("Bad request", {
      code: "VALIDATION_ERROR",
      status: 422,
      details: { issues: ["name required"] },
      remediation: "Provide a name.",
    });
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.name).toBe("ApiError");
    expect(error.message).toBe("Bad request");
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.status).toBe(422);
    expect(error.details).toEqual({ issues: ["name required"] });
    expect(error.remediation).toBe("Provide a name.");
  });
});

describe("apiFetch", () => {
  it("flights GET requests against /api with bearer auth and parses JSON", async () => {
    setSessionToken("tok-get");
    const fetchMock = installFetch(() =>
      Response.json({ projects: [{ id: "p1" }] }, { status: 200 }),
    );

    const result = await apiFetch<{ projects: Array<{ id: string }> }>("/projects");

    expect(result).toEqual({ projects: [{ id: "p1" }] });
    expect(fetchMock.calls).toHaveLength(1);
    const call = fetchMock.calls[0];
    expect(call?.url).toBe("/api/projects");
    expect(call?.init?.method).toBe("GET");
    const headers = new Headers(call?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer tok-get");
    expect(headers.get("x-eka-csrf")).toBeNull();
    expect(call?.init?.body).toBeUndefined();
  });

  it("sends CSRF, JSON content type, and serialized body for mutations", async () => {
    setSessionToken("tok-post");
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { cookie: "eka_csrf=csrf-abc" },
    });
    const fetchMock = installFetch(() => Response.json({ ok: true }, { status: 200 }));

    await apiFetch("/projects/p1/plan", { method: "POST", body: { regenerate: true } });

    const call = fetchMock.calls[0];
    expect(call?.url).toBe("/api/projects/p1/plan");
    expect(call?.init?.method).toBe("POST");
    expect(call?.init?.body).toBe('{"regenerate":true}');
    const headers = new Headers(call?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer tok-post");
    expect(headers.get("x-eka-csrf")).toBe("csrf-abc");
    expect(headers.get("content-type")).toBe("application/json");
  });

  it("does not double-prefix paths that already begin with /api", async () => {
    setSessionToken("tok");
    const fetchMock = installFetch(() => Response.json({ status: "ok" }));
    await apiFetch("/api/health");
    expect(fetchMock.calls[0]?.url).toBe("/api/health");
  });

  it("throws ApiError with structured fields for error responses", async () => {
    setSessionToken("tok");
    installFetch(
      () =>
        new Response(
          JSON.stringify({
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid input",
              details: { issues: ["name: too small"] },
              remediation: "Fix the input.",
            },
          }),
          { status: 422, headers: { "content-type": "application/json" } },
        ),
    );

    let caught: unknown;
    try {
      await apiFetch("/projects");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const apiError = caught as ApiError;
    expect(apiError.code).toBe("VALIDATION_ERROR");
    expect(apiError.status).toBe(422);
    expect(apiError.message).toBe("Invalid input");
    expect(apiError.details).toEqual({ issues: ["name: too small"] });
    expect(apiError.remediation).toBe("Fix the input.");
  });

  it("refuses to call fetch when the session token is missing", async () => {
    let called = false;
    installFetch(() => {
      called = true;
      return Response.json({});
    });

    await expect(apiFetch("/projects")).rejects.toMatchObject({
      code: "AUTH_MISSING_TOKEN",
      status: 401,
    });
    expect(called).toBe(false);
  });

  it("falls back to a generic ApiError for non-JSON error responses", async () => {
    setSessionToken("tok");
    installFetch(() => new Response("boom", { status: 500 }));

    await expect(apiFetch("/projects")).rejects.toMatchObject({
      code: "HTTP_500",
      status: 500,
    });
  });
});
