import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { MonorepoConfig, TaskDto } from "@ekatools/shared";

const IGNORED_DIRS = new Set([".git", ".ekatools", "build", "dist", "node_modules"]);
const MAX_SCAN_DEPTH = 3;
const MAX_CANDIDATE_DIRS = 400;
const MAX_PACKAGES = 100;

export type MonorepoRole = "app" | "package" | "workspace";
export type MonorepoSource = "configured" | "package-workspaces" | "pnpm-workspaces" | "scan";

export interface MonorepoPackage {
  id: string;
  name: string;
  dir: string;
  role: MonorepoRole;
  isApp: boolean;
  dependencies: string[];
  scripts: Record<string, string>;
}

export interface MonorepoInfo {
  rootPath: string;
  detected: boolean;
  source: MonorepoSource | "none";
  packages: MonorepoPackage[];
}

interface RawPackage {
  dir: string;
  id?: string;
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel.length === 0 || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug.length > 0 ? slug : "pkg";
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
  if (budget.visited >= MAX_CANDIDATE_DIRS || found.size >= MAX_PACKAGES) return;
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

function expandPatterns(rootReal: string, patterns: string[]): string[] {
  const found = new Set<string>();
  const budget = { visited: 0 };
  for (const rawPattern of patterns) {
    let pattern = rawPattern.trim().replace(/\\/g, "/");
    pattern = pattern.replace(/^\.\//, "").replace(/\/+$/, "");
    if (pattern.length === 0 || pattern.startsWith("!") || pattern.startsWith("/")) continue;
    if (pattern.split("/").some((part) => part === "..")) continue;
    const segments = pattern.split("/").filter((part) => part.length > 0 && part !== ".");
    if (segments.length === 0) continue;
    expandPatternSegments(rootReal, segments, 0, 0, found, budget);
  }
  return [...found]
    .filter((dir) => existsSync(join(dir, "package.json")))
    .filter((dir) => {
      try {
        const real = realpathSync(dir);
        return isWithinRoot(rootReal, real) && statSync(real).isDirectory();
      } catch {
        return false;
      }
    })
    .sort((a, b) => toPosix(a).localeCompare(toPosix(b)));
}

function rawPackages(
  rootPath: string,
  config?: MonorepoConfig,
): {
  source: MonorepoSource | "none";
  packages: RawPackage[];
} {
  const rootReal = realpathSync(rootPath);
  const configured = config?.packages ?? [];
  if (configured.length > 0) {
    const packageRoots: RawPackage[] = [];
    for (const entry of configured) {
      const dir = entry.dir.trim();
      if (dir.length === 0 || isAbsolute(dir) || dir.split(/[\\/]+/).includes("..")) continue;
      const abs = resolve(rootReal, dir);
      if (!existsSync(abs) || !isWithinRoot(rootReal, realpathSync(abs))) continue;
      if (!statSync(realpathSync(abs)).isDirectory()) continue;
      packageRoots.push({
        id: entry.id,
        dir: toPosix(relative(rootReal, realpathSync(abs))) || ".",
      });
    }
    return { source: "configured", packages: packageRoots };
  }

  const packagePatterns = workspacePatternsFromPackage(rootReal);
  const pnpmPatterns = workspacePatternsFromPnpm(rootReal);
  let source: MonorepoSource | "none" = "none";
  let patterns: string[] = [];
  if (packagePatterns.length > 0) {
    source = "package-workspaces";
    patterns = packagePatterns;
  } else if (pnpmPatterns.length > 0) {
    source = "pnpm-workspaces";
    patterns = pnpmPatterns;
  } else {
    source = "scan";
    patterns = ["apps/*", "packages/*", "workspaces/*"];
  }
  return {
    source,
    packages: expandPatterns(rootReal, patterns).map((dir) => ({
      dir: toPosix(relative(rootReal, dir)) || ".",
    })),
  };
}

function dependencyNames(pkg: Record<string, unknown> | null): string[] {
  if (pkg === null) return [];
  const names = new Set<string>();
  for (const field of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const value = pkg[field];
    if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
    for (const name of Object.keys(value as Record<string, unknown>)) names.add(name);
  }
  return [...names];
}

function readScripts(pkg: Record<string, unknown> | null): Record<string, string> {
  if (pkg === null) return {};
  const raw = pkg.scripts;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const scripts: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && value.trim().length > 0) scripts[key] = value;
  }
  return scripts;
}

