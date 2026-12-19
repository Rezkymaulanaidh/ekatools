import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DetectionReport } from "@ekatools/shared";

interface GitResult {
  ok: boolean;
  stdout: string;
}

function runGit(rootPath: string, args: string[]): GitResult {
  try {
    const proc = Bun.spawnSync(["git", "-C", rootPath, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      ok: proc.exitCode === 0,
      stdout: proc.stdout.toString().trim(),
    };
  } catch {
    return { ok: false, stdout: "" };
  }
}

function detectPackageManager(rootPath: string): DetectionReport["packageManager"] {
  if (existsSync(join(rootPath, "bun.lock")) || existsSync(join(rootPath, "bun.lockb"))) {
    return "bun";
  }
  if (existsSync(join(rootPath, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(rootPath, "yarn.lock"))) return "yarn";
  if (existsSync(join(rootPath, "package-lock.json"))) return "npm";
  return null;
}

function collectDependencies(pkg: unknown): Set<string> {
  const dependencies = new Set<string>();
  if (typeof pkg !== "object" || pkg === null) return dependencies;
  const record = pkg as Record<string, unknown>;
  for (const field of ["dependencies", "devDependencies"]) {
    const value = record[field];
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      for (const key of Object.keys(value)) {
        dependencies.add(key);
      }
    }
  }
  return dependencies;
}

function detectFramework(dependencies: Set<string>): DetectionReport["framework"] {
  if (dependencies.has("next")) return "next";
  if (dependencies.has("astro")) return "astro";
  if (
    dependencies.has("remix") ||
    [...dependencies].some((dependency) => dependency.startsWith("@remix-run/"))
  ) {
    return "remix";
  }
  if (dependencies.has("@sveltejs/kit")) return "sveltekit";
  if (dependencies.has("vite")) return "vite";
  if (dependencies.has("hono")) return "hono";
  return "unknown";
}

export function detectProject(rootPath: string): DetectionReport {
  const workTree = runGit(rootPath, ["rev-parse", "--is-inside-work-tree"]);
  const isRepo = workTree.ok && workTree.stdout === "true";

  let branch: string | null = null;
  let headSha: string | null = null;
  let dirty = false;
  if (isRepo) {
    const branchResult = runGit(rootPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    branch = branchResult.ok && branchResult.stdout.length > 0 ? branchResult.stdout : null;

    const headResult = runGit(rootPath, ["rev-parse", "HEAD"]);
    headSha = headResult.ok && headResult.stdout.length > 0 ? headResult.stdout : null;

    const statusResult = runGit(rootPath, ["status", "--porcelain"]);
    dirty = statusResult.ok && statusResult.stdout.length > 0;
  }

  const packageJsonPath = join(rootPath, "package.json");
  const packageJson = existsSync(packageJsonPath);
  let dependencies = new Set<string>();
  if (packageJson) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, "utf8"));
      dependencies = collectDependencies(parsed);
    } catch {
      dependencies = new Set();
    }
  }

  const testRunner: DetectionReport["testRunner"] = dependencies.has("vitest")
    ? "vitest"
    : dependencies.has("jest")
      ? "jest"
      : null;

  return {
    git: { isRepo, branch, headSha, dirty },
    packageManager: detectPackageManager(rootPath),
    framework: detectFramework(dependencies),
    testRunner,
    packageJson,
  };
}
