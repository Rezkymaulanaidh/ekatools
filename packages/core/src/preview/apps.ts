import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { EkaError, type PreviewApp, type PreviewAppConfig } from "@ekatools/shared";
import { detectPreviewCommand } from "./detect";

const IGNORED_DIRS = new Set([".git", ".ekatools", "build", "dist", "node_modules"]);
const MAX_DISCOVERED_APPS = 20;
const MAX_SCAN_DEPTH = 3;
const MAX_CANDIDATE_DIRS = 400;
const APP_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export interface PreviewAppsConfig {
  apps?: PreviewAppConfig[] | null;
  command?: string | string[] | null;
  port?: number | null;
}

export interface PreviewAppDirectory {
  abs: string;
  rel: string;
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel.length === 0 || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function validationError(message: string, details?: unknown): EkaError {
  return new EkaError("VALIDATION_ERROR", message, {
    ...(details !== undefined ? { details } : {}),
  });
}

/**
 * Resolve a configured or automatic app directory and verify that its real
 * path stays inside the worktree (symlink escapes are rejected).
 */
export function resolveAppDirectory(worktree: string, dir: string): PreviewAppDirectory {
  const trimmed = dir.trim();
  if (trimmed.length === 0) {
    throw validationError("Preview app directory cannot be empty", { dir });
  }
  if (isAbsolute(trimmed)) {
    throw validationError(`Preview app directory must be relative: ${dir}`, { dir });
  }
  if (trimmed.split(/[\\/]+/).some((segment) => segment === "..")) {
    throw validationError(`Preview app directory cannot traverse outside the worktree: ${dir}`, {
      dir,
    });
  }
  if (!existsSync(worktree)) {
    throw validationError(`Preview worktree does not exist: ${worktree}`, { worktree });
  }
  const rootReal = realpathSync(worktree);
  const candidate = resolve(rootReal, trimmed);
  if (!existsSync(candidate)) {
    throw validationError(`Preview app directory does not exist: ${dir}`, { dir });
  }
  const candidateReal = realpathSync(candidate);
  if (!isWithinRoot(rootReal, candidateReal)) {
    throw validationError(`Preview app directory escapes the worktree: ${dir}`, { dir });
  }
  if (!statSync(candidateReal).isDirectory()) {
    throw validationError(`Preview app directory is not a directory: ${dir}`, { dir });
  }
  const rel = toPosix(relative(rootReal, candidateReal)) || ".";
  return { abs: candidateReal, rel };
}

function normalizeAutoDir(rel: string): string {
  const segments = rel
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part.length > 0 && part !== ".");
  if (segments.length === 0) return ".";
  return segments.join("/");
}

function splitLegacyCommand(command: string | string[] | null | undefined): string[] | null {
  if (command === null || command === undefined) return null;
  if (Array.isArray(command)) {
    const parts = command.map((part) => part.trim()).filter(Boolean);
    return parts.length > 0 ? parts : null;
  }
  const trimmed = command.trim();
  if (trimmed.length === 0) return null;
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (const char of trimmed) {
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (/\s/.test(char)) {
      if (current.length > 0) {
        parts.push(current);
        current = "";
      }
    } else {
      current += char;
    }
  }
  if (current.length > 0) parts.push(current);
  return parts.length > 0 ? parts : null;
}

function validatePort(port: number | null | undefined, label: string): number | null {
  if (port === null || port === undefined) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw validationError(`Preview app ${label} has an invalid port: ${String(port)}`, { port });
  }
  return port;
}