function roleFor(dir: string, scripts: Record<string, string>): MonorepoRole {
  const first = dir.split("/")[0] ?? "";
  if (first === "apps") return "app";
  if (scripts.preview !== undefined || scripts.dev !== undefined || scripts.start !== undefined) {
    return "app";
  }
  if (first === "packages" || first === "libs") return "package";
  return "workspace";
}

/**
 * Detect monorepo packages from explicit config or workspace manifests.
 * Scanning is bounded and deterministic; non-monorepo roots return no packages.
 */
export function detectMonorepo(rootPath: string, config?: MonorepoConfig): MonorepoInfo {
  if (!existsSync(rootPath)) {
    return { rootPath, detected: false, source: "none", packages: [] };
  }
  const rootReal = realpathSync(rootPath);
  const { source, packages: raw } = rawPackages(rootReal, config);
  const usedIds = new Set<string>();
  const read: Array<{
    raw: RawPackage;
    id: string;
    name: string;
    scripts: Record<string, string>;
    role: MonorepoRole;
    rawDependencies: string[];
  }> = [];

  for (const entry of raw) {
    if (read.length >= MAX_PACKAGES) break;
    const abs = resolve(rootReal, entry.dir);
    const pkg = readJsonRecord(join(abs, "package.json"));
    const scripts = readScripts(pkg);
    const name =
      typeof pkg?.name === "string" && pkg.name.trim().length > 0
        ? pkg.name.trim()
        : entry.dir === "."
          ? basename(rootReal)
          : basename(entry.dir);
    const baseId = slugify(entry.id ?? (entry.dir === "." ? name : basename(entry.dir)));
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    read.push({
      raw: entry,
      id,
      name,
      scripts,
      role: roleFor(entry.dir, scripts),
      rawDependencies: dependencyNames(pkg),
    });
  }

  const idByName = new Map<string, string>();
  for (const item of read) {
    idByName.set(item.name, item.id);
    idByName.set(item.id, item.id);
  }

  const packages: MonorepoPackage[] = read.map((item) => ({
    id: item.id,
    name: item.name,
    dir: item.raw.dir,
    role: item.role,
    isApp: item.role === "app",
    dependencies: [
      ...new Set(
        item.rawDependencies
          .map((name) => idByName.get(name))
          .filter((id): id is string => id !== undefined && id !== item.id),
      ),
    ].sort(),
    scripts: item.scripts,
  }));

  const workspaceDeclared =
    workspacePatternsFromPackage(rootReal).length > 0 ||
    workspacePatternsFromPnpm(rootReal).length > 0;
  const detected =
    source === "configured" ? packages.length > 0 : workspaceDeclared || packages.length > 0;
  return { rootPath: rootReal, detected, source, packages };
}

