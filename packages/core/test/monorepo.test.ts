import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectConfig } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildMonorepoContext,
  collectTaskChangedFiles,
  detectMonorepo,
  getAffectedPackages,
  getAffectedTestPackages,
} from "../src/monorepo";
import {
  resolvePackageVerificationCommands,
  resolveVerificationCommands,
} from "../src/verification";
import { makeTempDir, removeDir } from "./helpers";

const tempDirs: string[] = [];

function temp(): string {
  const dir = makeTempDir();
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

function workspaceFixture(): string {
  const root = temp();
  writeJson(join(root, "package.json"), {
    name: "acme",
    private: true,
    workspaces: ["apps/*", "packages/*"],
    scripts: { lint: "biome check ." },
  });
  writeFileSync(join(root, "bun.lock"), "");
  writeJson(join(root, "apps/web/package.json"), {
    name: "@acme/web",
    scripts: { lint: "biome check .", test: "vitest run", build: "vite build" },
    dependencies: { "@acme/core": "workspace:*" },
    devDependencies: { "@acme/ui": "workspace:*" },
  });
  writeJson(join(root, "apps/docs/package.json"), {
    name: "@acme/docs",
    scripts: { build: "astro build" },
  });
  writeJson(join(root, "packages/core/package.json"), {
    name: "@acme/core",
    scripts: { lint: "biome check .", test: "vitest run", typecheck: "tsc --noEmit" },
  });
  writeJson(join(root, "packages/ui/package.json"), {
    name: "@acme/ui",
    scripts: { lint: "biome check ." },
  });
  return root;
}

function monorepoConfig(enabled = true) {
  return defaultProjectConfig({
    id: "prj_mono",
    name: "Monorepo",
    monorepo: { enabled, autoDetect: true, affectedOnly: true, packages: [] },
  });
}

describe("monorepo detection and affected graph", () => {
  it("detects workspace packages, roles, scripts, and workspace dependencies", () => {
    const root = workspaceFixture();
    const info = detectMonorepo(root);
    expect(info.detected).toBe(true);
    expect(info.source).toBe("package-workspaces");
    expect(info.packages.map((pkg) => pkg.id)).toEqual(["docs", "web", "core", "ui"]);
    // deterministic order from workspace pattern scanning (apps then packages, alphabetical)
    expect(info.packages.map((pkg) => pkg.dir)).toEqual([
      "apps/docs",
      "apps/web",
      "packages/core",
      "packages/ui",
    ]);
    const web = info.packages.find((pkg) => pkg.dir === "apps/web");
    expect(web).toMatchObject({ id: "web", name: "@acme/web", role: "app", isApp: true });
    expect(web?.dependencies).toEqual(["core", "ui"]);
    expect(web?.scripts.test).toBe("vitest run");
    const core = info.packages.find((pkg) => pkg.dir === "packages/core");
    expect(core).toMatchObject({ id: "core", role: "package", isApp: false });
  });

  it("supports pnpm workspaces and explicit configured packages", () => {
    const root = temp();
    writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n");
    writeJson(join(root, "packages/api/package.json"), {
      name: "api",
      scripts: { test: "vitest run" },
    });
    const pnpmInfo = detectMonorepo(root);
    expect(pnpmInfo.source).toBe("pnpm-workspaces");
    expect(pnpmInfo.packages.map((pkg) => pkg.id)).toEqual(["api"]);

    const configured = detectMonorepo(root, {
      enabled: true,
      autoDetect: true,
      affectedOnly: true,
      packages: [{ id: "server", dir: "packages/api" }],
    });
    expect(configured.source).toBe("configured");
    expect(configured.packages[0]).toMatchObject({ id: "server", dir: "packages/api" });
  });

  it("propagates affected packages through reverse dependencies", () => {
    const info = detectMonorepo(workspaceFixture());
    expect(getAffectedPackages(info, ["packages/core/src/index.ts"])).toEqual(["web", "core"]);
    expect(getAffectedPackages(info, ["apps/docs/page.tsx"])).toEqual(["docs"]);
    expect(getAffectedPackages(info, ["package.json"]).sort()).toEqual([
      "core",
      "docs",
      "ui",
      "web",
    ]);
    expect(getAffectedTestPackages(info, ["packages/core/src/index.ts"])).toEqual(["web", "core"]);
  });

  it("builds scoped monorepo prompt context only when enabled", () => {
    const root = workspaceFixture();
    expect(buildMonorepoContext(root, monorepoConfig(false).monorepo, ["packages/core/x.ts"])).toBe(
      "",
    );
    const context = buildMonorepoContext(root, monorepoConfig(true).monorepo, [
      "packages/core/x.ts",
    ]);
    expect(context).toContain("web [app] apps/web");
    expect(context).toContain("depends on: core, ui");
    expect(context).toContain("Affected packages: web, core");
    expect(context).not.toContain("docs [app] apps/docs (affected)");
  });

  it("collects task changed files from hints and filesystem", () => {
    const dir = temp();
    writeFileSync(join(dir, "new.txt"), "hello");
    const files = collectTaskChangedFiles(dir, { baseSha: null, filesHint: ["src/a.ts"] });
    expect(files).toContain("src/a.ts");
  });

  it("resolves package-level verification commands for affected packages", () => {
    const root = workspaceFixture();
    const config = monorepoConfig(true);
    const commands = resolvePackageVerificationCommands(root, config, ["packages/core/src/x.ts"]);
    expect(new Set(commands.map((command) => command.cwd))).toEqual(
      new Set(["packages/core", "apps/web"]),
    );
    const coreLint = commands.find(
      (command) => command.cwd === "packages/core" && command.kind === "lint",
    );
    expect(coreLint?.command).toBe("bun run lint");
    const coreTypecheck = commands.find(
      (command) => command.cwd === "packages/core" && command.kind === "typecheck",
    );
    expect(coreTypecheck?.command).toBe("bun run typecheck");
    const resolved = resolveVerificationCommands(root, config, ["apps/docs/page.tsx"]);
    expect(resolved.every((command) => command.cwd === "apps/docs")).toBe(true);
    expect(resolved.map((command) => command.kind)).toEqual(["build"]);
  });
});
