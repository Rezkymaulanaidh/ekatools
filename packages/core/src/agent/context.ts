import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { runGit } from "../workspace/git";

export const COMPACT_AFTER_RATIO = 0.6;
export const KEEP_RECENT_OBSERVATIONS = 5;

export interface ContextFile {
  path: string;
  content: string;
}

export interface AssembleContextInput {
  worktree: string;
  task: {
    id: string;
    title: string;
    description: string;
    acceptance: string[];
    filesHint?: string[];
  };
  reviewNotes?: string[];
  observations?: Array<{ summary: string; at: number }>;
  contextWindowTokens?: number;
  usedTokens?: number;
  maxFileBytes?: number;
}

export interface AssembleContextResult {
  system: string;
  prompt: string;
  files: ContextFile[];
  compacted: boolean;
}

const DEFAULT_MAX_FILE_BYTES = 20 * 1024;

function readTextFile(path: string, maxBytes: number): string | null {
  try {
    const stats = statSync(path);
    if (!stats.isFile() || stats.size > maxBytes) return null;
    const buffer = readFileSync(path);
    if (buffer.includes(0)) return null;
    return buffer.toString("utf8");
  } catch {
    return null;
  }
}

export function assembleContext(input: AssembleContextInput): AssembleContextResult {
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const acceptance = input.task.acceptance.map((criterion) => `- ${criterion}`).join("\n");
  const reviewNotes =
    input.reviewNotes && input.reviewNotes.length > 0
      ? `\nReview notes (must be addressed):\n${input.reviewNotes.map((note) => `- ${note}`).join("\n")}\n`
      : "";
  const filesHint = (input.task.filesHint ?? []).filter((path) => path.length > 0);

  const files: ContextFile[] = [];
  const seen = new Set<string>();
  for (const hint of filesHint) {
    if (seen.has(hint)) continue;
    seen.add(hint);
    const target = join(input.worktree, hint);
    const content = readTextFile(target, maxFileBytes);
    if (content !== null) {
      files.push({ path: hint, content });
    }
  }

  const status = runGit(["status", "--porcelain=v1"], { cwd: input.worktree });
  const repoMap = status.ok ? status.stdout : "";
  const tracked = runGit(["ls-files"], { cwd: input.worktree });
  const fileList = tracked.ok
    ? tracked.stdout
        .split("\n")
        .filter((line) => line.length > 0)
        .slice(0, 200)
        .join("\n")
    : "";

  const observations = input.observations ?? [];
  const compacted =
    input.contextWindowTokens !== undefined &&
    input.usedTokens !== undefined &&
    input.usedTokens > input.contextWindowTokens * COMPACT_AFTER_RATIO;
  const recent = observations.slice(-KEEP_RECENT_OBSERVATIONS);
  const older = observations.slice(0, Math.max(0, observations.length - KEEP_RECENT_OBSERVATIONS));
  const observationText = [
    ...(compacted ? older.map((observation) => `- (earlier) ${observation.summary}`) : []),
    ...recent.map((observation) => `- ${observation.summary}`),
  ].join("\n");

  const system = [
    "You are implementing one task in an isolated git worktree.",
    "",
    "Rules:",
    "- Only modify files inside the worktree.",
    "- Read before you write. Match existing patterns and style.",
    "- Prefer the smallest change that satisfies the acceptance criteria.",
    "- Run the project's tests or type check after changes when available.",
    "- Do not add dependencies without stating why in your final summary.",
    "- Do not modify lockfiles unless a dependency changed.",
    "- Do not commit secrets, credentials, or environment values.",
    "- If a requirement is ambiguous, state the assumption you chose.",
    "- Finish with a summary: files changed, tests run, remaining risks.",
    "",
    'You respond with JSON tool calls: {"tool": "<name>", "input": {}}.',
    "Available tools: read_file, list_dir, search, write_file, edit_file, run_command, run_tests, git_status, finish.",
  ].join("\n");

  const prompt = [
    `Task ${input.task.id}: ${input.task.title}`,
    "",
    input.task.description,
    "",
    "Acceptance criteria (never trimmed):",
    acceptance,
    reviewNotes,
    files.length > 0
      ? `Task files:\n${files.map((file) => `--- ${file.path} ---\n${file.content}`).join("\n")}\n`
      : "",
    repoMap.length > 0 ? `Working tree status:\n${repoMap}\n` : "",
    fileList.length > 0 ? `Tracked files (first 200):\n${fileList}\n` : "",
    observations.length > 0 ? `Recent observations:\n${observationText}` : "",
    compactionNotice(compacted),
  ]
    .filter((part) => part.length > 0)
    .join("\n");

  return { system, prompt, files, compacted };
}

function compactionNotice(compacted: boolean): string {
  if (!compacted) return "";
  return "Context was compacted: earlier tool results are summarized. Acceptance criteria and review notes are always kept in full.";
}

export function worktreeFileCount(worktree: string): number {
  const tracked = runGit(["ls-files"], { cwd: worktree });
  if (!tracked.ok) return 0;
  return tracked.stdout.split("\n").filter((line) => line.length > 0).length;
}

export function worktreeFilePaths(worktree: string): string[] {
  const tracked = runGit(["ls-files"], { cwd: worktree });
  if (!tracked.ok) return [];
  return tracked.stdout
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => relative(worktree, join(worktree, line)));
}

export function fileExists(worktree: string, path: string): boolean {
  return existsSync(join(worktree, path));
}
