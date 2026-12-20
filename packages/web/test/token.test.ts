import { afterEach, describe, expect, it } from "vitest";
import {
  extractTokenFromUrl,
  getCsrfToken,
  parseCookies,
  TOKEN_STORAGE_KEY,
} from "../src/lib/token";

afterEach(() => {
  Reflect.deleteProperty(globalThis, "document");
});

describe("TOKEN_STORAGE_KEY", () => {
  it("uses the stable sessionStorage key", () => {
    expect(TOKEN_STORAGE_KEY).toBe("eka_session_token");
  });
});

describe("extractTokenFromUrl", () => {
  it("extracts the token from an absolute URL and removes only the token param", () => {
    const result = extractTokenFromUrl(
      "http://127.0.0.1:4321/p/p1/plan?token=abc%2B%2F%3D&tab=tasks#graph",
    );
    expect(result.token).toBe("abc+/=");
    expect(result.cleanUrl).toBe("http://127.0.0.1:4321/p/p1/plan?tab=tasks#graph");
  });

  it("returns a clean absolute URL with no query when token was the only param", () => {
    const result = extractTokenFromUrl("http://localhost:4321/?token=secret");
    expect(result.token).toBe("secret");
    expect(result.cleanUrl).toBe("http://localhost:4321/");
  });

  it("returns a relative clean URL for relative inputs", () => {
    const result = extractTokenFromUrl("/p/p1/plan?token=tok%20en&tab=tasks#top");
    expect(result.token).toBe("tok en");
    expect(result.cleanUrl).toBe("/p/p1/plan?tab=tasks#top");
  });

  it("removes the token query without leaving a question mark for relative URLs", () => {
    const result = extractTokenFromUrl("/p/p1/plan?token=xyz");
    expect(result.token).toBe("xyz");
    expect(result.cleanUrl).toBe("/p/p1/plan");
  });

  it("does not modify URLs without a token", () => {
    const absolute = extractTokenFromUrl("http://127.0.0.1:4321/p/p1/plan?tab=tasks");
    expect(absolute).toEqual({
      token: null,
      cleanUrl: "http://127.0.0.1:4321/p/p1/plan?tab=tasks",
    });
    const relative = extractTokenFromUrl("/?foo=bar#section");
    expect(relative).toEqual({ token: null, cleanUrl: "/?foo=bar#section" });
  });
});

describe("parseCookies", () => {
  it("parses multiple cookies with spaces and values containing equals signs", () => {
    expect(parseCookies("eka_csrf=csrf123; token=abc=def==; theme = light")).toEqual({
      eka_csrf: "csrf123",
      token: "abc=def==",
      theme: "light",
    });
  });

  it("ignores malformed and empty segments", () => {
    expect(parseCookies("; novalue; empty=; other=1; ")).toEqual({
      empty: "",
      other: "1",
    });
  });

  it("returns an empty object for an empty header", () => {
    expect(parseCookies("")).toEqual({});
  });
});

describe("getCsrfToken", () => {
  it("returns null when document is unavailable", () => {
    expect(getCsrfToken()).toBeNull();
  });

  it("reads the eka_csrf cookie from document.cookie", () => {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { cookie: "foo=bar; eka_csrf=csrf%20token; theme=dark" },
    });
    expect(getCsrfToken()).toBe("csrf token");
  });

  it("returns null when the csrf cookie is absent", () => {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { cookie: "foo=bar" },
    });
    expect(getCsrfToken()).toBeNull();
  });
});
