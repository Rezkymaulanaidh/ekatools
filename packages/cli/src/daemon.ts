import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

export interface ResolveWebDistOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  moduleDir?: string;
}

function hasIndexHtml(dir: string): boolean {
  return existsSync(join(dir, "index.html"));
}

export function resolveWebDistPath(opts: ResolveWebDistOptions): string | undefined {
  const candidates: string[] = [];
  const envDist = opts.env.EKA_WEB_DIST?.trim();
  if (envDist && envDist.length > 0) {
    candidates.push(resolve(opts.cwd, envDist));
  }
  candidates.push(join(opts.cwd, "packages", "web", "dist"));

  const moduleDir = opts.moduleDir ?? import.meta.dir;
  candidates.push(join(moduleDir, "..", "..", "web", "dist"));
  candidates.push(join(moduleDir, "..", "..", "..", "packages", "web", "dist"));
  // Compiled binaries embed packages/web/dist with --asset; Bun places it at <moduleDir>/dist.
  candidates.push(join(moduleDir, "dist"));

  for (const candidate of candidates) {
    const absolute = resolve(candidate);
    if (hasIndexHtml(absolute)) return absolute;
  }
  return undefined;
}

export function formatOpenUrl(baseUrl: string, token: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set("token", token);
  return url.toString();
}

export interface OpenBrowserDeps {
  platform?: NodeJS.Platform;
  spawn?: typeof spawn;
}

export function defaultOpenBrowser(url: string, deps: OpenBrowserDeps = {}): void {
  const platform = deps.platform ?? process.platform;
  const spawnFn = deps.spawn ?? spawn;
  const command = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawnFn(command, args, { detached: true, stdio: "ignore" });
    child.unref();
  } catch {
    // Opening a browser is best effort; the printed URL remains usable.
  }
}
