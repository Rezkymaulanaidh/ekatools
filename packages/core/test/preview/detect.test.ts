import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { detectPreviewCommand, resolvePreviewCommand } from "../../src/preview/detect";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];

function fixture(): string {
  const dir = makeTempDir("eka-preview-detect-");
  tempDirs.push(dir);
  return dir;
}

function writeJson(dir: string, name: string, value: unknown): void {
  writeFileSync(join(dir, name), JSON.stringify(value));
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe("detectPreviewCommand", () => {
  it("detects dev script with package manager from lockfile", () => {
    const dir = fixture();
    writeJson(dir, "package.json", { scripts: { dev: "vite" } });
    writeFileSync(join(dir, "bun.lock"), "");
    const result = detectPreviewCommand(dir);
    expect(result).not.toBeNull();
    expect(result?.command).toEqual(["bun", "run", "dev"]);
    expect(result?.defaultPort).toBe(5173);
  });

  it("defaults to npm when no lockfile", () => {
    const dir = fixture();
    writeJson(dir, "package.json", { scripts: { dev: "vite" } });
    const result = detectPreviewCommand(dir);
    expect(result?.command).toEqual(["npm", "run", "dev"]);
  });

  it("falls back to start script when no dev script", () => {
    const dir = fixture();
    writeJson(dir, "package.json", { scripts: { start: "node server.js" } });
    const result = detectPreviewCommand(dir);
    expect(result?.command).toEqual(["npm", "run", "start"]);
  });

  it("maps vite dependency to port 5173 even without vite in the script", () => {
    const dir = fixture();
    writeJson(dir, "package.json", {
      scripts: { dev: "node build.js" },
      devDependencies: { vite: "^5.0.0" },
    });
    const result = detectPreviewCommand(dir);
    expect(result?.defaultPort).toBe(5173);
  });

  it("maps next to port 3000", () => {
    const dir = fixture();
    writeJson(dir, "package.json", { scripts: { dev: "next dev" }, dependencies: { next: "15" } });
    const result = detectPreviewCommand(dir);
    expect(result?.defaultPort).toBe(3000);
    expect(result?.framework).toBe("next");
  });

  it("maps astro to port 4321", () => {
    const dir = fixture();
    writeJson(dir, "package.json", { scripts: { dev: "astro dev" }, dependencies: { astro: "4" } });
    const result = detectPreviewCommand(dir);
    expect(result?.defaultPort).toBe(4321);
    expect(result?.framework).toBe("astro");
  });

  it("maps sveltekit to port 5173", () => {
    const dir = fixture();
    writeJson(dir, "package.json", {
      scripts: { dev: "vite dev" },
      devDependencies: { "@sveltejs/kit": "2" },
    });
    const result = detectPreviewCommand(dir);
    expect(result?.defaultPort).toBe(5173);
    expect(result?.framework).toBe("sveltekit");
  });

  it("falls back to bun --hot for hono without scripts", () => {
    const dir = fixture();
    writeJson(dir, "package.json", { dependencies: { hono: "4" } });
    const result = detectPreviewCommand(dir);
    expect(result?.command).toEqual(["bun", "run", "--hot", "src/index.ts"]);
    expect(result?.framework).toBe("hono");
    expect(result?.defaultPort).toBe(3000);
  });

  it("detects static HTML without package.json", () => {
    const dir = fixture();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), "<html></html>");
    const result = detectPreviewCommand(dir);
    expect(result?.command).toEqual(["[builtin-static]"]);
    expect(result?.framework).toBe("static-html");
    expect(result?.defaultPort).toBe(4173);
  });

  it("returns null for an empty directory", () => {
    const dir = fixture();
    expect(detectPreviewCommand(dir)).toBeNull();
  });
});

describe("resolvePreviewCommand", () => {
  it("prefers the stored command over detection", () => {
    const dir = fixture();
    writeJson(dir, "package.json", { scripts: { dev: "vite" } });
    const result = resolvePreviewCommand(dir, {
      command: ["node", "server.js"],
      framework: "custom",
    });
    expect(result.command).toEqual(["node", "server.js"]);
    expect(result.framework).toBe("custom");
    expect(result.defaultPort).toBe(3000);
  });

  it("falls back to detection when no stored command", () => {
    const dir = fixture();
    writeJson(dir, "package.json", { scripts: { dev: "vite" } });
    const result = resolvePreviewCommand(dir);
    expect(result.command).toEqual(["npm", "run", "dev"]);
  });

  it("ignores an invalid stored command and detects", () => {
    const dir = fixture();
    writeJson(dir, "package.json", { scripts: { dev: "vite" } });
    const result = resolvePreviewCommand(dir, { command: [], framework: "custom" });
    expect(result.command).toEqual(["npm", "run", "dev"]);
  });

  it("throws PREVIEW_NO_COMMAND when nothing is detectable", () => {
    const dir = fixture();
    expect(() => resolvePreviewCommand(dir)).toThrow(EkaError);
    try {
      resolvePreviewCommand(dir);
      expect.unreachable();
    } catch (error) {
      expect((error as EkaError).code).toBe("PREVIEW_NO_COMMAND");
    }
  });
});
