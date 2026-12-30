import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { TaskDto, TaskStatus } from "@ekatools/shared";

export interface ModuleMapNode {
  id: string;
  path: string;
  kind: "file" | "package";
}

export interface ModuleMapEdge {
  from: string;
  to: string;
  kind: "import" | "package";
}

export interface ModuleMap {
  nodes: ModuleMapNode[];
  edges: ModuleMapEdge[];
  truncated: boolean;
}

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const IGNORED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  ".git",
  ".ekatools",
  "coverage",
  "test-fixtures",
]);
const LOCKFILES = new Set([
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);
const RESOLVE_CANDIDATES = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  "/index.ts",
  "/index.tsx",
  "/index.js",
];
const DEFAULT_MAX_FILES = 400;
const MAX_PACKAGE_NODES = 20;

const IMPORT_PATTERNS: RegExp[] = [
  /(?:^|\n)\s*import\s+(?:type\s+)?[\s\S]*?\s+from\s*["']([^"']+)["']/g,
  /(?:^|\n)\s*import\s*["']([^"']+)["']/g,
  /(?:^|\n)\s*export\s+(?:type\s+)?[\s\S]*?\s+from\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
];

function isIgnoredDirectory(name: string): boolean {
  return IGNORED_DIRECTORIES.has(name) || name.startsWith(".");
}

function isLockfile(name: string): boolean {
  return LOCKFILES.has(name);
}

function hasSourceExtension(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot === -1) return false;
  return SOURCE_EXTENSIONS.has(name.slice(dot));
}

function importSpecifiers(source: string): string[] {
  const specifiers = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0;
    let match = pattern.exec(source);
    while (match !== null) {
      const specifier = match[1];
      if (specifier !== undefined && specifier.length > 0) specifiers.add(specifier);
      match = pattern.exec(source);
    }
  }
  return [...specifiers];
}

function packageNameFromSpecifier(specifier: string): string {
  const withoutQuery = specifier.split("?")[0] ?? specifier;
  const parts = withoutQuery.split("/");
  if (withoutQuery.startsWith("@")) {
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : withoutQuery;
  }
  return parts[0] ?? withoutQuery;
}

function isWithinRoot(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

function canonicalPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function resolveRelative(fromFile: string, specifier: string, root: string): string | null {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return null;
  const base = resolve(fromFile, "..", specifier);
  for (const candidate of RESOLVE_CANDIDATES) {
    const resolved = `${base}${candidate}`;
    try {
      if (!statSync(resolved).isFile()) continue;
      const real = realpathSync(resolved);
      if (isWithinRoot(root, real)) return real;
    } catch {
      // Candidate does not exist or cannot be resolved; try the next one.
    }
  }
  return null;
}

function walkSources(root: string, maxFiles: number): { paths: string[]; truncated: boolean } {
  const paths: string[] = [];
  let truncated = false;

  const visit = (dir: string): void => {
    if (truncated) return;
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      if (isLockfile(entry)) continue;
      const full = join(dir, entry);
      let linkStats: import("node:fs").Stats;
      try {
        linkStats = lstatSync(full);
      } catch {
        continue;
      }
      // Never follow symlinks: they can escape the project root or create cycles.
      if (linkStats.isSymbolicLink()) continue;
      if (linkStats.isDirectory()) {
        if (!isIgnoredDirectory(entry)) visit(full);
        continue;
      }
      if (!linkStats.isFile() || !hasSourceExtension(entry)) continue;
      if (paths.length >= maxFiles) {
        truncated = true;
        return;
      }
      paths.push(full);
    }
  };

  visit(root);
  return { paths, truncated };
}

