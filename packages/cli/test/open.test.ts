import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultOpenBrowser, formatOpenUrl, resolveWebDistPath } from "../src/daemon";
import { cleanupDirs, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function makeDist(): string {
  const dir = tempDir("eka-web-dist-");
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<!doctype html><html></html>");
  return dir;
}

describe("resolveWebDistPath", () => {
  it("prefers EKA_WEB_DIST when it contains index.html", () => {
    const cwd = tempDir("eka-cwd-");
    const envDist = makeDist();
    const cwdDist = join(cwd, "packages", "web", "dist");
    mkdirSync(cwdDist, { recursive: true });
    writeFileSync(join(cwdDist, "index.html"), "<html></html>");

    expect(
      resolveWebDistPath({ cwd, env: { EKA_WEB_DIST: envDist }, moduleDir: join(cwd, "nope") }),
    ).toBe(resolve(envDist));
  });

  it("falls back to <cwd>/packages/web/dist", () => {
    const cwd = tempDir("eka-cwd-");
    const dist = join(cwd, "packages", "web", "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "index.html"), "<html></html>");
    expect(resolveWebDistPath({ cwd, env: {}, moduleDir: join(cwd, "nope") })).toBe(resolve(dist));
  });

  it("finds the web dist relative to the module directory", () => {
    const root = tempDir("eka-root-");
    const moduleDir = join(root, "packages", "cli", "src");
    mkdirSync(moduleDir, { recursive: true });
    const dist = join(root, "packages", "web", "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "index.html"), "<html></html>");

    expect(resolveWebDistPath({ cwd: tempDir("eka-other-"), env: {}, moduleDir })).toBe(
      resolve(dist),
    );
  });

  it("finds embedded web dist under the module directory", () => {
    const moduleDir = tempDir("eka-embedded-");
    const dist = join(moduleDir, "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "index.html"), "<html></html>");

    expect(resolveWebDistPath({ cwd: tempDir("eka-other-"), env: {}, moduleDir })).toBe(
      resolve(dist),
    );
  });

  it("returns undefined when no candidate contains index.html", () => {
    const cwd = tempDir("eka-empty-");
    const envDist = tempDir("eka-empty-dist-");
    expect(
      resolveWebDistPath({ cwd, env: { EKA_WEB_DIST: envDist }, moduleDir: cwd }),
    ).toBeUndefined();
  });
});

describe("formatOpenUrl", () => {
  it("adds the encoded token query parameter", () => {
    expect(formatOpenUrl("http://127.0.0.1:4321", "abc+/=")).toBe(
      "http://127.0.0.1:4321/?token=abc%2B%2F%3D",
    );
  });

  it("keeps existing query parameters", () => {
    expect(formatOpenUrl("http://localhost:4321/?tab=plan", "tok en")).toBe(
      "http://localhost:4321/?tab=plan&token=tok+en",
    );
  });
});

describe("defaultOpenBrowser", () => {
  it("spawns xdg-open detached on linux", () => {
    const calls: Array<{ command: string; args: string[]; options: unknown }> = [];
    let unrefCalled = false;
    defaultOpenBrowser("http://127.0.0.1:4321/?token=t", {
      platform: "linux",
      spawn: ((command: string, args: string[], options: unknown) => {
        calls.push({ command, args, options });
        return {
          unref() {
            unrefCalled = true;
          },
        };
      }) as unknown as typeof import("node:child_process").spawn,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("xdg-open");
    expect(calls[0]?.args).toEqual(["http://127.0.0.1:4321/?token=t"]);
    expect(calls[0]?.options).toMatchObject({ detached: true, stdio: "ignore" });
    expect(unrefCalled).toBe(true);
  });

  it("spawns open on darwin and swallows spawn failures", () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    defaultOpenBrowser("http://127.0.0.1:4321/", {
      platform: "darwin",
      spawn: ((command: string, args: string[]) => {
        calls.push({ command, args });
        return {};
      }) as unknown as typeof import("node:child_process").spawn,
    });
    expect(calls[0]?.command).toBe("open");

    expect(() =>
      defaultOpenBrowser("http://127.0.0.1:4321/", {
        platform: "linux",
        spawn: (() => {
          throw new Error("ENOENT");
        }) as unknown as typeof import("node:child_process").spawn,
      }),
    ).not.toThrow();
  });
});
