import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultProjectConfig,
  EkaError,
  projectConfigSchema,
  startPreviewRequestSchema,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { detectPreviewApps, resolveAppDirectory } from "../../src/preview/apps";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];

function fixture(): string {
  const dir = makeTempDir("eka-preview-apps-");
  tempDirs.push(dir);
  return dir;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(join(path, "package.json"), JSON.stringify(value));
}

function addApp(root: string, rel: string, pkg: unknown): void {
  const dir = join(root, rel);
  mkdirSync(dir, { recursive: true });
  writeJson(dir, pkg);
}

function addRootApp(root: string, pkg: unknown): void {
  writeJson(root, pkg);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe("detectPreviewApps", () => {
  it("detects a root-only app with the root id", () => {
    const root = fixture();
    addRootApp(root, { scripts: { dev: "vite" }, devDependencies: { vite: "^5" } });
    const apps = detectPreviewApps(root);
    expect(apps).toEqual([
      {
        id: "root",
        label: "Root",
        dir: ".",
        framework: "vite",
        command: ["npm", "run", "dev"],
        defaultPort: 5173,
      },
    ]);
  });

  it("detects workspace apps from package.json workspaces deterministically", () => {
    const root = fixture();
    addRootApp(root, { workspaces: ["apps/*", "packages/*"] });
    addApp(root, "packages/api", { scripts: { start: "hono dev" }, dependencies: { hono: "4" } });
    addApp(root, "apps/web", { scripts: { dev: "vite" }, devDependencies: { vite: "^5" } });
    addApp(root, "apps/empty", { name: "empty" });
    mkdirSync(join(root, "node_modules", "ignored"), { recursive: true });
    writeFileSync(
      join(root, "node_modules", "ignored", "package.json"),
      JSON.stringify({ scripts: { dev: "vite" } }),
    );
    const apps = detectPreviewApps(root);
    expect(apps.map((app) => app.id)).toEqual(["web", "api"]);
    expect(apps.map((app) => app.dir)).toEqual(["apps/web", "packages/api"]);
    expect(apps[0]?.command).toEqual(["npm", "run", "dev"]);
    expect(apps[1]?.framework).toBe("hono");
  });

  it("reads pnpm-workspace.yaml patterns and supports workspace directories", () => {
    const root = fixture();
    writeFileSync(
      join(root, "pnpm-workspace.yaml"),
      ["packages:", "  - 'apps/*'", '  - "services/*"', "  # comment", ""].join("\n"),
    );
    addApp(root, "apps/web", { scripts: { dev: "vite" } });
    addApp(root, "services/worker", { scripts: { start: "node worker.js" } });
    addRootApp(root, {
      name: "mono",
      workspaces: ["services/*"],
    });
    addApp(root, "workspaces/admin", { scripts: { dev: "next dev" } });
    const apps = detectPreviewApps(root);
    expect(apps.map((app) => `${app.id}:${app.dir}`)).toEqual([
      "web:apps/web",
      "worker:services/worker",
      "admin:workspaces/admin",
    ]);
  });

  it("prefers configured apps and applies custom commands and ports", () => {
    const root = fixture();
    addApp(root, "apps/web", { scripts: { dev: "vite" } });
    addApp(root, "apps/admin", { scripts: { dev: "vite" } });
    const apps = detectPreviewApps(root, {
      apps: [
        {
          id: "storefront",
          label: "Storefront",
          dir: "apps/web",
          command: ["bun", "run", "custom"],
          port: 4100,
        },
      ],
    });
    expect(apps).toEqual([
      {
        id: "storefront",
        label: "Storefront",
        dir: "apps/web",
        framework: "custom",
        command: ["bun", "run", "custom"],
        defaultPort: 4100,
      },
    ]);
  });

  it("uses detection for configured apps without a command", () => {
    const root = fixture();
    addApp(root, "apps/web", { scripts: { dev: "vite" } });
    const apps = detectPreviewApps(root, {
      apps: [{ id: "web", label: "Web", dir: "apps/web", command: null, port: null }],
    });
    expect(apps[0]).toMatchObject({
      id: "web",
      framework: "vite",
      command: ["npm", "run", "dev"],
      defaultPort: 5173,
    });
  });

  it("bounds auto-detected apps to twenty sorted candidates", () => {
    const root = fixture();
    mkdirSync(join(root, "apps"), { recursive: true });
    addRootApp(root, { name: "many" });
    for (let index = 24; index >= 0; index -= 1) {
      const name = `app${String(index).padStart(2, "0")}`;
      addApp(root, `apps/${name}`, { scripts: { dev: "vite" } });
    }
    const apps = detectPreviewApps(root);
    expect(apps).toHaveLength(20);
    expect(apps[0]?.id).toBe("app00");
    expect(apps[19]?.id).toBe("app19");
  });

  it("applies legacy preview command and port to the root app", () => {
    const root = fixture();
    addRootApp(root, { scripts: { dev: "vite" } });
    const apps = detectPreviewApps(root, { command: "node custom.js --port 4000", port: 4001 });
    expect(apps).toEqual([
      {
        id: "root",
        label: "Root",
        dir: ".",
        framework: "custom",
        command: ["node", "custom.js", "--port", "4000"],
        defaultPort: 4001,
      },
    ]);
  });

  it("rejects duplicate ids, invalid ids, labels, and directories", () => {
    const root = fixture();
    addApp(root, "apps/web", { scripts: { dev: "vite" } });
    addApp(root, "apps/b", { scripts: { dev: "vite" } });
    expect(() =>
      detectPreviewApps(root, {
        apps: [
          { id: "web", label: "Web", dir: "apps/web", command: null, port: null },
          { id: "web", label: "Other", dir: "apps/b", command: null, port: null },
        ],
      }),
    ).toThrow(/duplicate preview app id/i);
    expect(() =>
      detectPreviewApps(root, {
        apps: [{ id: "Bad Id", label: "Web", dir: "apps/web", command: null, port: null }],
      }),
    ).toThrow(/id/i);
    expect(() =>
      detectPreviewApps(root, {
        apps: [{ id: "web", label: "  ", dir: "apps/web", command: null, port: null }],
      }),
    ).toThrow(/label/i);
    expect(() =>
      detectPreviewApps(root, {
        apps: [{ id: "web", label: "Web", dir: "/tmp", command: null, port: null }],
      }),
    ).toThrow(/relative/i);
    expect(() =>
      detectPreviewApps(root, {
        apps: [{ id: "web", label: "Web", dir: "../outside", command: null, port: null }],
      }),
    ).toThrow(/relative|traverse/i);
  });

  it("rejects symlink escapes, files, and apps without a detectable command", () => {
    const root = fixture();
    const outside = fixture();
    addApp(outside, "app", { scripts: { dev: "vite" } });
    mkdirSync(join(root, "apps"), { recursive: true });
    symlinkSync(join(outside, "app"), join(root, "apps", "escape"));
    writeFileSync(join(root, "apps", "file.txt"), "hello");
    addApp(root, "apps/empty", { name: "empty" });
    expect(() =>
      detectPreviewApps(root, {
        apps: [{ id: "escape", label: "Escape", dir: "apps/escape", command: null, port: null }],
      }),
    ).toThrow(/escapes|worktree/i);
    expect(() =>
      detectPreviewApps(root, {
        apps: [{ id: "file", label: "File", dir: "apps/file.txt", command: null, port: null }],
      }),
    ).toThrow(/directory/i);
    expect(() =>
      detectPreviewApps(root, {
        apps: [{ id: "empty", label: "Empty", dir: "apps/empty", command: null, port: null }],
      }),
    ).toThrow(/no preview command/i);
    expect(() =>
      detectPreviewApps(root, {
        apps: [{ id: "badport", label: "Bad", dir: "apps/empty", command: ["x"], port: 70000 }],
      }),
    ).toThrow(/port/i);
    const realApp = fixture();
    writeFileSync(join(realApp, "marker.txt"), "x");
    expect(() => resolveAppDirectory(realApp, "marker.txt")).toThrow(/directory/i);
    expect(() =>
      detectPreviewApps(root, {
        apps: [{ id: "ok", label: "Ok", dir: "apps", command: ["x"], port: null }],
      }),
    ).not.toThrow();
  });

  it("ignores symlinked app directories during auto detection", () => {
    const root = fixture();
    const outside = fixture();
    addApp(outside, "web", { scripts: { dev: "vite" } });
    mkdirSync(join(root, "apps"), { recursive: true });
    symlinkSync(join(outside, "web"), join(root, "apps", "web"));
    expect(detectPreviewApps(root)).toEqual([]);
  });

  it("throws a validation error for missing worktrees", () => {
    const missing = join(fixture(), "missing");
    expect(() => detectPreviewApps(missing)).toThrow(EkaError);
  });
});

describe("preview app schemas", () => {
  it("defaults apps to an empty list for old project configs", () => {
    const config = defaultProjectConfig({ id: "prj_x", name: "x" });
    const legacy = {
      ...config,
      preview: { command: null, port: null, idleTimeoutMinutes: 60 },
    };
    const parsed = projectConfigSchema.parse(legacy);
    expect(parsed.preview.apps).toEqual([]);
    expect(parsed.preview.idleTimeoutMinutes).toBe(60);
  });

  it("accepts appId on preview start requests", () => {
    expect(startPreviewRequestSchema.parse({ appId: "web" })).toEqual({ appId: "web" });
    expect(startPreviewRequestSchema.parse({})).toEqual({});
    expect(startPreviewRequestSchema.safeParse({ appId: "" }).success).toBe(false);
  });
});
