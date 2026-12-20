import { EkaError } from "@ekatools/shared";

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface RunGitOptions {
  cwd: string;
  allowFailure?: boolean;
}

export interface GitStatus {
  branch: string | null;
  headSha: string | null;
  dirty: boolean;
  dirtyFiles: string[];
}

export interface WorktreeEntry {
  path: string;
  branch: string | null;
  head: string | null;
  bare: boolean;
}

function unquotePorcelainPath(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "string") return parsed;
    } catch {
      // Fall through to a simple unquote for non-JSON escapes.
    }
    return raw.slice(1, -1);
  }
  return raw;
}

export function parsePorcelainFiles(stdout: string): string[] {
  const files: string[] = [];
  for (const line of stdout.split("\n")) {
    if (line.length < 4) continue;
    const body = line.slice(3);
    const arrowIndex = body.indexOf(" -> ");
    const pathPart = arrowIndex >= 0 ? body.slice(arrowIndex + 4) : body;
    const cleaned = unquotePorcelainPath(pathPart.trim());
    if (cleaned.length > 0) files.push(cleaned);
  }
  return files;
}

function gitFailure(args: string[], result: GitResult): EkaError {
  const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`;
  return new EkaError("INTERNAL_ERROR", `git ${args[0] ?? "command"} failed: ${detail}`, {
    details: { args, exitCode: result.exitCode, stderr: result.stderr.trim() },
    remediation: `Inspect the repository state and rerun \`git ${args.join(" ")}\`.`,
  });
}

export function runGit(args: string[], opts: RunGitOptions): GitResult {
  let result: GitResult;
  try {
    const proc = Bun.spawnSync(["git", ...args], {
      cwd: opts.cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const exitCode = proc.exitCode ?? (proc.success ? 0 : -1);
    result = {
      ok: exitCode === 0,
      stdout: proc.stdout.toString(),
      stderr: proc.stderr.toString(),
      exitCode,
    };
  } catch (error) {
    result = {
      ok: false,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      exitCode: -1,
    };
  }
  if (!result.ok && opts.allowFailure === false) {
    throw gitFailure(args, result);
  }
  return result;
}

export function runGitChecked(args: string[], opts: { cwd: string }): GitResult {
  return runGit(args, { cwd: opts.cwd, allowFailure: false });
}

export function isGitRepository(rootPath: string): boolean {
  const result = runGit(["rev-parse", "--is-inside-work-tree"], { cwd: rootPath });
  return result.ok && result.stdout.trim() === "true";
}

export function getGitStatus(rootPath: string): GitStatus {
  if (!isGitRepository(rootPath)) {
    return { branch: null, headSha: null, dirty: false, dirtyFiles: [] };
  }
  const branchResult = runGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: rootPath });
  const branchName = branchResult.ok ? branchResult.stdout.trim() : "";
  const branch = branchName.length > 0 && branchName !== "HEAD" ? branchName : null;

  const headResult = runGit(["rev-parse", "--verify", "HEAD"], { cwd: rootPath });
  const headSha = headResult.ok ? headResult.stdout.trim() : null;

  const statusResult = runGit(["status", "--porcelain=v1"], { cwd: rootPath });
  const dirtyFiles = statusResult.ok ? parsePorcelainFiles(statusResult.stdout) : [];
  return { branch, headSha, dirty: dirtyFiles.length > 0, dirtyFiles };
}

export function resolveCommit(rootPath: string, ref: string): string {
  const result = runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    cwd: rootPath,
  });
  const sha = result.stdout.trim();
  if (!result.ok || sha.length === 0) {
    throw new EkaError("VALIDATION_ERROR", `Cannot resolve git ref "${ref}" in ${rootPath}`, {
      details: { ref, rootPath },
      remediation: `Verify the ref exists with \`git rev-parse ${ref}\` or choose an existing base branch.`,
    });
  }
  return sha;
}

export function resolveBaseRef(rootPath: string, preferred?: string): string {
  if (preferred !== undefined) {
    const check = runGit(["rev-parse", "--verify", "--quiet", `${preferred}^{commit}`], {
      cwd: rootPath,
    });
    if (!check.ok) {
      throw new EkaError(
        "VALIDATION_ERROR",
        `Base ref "${preferred}" does not exist in ${rootPath}`,
        {
          details: { baseRef: preferred, rootPath },
          remediation: `Create the ref or pass an existing branch/commit with --base <ref> (missing: ${preferred}).`,
        },
      );
    }
    return preferred;
  }

  for (const candidate of ["main", "master"]) {
    const check = runGit(["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`], {
      cwd: rootPath,
    });
    if (check.ok) return candidate;
  }

  const status = getGitStatus(rootPath);
  if (status.branch !== null) return status.branch;

  throw new EkaError("VALIDATION_ERROR", `No base branch could be resolved in ${rootPath}`, {
    details: { rootPath },
    remediation:
      "Create an initial commit on a branch such as main, or pass an existing ref with --base <ref>.",
  });
}

export function branchExists(rootPath: string, branch: string): boolean {
  const result = runGit(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
    cwd: rootPath,
  });
  return result.ok;
}

export function listLocalBranches(rootPath: string): string[] {
  const result = runGit(["branch", "--format=%(refname:short)"], { cwd: rootPath });
  if (!result.ok) return [];
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function listWorktrees(rootPath: string): WorktreeEntry[] {
  const result = runGit(["worktree", "list", "--porcelain"], { cwd: rootPath });
  if (!result.ok) return [];
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  for (const line of result.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (current) entries.push(current);
      current = {
        path: line.slice("worktree ".length).trim(),
        branch: null,
        head: null,
        bare: false,
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("HEAD ")) current.head = line.slice("HEAD ".length).trim();
    if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length).trim();
      current.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
    }
    if (line.trim() === "bare") current.bare = true;
  }
  if (current) entries.push(current);
  return entries;
}

export function findWorktree(rootPath: string, worktreePath: string): WorktreeEntry | undefined {
  const target = worktreePath;
  return listWorktrees(rootPath).find((entry) => entry.path === target);
}
