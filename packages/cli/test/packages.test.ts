import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initProject } from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

describe("eka packages", () => {
  it("lists detected monorepo packages and affected tests", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Mono CLI", idea: "Monorepo support" });
    writeJson(join(dir, "package.json"), {
      name: "mono",
      private: true,
      workspaces: ["apps/*", "packages/*"],
    });
    writeJson(join(dir, "apps/web/package.json"), {
      name: "@mono/web",
      scripts: { test: "vitest run" },
      dependencies: { "@mono/core": "workspace:*" },
    });
    writeJson(join(dir, "packages/core/package.json"), {
      name: "@mono/core",
      scripts: { test: "vitest run" },
    });

    const result = await runEka(["packages", "--changed", "packages/core/src/index.ts", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const output = parseJsonOutput<{
      detected: boolean;
      packages: Array<{ id: string; dir: string; role: string; dependencies: string[] }>;
      affected: string[];
      affectedTests: string[];
    }>(result.stdout);
    expect(output.detected).toBe(true);
    expect(output.packages.map((pkg) => pkg.id)).toEqual(["web", "core"]);
    expect(output.packages.find((pkg) => pkg.id === "web")?.dependencies).toEqual(["core"]);
    expect(output.affected).toEqual(["web", "core"]);
    expect(output.affectedTests).toEqual(["web", "core"]);
  });
});