function configuredApps(rootReal: string, apps: PreviewAppConfig[]): PreviewApp[] {
  const seenIds = new Set<string>();
  const result: PreviewApp[] = [];
  for (const app of apps) {
    const id = app.id.trim();
    if (!APP_ID_PATTERN.test(id)) {
      throw validationError(`Preview app id must be a lowercase slug: ${app.id}`, { id: app.id });
    }
    if (seenIds.has(id)) {
      throw validationError(`Duplicate preview app id: ${id}`, { id });
    }
    seenIds.add(id);
    const label = app.label.trim();
    if (label.length === 0) {
      throw validationError(`Preview app ${id} must have a label`, { id });
    }
    const rawDir = app.dir.trim();
    if (rawDir.length === 0) {
      throw validationError(`Preview app ${id} must have a directory`, { id });
    }
    if (isAbsolute(rawDir)) {
      throw validationError(`Preview app directory must be relative: ${app.dir}`, { dir: app.dir });
    }
    const dir = normalizeAutoDir(rawDir);
    const resolved = resolveAppDirectory(rootReal, dir);
    const detected = detectPreviewCommand(resolved.abs);
    const configuredCommand =
      app.command === null || app.command.length === 0
        ? null
        : app.command.map((part) => part.trim()).filter(Boolean);
    if (configuredCommand !== null && configuredCommand.length === 0) {
      throw validationError(`Preview app ${id} has an empty command`, { id });
    }
    const command = configuredCommand ?? detected?.command ?? null;
    if (command === null) {
      throw validationError(`Preview app ${id} has no preview command and none was detected`, {
        id,
        dir: resolved.rel,
      });
    }
    const port = validatePort(app.port, id);
    result.push({
      id,
      label,
      dir: resolved.rel,
      framework: configuredCommand !== null ? "custom" : (detected?.framework ?? "custom"),
      command,
      defaultPort: port ?? detected?.defaultPort ?? 3000,
    });
  }
  return result;
}

function readJsonRecord(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function workspacePatternsFromPackage(root: string): string[] {
  const pkg = readJsonRecord(join(root, "package.json"));
  if (pkg === null) return [];
  const patterns: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === "string") patterns.push(value);
    else if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === "string") patterns.push(entry);
      }
    }
  };
  add(pkg.workspaces);
  if (
    typeof pkg.workspaces === "object" &&
    pkg.workspaces !== null &&
    !Array.isArray(pkg.workspaces)
  ) {
    add((pkg.workspaces as Record<string, unknown>).packages);
  }
  add(pkg.workspace);
  return patterns;
}

function workspacePatternsFromPnpm(root: string): string[] {
  const path = join(root, "pnpm-workspace.yaml");
  if (!existsSync(path)) return [];
  const patterns: string[] = [];
  let inPackages = false;
  try {
    for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
      const withoutComment = rawLine.replace(/#.*$/, "");
      if (withoutComment.trim().length === 0) continue;
      const topLevel = /^([A-Za-z0-9_-]+):\s*$/.exec(withoutComment);
      if (topLevel !== null) {
        inPackages = topLevel[1] === "packages";
        continue;
      }
      if (!inPackages) continue;
      const item = /^\s*-\s*(.+?)\s*$/.exec(withoutComment);
      if (item === null) {
        if (!/^\s/.test(withoutComment)) inPackages = false;
        continue;
      }
      let value = item[1]?.trim() ?? "";
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (value.length > 0 && !value.startsWith("!")) patterns.push(value);
    }
  } catch {
    return [];
  }
  return patterns;
}

interface DirEntry {
  name: string;
  path: string;
}