function normalizeChangedFile(rootPath: string, file: string): string {
  let normalized = file.trim().replace(/\\/g, "/");
  if (normalized.length === 0) return "";
  if (isAbsolute(normalized)) {
    try {
      normalized = toPosix(relative(rootPath, normalized));
    } catch {
      return "";
    }
  }
  normalized = normalized.replace(/^\.\//, "").replace(/^\/+/, "");
  if (normalized === ".." || normalized.startsWith("../")) return "";
  return normalized;
}

function isRootAffectingFile(file: string): boolean {
  const lower = file.toLowerCase();
  if (file.includes("/")) return false;
  return (
    lower === "package.json" ||
    lower === "tsconfig.json" ||
    lower === "pnpm-workspace.yaml" ||
    lower === "lerna.json" ||
    lower === "turbo.json" ||
    lower === "nx.json" ||
    lower === "bunfig.toml" ||
    lower === "vite.config.ts" ||
    lower === "vite.config.js" ||
    lower === "vitest.config.ts" ||
    lower === "vitest.config.js" ||
    lower === "biome.json" ||
    lower === "biome.jsonc" ||
    lower.endsWith(".lock") ||
    lower === "bun.lock" ||
    lower === "bun.lockb" ||
    lower === "package-lock.json" ||
    lower === "pnpm-lock.yaml" ||
    lower === "yarn.lock"
  );
}

function packageForFile(packages: MonorepoPackage[], file: string): MonorepoPackage | null {
  let best: MonorepoPackage | null = null;
  for (const pkg of packages) {
    if (pkg.dir === ".") {
      if (best === null) best = pkg;
      continue;
    }
    if (file === pkg.dir || file.startsWith(`${pkg.dir}/`)) {
      if (best === null || pkg.dir.length > best.dir.length) best = pkg;
    }
  }
  return best;
}

/**
 * Return affected package ids for changed files, propagating through reverse
 * workspace dependencies. Root build/config changes affect every package.
 */
export function getAffectedPackages(info: MonorepoInfo, changedFiles: string[]): string[] {
  if (info.packages.length === 0) return [];
  const affected = new Set<string>();
  const files = changedFiles
    .map((file) => normalizeChangedFile(info.rootPath, file))
    .filter((file) => file.length > 0);
  for (const file of files) {
    if (isRootAffectingFile(file)) {
      return info.packages.map((pkg) => pkg.id);
    }
    const owner = packageForFile(info.packages, file);
    if (owner !== null) {
      affected.add(owner.id);
    } else {
      for (const pkg of info.packages) affected.add(pkg.id);
    }
  }
  const reverse = new Map<string, string[]>();
  for (const pkg of info.packages) {
    for (const dependency of pkg.dependencies) {
      const list = reverse.get(dependency) ?? [];
      list.push(pkg.id);
      reverse.set(dependency, list);
    }
  }
  const queue = [...affected];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) continue;
    for (const dependent of reverse.get(current) ?? []) {
      if (affected.has(dependent)) continue;
      affected.add(dependent);
      queue.push(dependent);
    }
  }
  return info.packages.filter((pkg) => affected.has(pkg.id)).map((pkg) => pkg.id);
}

export function getAffectedTestPackages(info: MonorepoInfo, changedFiles: string[]): string[] {
  const affected = new Set(getAffectedPackages(info, changedFiles));
  return info.packages
    .filter((pkg) => affected.has(pkg.id) && pkg.scripts.test !== undefined)
    .map((pkg) => pkg.id);
}

export function formatMonorepoContext(info: MonorepoInfo, changedFiles: string[]): string {
  if (info.packages.length === 0) return "";
  const affected = getAffectedPackages(info, changedFiles);
  const lines = ["Packages:"];
  for (const pkg of info.packages) {
    const marker = affected.includes(pkg.id) ? " (affected)" : "";
    const deps = pkg.dependencies.length > 0 ? `, depends on: ${pkg.dependencies.join(", ")}` : "";
    lines.push(`- ${pkg.id} [${pkg.role}] ${pkg.dir}${deps}${marker}`);
  }
  lines.push(
    affected.length > 0
      ? `Affected packages: ${affected.join(", ")}`
      : "Affected packages: none detected",
  );
  lines.push(
    "Scope changes to the affected packages, reuse their existing scripts and conventions, and run their package-level checks when available.",
  );
  return lines.join("\n");
}

export function buildMonorepoContext(
  rootPath: string,
  config: MonorepoConfig,
  changedFiles: string[],
): string {
  if (!config.enabled) return "";
  const info = detectMonorepo(rootPath, config);
  if (info.packages.length === 0) return "";
  return formatMonorepoContext(info, changedFiles);
}

function gitNames(cwd: string, args: string[]): string[] {
  try {
    const result = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    if (result.exitCode !== 0) return [];
    return new TextDecoder()
      .decode(result.stdout)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

/**
 * Collect changed files for a task from its base commit, dirty worktree, and
 * filesHint metadata. Paths are relative to the worktree.
 */
export function collectTaskChangedFiles(
  worktree: string,
  task: Pick<TaskDto, "baseSha" | "filesHint">,
): string[] {
  const base = task.baseSha ?? "HEAD";
  const files = new Set<string>(task.filesHint);
  for (const file of gitNames(worktree, ["diff", "--name-only", base])) files.add(file);
  for (const file of gitNames(worktree, ["ls-files", "--others", "--exclude-standard"]))
    files.add(file);
  return [...files].map((file) => file.replace(/\\/g, "/")).filter((file) => file.length > 0);
}
