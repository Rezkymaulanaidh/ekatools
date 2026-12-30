import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";

export interface PreviewCommand {
  command: string[];
  framework: string;
  defaultPort: number;
}

export interface StoredPreviewCommand {
  command: string[];
  framework: string;
}

const LOCKFILE_PACKAGE_MANAGERS: ReadonlyArray<[string, string]> = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
  ["yarn.lock", "yarn"],
  ["pnpm-lock.yaml", "pnpm"],
];

const FRAMEWORK_PORTS: Record<string, number> = {
  vite: 5173,
  next: 3000,
  astro: 4321,
  sveltekit: 5173,
  remix: 3000,
  hono: 3000,
  "bun-server": 3000,
  "static-html": 4173,
};

function detectPackageManager(dir: string): string {
  for (const [lockfile, pm] of LOCKFILE_PACKAGE_MANAGERS) {
    if (existsSync(join(dir, lockfile))) return pm;
  }
  return "npm";
}

function packageManagerRunCommand(pm: string, script: string): string[] {
  if (pm === "bun") return ["bun", "run", script];
  return [pm, "run", script];
}

function readPackageJson(
  dir: string,
): { scripts: Record<string, string>; deps: Set<string> } | null {
  const pkgPath = join(dir, "package.json");
  if (!existsSync(pkgPath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(pkgPath, "utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as {
    scripts?: Record<string, unknown>;
    dependencies?: Record<string, unknown>;
    devDependencies?: Record<string, unknown>;
  };
  const scripts: Record<string, string> = {};
  for (const [name, value] of Object.entries(record.scripts ?? {})) {
    if (typeof value === "string" && value.trim().length > 0) scripts[name] = value.trim();
  }
  const deps = new Set<string>([
    ...Object.keys(record.dependencies ?? {}),
    ...Object.keys(record.devDependencies ?? {}),
  ]);
  return { scripts, deps };
}

function frameworkFromScript(script: string, deps: Set<string>): string | null {
  const has = (name: string) => deps.has(name) || script.includes(name);
  if (has("@sveltejs/kit")) return "sveltekit";
  if (has("@remix-run")) return "remix";
  if (has("vite")) return "vite";
  if (has("next")) return "next";
  if (has("astro")) return "astro";
  return null;
}

function frameworkPort(framework: string): number {
  return FRAMEWORK_PORTS[framework] ?? 3000;
}

/**
 * Detect a preview command for a directory, following plan.md §20.1:
 * package.json dev/start scripts first (package manager from lockfiles),
 * then hono/bun server, then static HTML. Returns null when nothing is
 * detectable.
 */
export function detectPreviewCommand(dir: string): PreviewCommand | null {
  const pkg = readPackageJson(dir);
  if (pkg !== null) {
    const pm = detectPackageManager(dir);
    for (const scriptName of ["dev", "start"]) {
      const script = pkg.scripts[scriptName];
      if (script === undefined) continue;
      const framework = frameworkFromScript(script, pkg.deps);
      const frameworkKey =
        framework ?? (pkg.deps.has("hono") ? "hono" : pkg.deps.has("bun") ? "bun-server" : null);
      return {
        command: packageManagerRunCommand(pm, scriptName),
        framework: frameworkKey ?? "custom",
        defaultPort: frameworkKey !== null ? frameworkPort(frameworkKey) : 3000,
      };
    }
    // No dev/start script: hono or a Bun server entry.
    if (pkg.deps.has("hono") || pkg.deps.has("bun")) {
      return {
        command: ["bun", "run", "--hot", "src/index.ts"],
        framework: pkg.deps.has("hono") ? "hono" : "bun-server",
        defaultPort: 3000,
      };
    }
  }
  if (existsSync(join(dir, "index.html"))) {
    return { command: ["[builtin-static]"], framework: "static-html", defaultPort: 4173 };
  }
  return null;
}

function isStoredCommandValid(stored: StoredPreviewCommand): boolean {
  return (
    Array.isArray(stored.command) &&
    stored.command.length > 0 &&
    stored.command.every((part) => typeof part === "string" && part.length > 0)
  );
}

/**
 * Resolve the preview command for a worktree: a stored command from project
 * settings wins; otherwise detection runs. Throws PREVIEW_NO_COMMAND when
 * nothing is detectable.
 */
export function resolvePreviewCommand(
  dir: string,
  stored?: StoredPreviewCommand | null,
): PreviewCommand {
  if (stored !== null && stored !== undefined && isStoredCommandValid(stored)) {
    const storedFramework = stored.framework;
    const framework =
      typeof storedFramework === "string" && storedFramework.length > 0
        ? storedFramework
        : "custom";
    return {
      command: [...stored.command],
      framework,
      defaultPort: frameworkPort(framework),
    };
  }
  const detected = detectPreviewCommand(dir);
  if (detected !== null) return detected;
  throw new EkaError("PREVIEW_NO_COMMAND", `No preview command detected for ${dir}`, {
    details: { dir },
    remediation: "Set a preview command in project settings (stored, not re-inferred).",
  });
}