export async function scanModuleMap(
  rootPath: string,
  opts: { maxFiles?: number } = {},
): Promise<ModuleMap> {
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;
  const requestedRoot = resolve(rootPath);
  const root = canonicalPath(requestedRoot) ?? requestedRoot;
  const { paths, truncated } = walkSources(root, maxFiles);

  const sortedPaths = paths.map((path) => relative(root, path).split("\\").join("/")).sort();
  const nodes = sortedPaths.map<ModuleMapNode>((path) => ({
    id: path,
    path,
    kind: "file",
  }));
  const edges: ModuleMapEdge[] = [];
  const packageIds = new Set<string>();
  const absoluteByRelative = new Map(
    paths.map((path) => [relative(root, path).split("\\").join("/"), path]),
  );

  for (const from of sortedPaths) {
    const absolutePath = absoluteByRelative.get(from);
    if (absolutePath === undefined) continue;
    let source: string;
    try {
      source = readFileSync(absolutePath, "utf8");
    } catch {
      continue;
    }
    for (const specifier of importSpecifiers(source)) {
      const resolved = resolveRelative(absolutePath, specifier, root);
      if (resolved !== null) {
        const to = relative(root, resolved).split("\\").join("/");
        if (to !== from) edges.push({ from, to, kind: "import" });
        continue;
      }
      if (specifier.startsWith(".") || specifier.startsWith("/")) continue;
      const name = packageNameFromSpecifier(specifier);
      const id = `pkg:${name}`;
      packageIds.add(id);
      edges.push({ from, to: id, kind: "package" });
    }
  }

  for (const id of [...packageIds].sort()) {
    nodes.push({ id, path: id.slice(4), kind: "package" });
  }

  return { nodes, edges, truncated };
}

function mermaidId(id: string): string {
  const sanitized = id.replace(/[^A-Za-z0-9_]/g, "_");
  return sanitized.length === 0 ? "M_" : sanitized;
}

function packageEdgeCounts(map: ModuleMap): Map<string, number> {
  const counts = new Map<string, number>();
  for (const edge of map.edges) {
    if (edge.kind !== "package") continue;
    counts.set(edge.to, (counts.get(edge.to) ?? 0) + 1);
  }
  return counts;
}

export function moduleMapMermaid(map: ModuleMap): string {
  if (map.nodes.length === 0) {
    return 'flowchart LR\n  EMPTY["No modules found"]';
  }
  const counts = packageEdgeCounts(map);
  const visiblePackageIds = new Set(
    [...counts.entries()]
      .sort((a, b) => (b[1] === a[1] ? (a[0] < b[0] ? -1 : 1) : b[1] - a[1]))
      .slice(0, MAX_PACKAGE_NODES)
      .map(([id]) => id),
  );
  const lines = ["flowchart LR"];
  for (const node of map.nodes) {
    if (node.kind === "package" && !visiblePackageIds.has(node.id)) continue;
    lines.push(`  ${mermaidId(node.id)}["${node.path}"]`);
  }
  for (const edge of map.edges) {
    if (edge.kind === "package" && !visiblePackageIds.has(edge.to)) continue;
    lines.push(`  ${mermaidId(edge.from)} --> ${mermaidId(edge.to)}`);
  }
  return lines.join("\n");
}

export interface ProgressSummary {
  counts: Record<TaskStatus, number>;
  total: number;
  done: number;
  percent: number;
  blocked: number;
  ready: number;
  nextTask: TaskDto | null;
}

const EMPTY_COUNTS: Record<TaskStatus, number> = {
  backlog: 0,
  ready: 0,
  running: 0,
  review: 0,
  changes: 0,
  done: 0,
  blocked: 0,
  failed: 0,
  cancelled: 0,
};

export function progressSummary(tasks: TaskDto[]): ProgressSummary {
  const counts: Record<TaskStatus, number> = { ...EMPTY_COUNTS };
  let readyTasks: TaskDto[] = [];
  for (const task of tasks) {
    counts[task.status] = (counts[task.status] ?? 0) + 1;
    if (task.status === "ready") readyTasks = [...readyTasks, task];
  }
  const total = tasks.length;
  const done = counts.done ?? 0;
  readyTasks = readyTasks.sort((a, b) =>
    a.priority === b.priority ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.priority - b.priority,
  );
  return {
    counts,
    total,
    done,
    percent: total === 0 ? 0 : Math.floor((done / total) * 100),
    blocked: counts.blocked ?? 0,
    ready: counts.ready ?? 0,
    nextTask: readyTasks[0] ?? null,
  };
}