function listChildDirs(dir: string): DirEntry[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !IGNORED_DIRS.has(entry.name))
      .map((entry) => ({ name: entry.name, path: join(dir, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

function expandPatternSegments(
  current: string,
  segments: string[],
  index: number,
  depth: number,
  found: Set<string>,
  budget: { visited: number },
): void {
  if (budget.visited >= MAX_CANDIDATE_DIRS) return;
  if (index >= segments.length) {
    found.add(current);
    return;
  }
  if (depth > MAX_SCAN_DEPTH) return;
  const segment = segments[index] ?? "";
  if (segment === "**") {
    expandPatternSegments(current, segments, index + 1, depth, found, budget);
    for (const child of listChildDirs(current)) {
      budget.visited += 1;
      if (depth + 1 > MAX_SCAN_DEPTH) continue;
      expandPatternSegments(child.path, segments, index, depth + 1, found, budget);
    }
    return;
  }
  if (segment === "*") {
    for (const child of listChildDirs(current)) {
      budget.visited += 1;
      if (depth + 1 > MAX_SCAN_DEPTH) continue;
      expandPatternSegments(child.path, segments, index + 1, depth + 1, found, budget);
    }
    return;
  }
  if (segment.length === 0 || segment === ".") {
    expandPatternSegments(current, segments, index + 1, depth, found, budget);
    return;
  }
  const target = join(current, segment);
  try {
    const info = lstatSync(target);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
  } catch {
    return;
  }
  budget.visited += 1;
  if (depth + 1 > MAX_SCAN_DEPTH) return;
  expandPatternSegments(target, segments, index + 1, depth + 1, found, budget);
}

function discoverCandidateDirs(rootReal: string): string[] {
  const patterns = [
    ...workspacePatternsFromPackage(rootReal),
    ...workspacePatternsFromPnpm(rootReal),
    "apps/*",
    "packages/*",
    "workspaces/*",
  ];
  const found = new Set<string>();
  const budget = { visited: 0 };
  for (const rawPattern of patterns) {
    let pattern = rawPattern.trim().replace(/\\/g, "/");
    if (pattern.length === 0) continue;
    pattern = pattern.replace(/^\.\//, "").replace(/\/+$/, "");
    if (pattern.startsWith("!") || pattern.startsWith("/")) continue;
    const segments = pattern.split("/").filter((part) => part.length > 0 && part !== ".");
    if (segments.length === 0 || segments.some((part) => part === "..")) continue;
    expandPatternSegments(rootReal, segments, 0, 0, found, budget);
  }
  return [...found].sort((a, b) => toPosix(a).localeCompare(toPosix(b)));
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug.length > 0 ? slug : "app";
}

function allocateAppId(base: string, used: Set<string>): string {
  const normalized = slugify(base);
  const candidate = /^[a-z0-9]/.test(normalized) ? normalized : `app-${normalized}`;
  let id = candidate;
  let suffix = 2;
  while (used.has(id)) {
    const tail = `-${suffix}`;
    id = `${candidate.slice(0, 48 - tail.length)}${tail}`;
    suffix += 1;
  }
  used.add(id);
  return id;
}

function autoDetectedApps(rootReal: string, config: PreviewAppsConfig | undefined): PreviewApp[] {
  const result: PreviewApp[] = [];
  const used = new Set<string>();
  const rootDetected = detectPreviewCommand(rootReal);
  const legacyCommand = splitLegacyCommand(config?.command);
  const legacyPort = validatePort(config?.port, "root");
  if (rootDetected !== null || legacyCommand !== null) {
    const command = legacyCommand ?? rootDetected?.command;
    if (command !== undefined && command !== null) {
      used.add("root");
      result.push({
        id: "root",
        label: "Root",
        dir: ".",
        framework: legacyCommand !== null ? "custom" : (rootDetected?.framework ?? "custom"),
        command,
        defaultPort: legacyPort ?? rootDetected?.defaultPort ?? 3000,
      });
    }
  }

  for (const candidate of discoverCandidateDirs(rootReal)) {
    if (result.length >= MAX_DISCOVERED_APPS) break;
    const candidateReal = realpathSync(candidate);
    if (candidateReal === rootReal || !isWithinRoot(rootReal, candidateReal)) continue;
    let isDirectory = false;
    try {
      isDirectory = statSync(candidateReal).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) continue;
    const detected = detectPreviewCommand(candidateReal);
    if (detected === null) continue;
    const rel = toPosix(relative(rootReal, candidateReal));
    if (rel.length === 0) continue;
    const label = basename(candidateReal) || rel;
    result.push({
      id: allocateAppId(label, used),
      label,
      dir: rel,
      framework: detected.framework,
      command: detected.command,
      defaultPort: detected.defaultPort,
    });
  }
  return result;
}

/**
 * Detect previewable apps for a worktree. Explicitly configured apps take
 * precedence; otherwise root and workspace directories are scanned
 * deterministically (bounded to 20 apps).
 */
export function detectPreviewApps(
  worktree: string,
  previewConfig?: PreviewAppsConfig,
): PreviewApp[] {
  if (!existsSync(worktree)) {
    throw validationError(`Preview worktree does not exist: ${worktree}`, { worktree });
  }
  const rootReal = realpathSync(worktree);
  const configured = previewConfig?.apps ?? [];
  if (configured.length > 0) return configuredApps(rootReal, configured);
  return autoDetectedApps(rootReal, previewConfig);
}
