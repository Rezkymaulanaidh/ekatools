import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { TaskDto } from "@ekatools/shared";
import {
  type ApprovalDecision,
  type DiffFile,
  type DiffHunk,
  EKATOOLS_DIR,
  EkaError,
  isSafeRelativePath,
  type TaskDiff,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import type { ProjectRow } from "../db/repositories/projects";
import type { Database } from "../db/schema";
import { isGitRepository, resolveCommit, runGitChecked } from "./git";

export interface ParsedDiff {
  files: DiffFile[];
  additions: number;
  deletions: number;
}

export interface ParseUnifiedDiffOptions {
  binarySizes?: Record<string, number>;
}

export interface ParsedDiffInternal extends ParsedDiff {
  raw: string;
}

export interface TaskDiffInput {
  db: Kysely<Database>;
  project: ProjectRow;
  task: TaskDto;
}

export interface ApprovedPatchResult {
  patch: string;
  approvedFiles: string[];
  rejectedFiles: string[];
  approvedHunks: Record<string, string[] | "all">;
}

interface FileMeta {
  rawSection: string;
  headerLines: string[];
}

const fileMeta = new WeakMap<DiffFile, FileMeta>();

function metaFor(file: DiffFile): FileMeta | undefined {
  return fileMeta.get(file);
}

export function hunkIdFor(
  path: string,
  oldStart: number,
  oldLines: number,
  newStart: number,
  newLines: number,
): string {
  const digest = createHash("sha256")
    .update(
      [path, String(oldStart), String(oldLines), String(newStart), String(newLines)].join("\0"),
    )
    .digest("hex");
  return `h_${digest.slice(0, 12)}`;
}

function parseGitHeaderPaths(line: string): { oldPath: string; newPath: string } | null {
  if (!line.startsWith("diff --git ")) return null;
  const rest = line.slice("diff --git ".length);
  const separator = rest.indexOf(" b/");
  if (separator <= 0) return null;
  let oldPart = rest.slice(0, separator);
  const newPart = rest.slice(separator + 3);
  if (oldPart.startsWith("a/")) oldPart = oldPart.slice(2);
  if (oldPart.length === 0 || newPart.length === 0) return null;
  return { oldPath: oldPart, newPath: newPart };
}

function stripPrefix(value: string, prefix: string): string {
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

function parseHunkHeader(line: string): {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
} | null {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
  if (!match) return null;
  return {
    oldStart: Number(match[1]),
    oldLines: match[2] !== undefined ? Number(match[2]) : 1,
    newStart: Number(match[3]),
    newLines: match[4] !== undefined ? Number(match[4]) : 1,
  };
}

function parseFileSection(
  sectionLines: string[],
  opts: ParseUnifiedDiffOptions,
  isLastSection: boolean,
): { file: DiffFile; meta: FileMeta; additions: number; deletions: number } | null {
  const firstLine = sectionLines[0];
  if (!firstLine?.startsWith("diff --git ")) return null;
  const headerPaths = parseGitHeaderPaths(firstLine);
  let oldHeaderPath: string | null = headerPaths?.oldPath ?? null;
  let newHeaderPath: string | null = headerPaths?.newPath ?? null;

  let change: DiffFile["change"] = "modified";
  let sawRenameFrom: string | null = null;
  let sawRenameTo: string | null = null;
  let binary = false;
  let binaryLiteralSize: number | null = null;
  let sawNewFileMode = false;
  let sawDeletedFileMode = false;
  let sawOldNull = false;
  let sawNewNull = false;

  const headerLines: string[] = [firstLine];
  const hunks: DiffHunk[] = [];
  const usedIds = new Map<string, number>();
  let currentHunk: DiffHunk | null = null;
  let additions = 0;
  let deletions = 0;
  let inBinaryPayload = false;

  for (let index = 1; index < sectionLines.length; index += 1) {
    const line = sectionLines[index] ?? "";

    if (inBinaryPayload) {
      const literal = /^literal (\d+)$/.exec(line);
      if (literal && binaryLiteralSize === null) binaryLiteralSize = Number(literal[1]);
      continue;
    }

    if (currentHunk) {
      if (line.startsWith("@@ ")) {
        // Fall through and parse the next hunk header below.
      } else if (line.startsWith("diff --git ")) {
        break;
      } else if (line.startsWith("GIT binary patch")) {
        binary = true;
        inBinaryPayload = true;
        continue;
      } else if (line.length === 0) {
        continue;
      } else {
        currentHunk.lines.push(line);
        if (line.startsWith("+")) additions += 1;
        else if (line.startsWith("-")) deletions += 1;
        continue;
      }
    }

    if (line.startsWith("@@ ")) {
      const parsed = parseHunkHeader(line);
      if (!parsed) continue;
      const provisionalPath = newHeaderPath ?? oldHeaderPath ?? "";
      const baseId = hunkIdFor(
        provisionalPath,
        parsed.oldStart,
        parsed.oldLines,
        parsed.newStart,
        parsed.newLines,
      );
      const priorCount = usedIds.get(baseId) ?? 0;
      usedIds.set(baseId, priorCount + 1);
      const id = priorCount === 0 ? baseId : `${baseId}-${priorCount + 1}`;
      currentHunk = {
        id,
        header: line,
        oldStart: parsed.oldStart,
        oldLines: parsed.oldLines,
        newStart: parsed.newStart,
        newLines: parsed.newLines,
        lines: [],
      };
      hunks.push(currentHunk);
      continue;
    }

    if (line.startsWith("GIT binary patch")) {
      binary = true;
      inBinaryPayload = true;
      continue;
    }

    if (line.startsWith("Binary files ") && line.endsWith(" differ")) {
      binary = true;
      headerLines.push(line);
      continue;
    }

    if (line.startsWith("new file mode ")) {
      sawNewFileMode = true;
      headerLines.push(line);
      continue;
    }
    if (line.startsWith("deleted file mode ")) {
      sawDeletedFileMode = true;
      headerLines.push(line);
      continue;
    }
    if (line.startsWith("rename from ")) {
      sawRenameFrom = line.slice("rename from ".length);
      headerLines.push(line);
      continue;
    }
    if (line.startsWith("rename to ")) {
      sawRenameTo = line.slice("rename to ".length);
      headerLines.push(line);
      continue;
    }
    if (line.startsWith("--- ")) {
      const value = line.slice(4).trim();
      if (value === "/dev/null") sawOldNull = true;
      else oldHeaderPath = stripPrefix(value, "a/");
      headerLines.push(line);
      continue;
    }
    if (line.startsWith("+++ ")) {
      const value = line.slice(4).trim();
      if (value === "/dev/null") sawNewNull = true;
      else newHeaderPath = stripPrefix(value, "b/");
      headerLines.push(line);
      continue;
    }
    if (line.startsWith("index ") || line.startsWith("old mode ") || line.startsWith("new mode ")) {
      headerLines.push(line);
      continue;
    }
    if (line.startsWith("similarity index ") || line.startsWith("dissimilarity index ")) {
      headerLines.push(line);
      continue;
    }
    if (line.length > 0 && headerLines.length > 0 && hunks.length === 0) {
      headerLines.push(line);
    }
  }

  const renamed = sawRenameFrom !== null || sawRenameTo !== null;
  if (renamed) change = "renamed";
  else if (sawNewFileMode || sawOldNull) change = "added";
  else if (sawDeletedFileMode || sawNewNull) change = "deleted";

  const fallbackOld = oldHeaderPath ?? newHeaderPath ?? "";
  const fallbackNew = newHeaderPath ?? oldHeaderPath ?? "";
  let path: string;
  let oldPath: string | null = null;
  if (change === "renamed") {
    oldPath = sawRenameFrom ?? headerPaths?.oldPath ?? fallbackOld;
    path = sawRenameTo ?? headerPaths?.newPath ?? fallbackNew;
  } else if (change === "deleted") {
    path = headerPaths?.newPath ?? fallbackOld ?? fallbackNew;
  } else if (change === "added") {
    path = headerPaths?.newPath ?? fallbackNew;
  } else {
    path = headerPaths?.newPath ?? fallbackNew ?? fallbackOld;
  }
  if (!path) return null;

  const binarySize =
    binary && opts.binarySizes && opts.binarySizes[path] !== undefined
      ? opts.binarySizes[path]
      : null;
  const sizeBytes = binary ? (binarySize ?? binaryLiteralSize) : null;

  // Recompute hunk IDs with the finalized path (headers can appear after the first hunk
  // only in malformed input; standard diffs set headers before hunks).
  if (headerPaths && path !== (headerPaths.newPath ?? headerPaths.oldPath)) {
    for (const hunk of hunks) {
      const suffixIndex = hunk.id.indexOf("-");
      const suffix = suffixIndex >= 13 && hunk.id.startsWith("h_") ? hunk.id.slice(13) : "";
      hunk.id = `${hunkIdFor(path, hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines)}${suffix ? `-${suffix.replace(/^-/, "")}` : ""}`;
    }
  }

  const file: DiffFile = {
    path,
    oldPath,
    change,
    binary,
    sizeBytes,
    additions,
    deletions,
    hunks,
  };

  let rawSection = sectionLines.join("\n");
  if (!isLastSection || !rawSection.endsWith("\n")) rawSection += "\n";

  return {
    file,
    meta: { rawSection, headerLines },
    additions,
    deletions,
  };
}

function splitSections(raw: string): string[][] {
  const lines = raw.split("\n");
  const starts: number[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.startsWith("diff --git ")) starts.push(index);
  }
  if (starts.length === 0) return [];
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? lines.length;
    return lines.slice(start, end);
  });
}

export function parseUnifiedDiffDetailed(
  raw: string,
  opts: ParseUnifiedDiffOptions = {},
): ParsedDiffInternal {
  const files: DiffFile[] = [];
  let additions = 0;
  let deletions = 0;
  const sections = splitSections(raw);
  for (let index = 0; index < sections.length; index += 1) {
    const sectionLines = sections[index] ?? [];
    const parsed = parseFileSection(sectionLines, opts, index === sections.length - 1);
    if (!parsed) continue;
    fileMeta.set(parsed.file, parsed.meta);
    files.push(parsed.file);
    additions += parsed.additions;
    deletions += parsed.deletions;
  }
  return { files, additions, deletions, raw };
}

export function parseUnifiedDiff(raw: string, opts: ParseUnifiedDiffOptions = {}): ParsedDiff {
  const parsed = parseUnifiedDiffDetailed(raw, opts);
  return { files: parsed.files, additions: parsed.additions, deletions: parsed.deletions };
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

function validationError(message: string, details: Record<string, unknown>): EkaError {
  return new EkaError("VALIDATION_ERROR", message, {
    details,
    remediation: "Start the task with `eka task start <id>` to create its worktree, then retry.",
  });
}

export async function computeTaskDiff(input: TaskDiffInput): Promise<TaskDiff> {
  const { project, task } = input;
  const root = resolve(project.rootPath);
  const worktreesRoot = join(root, EKATOOLS_DIR, "worktrees");
  if (!task.worktreePath) {
    throw validationError(`Task ${task.id} has no worktree`, { taskId: task.id });
  }
  const worktree = resolve(root, task.worktreePath);
  if (!isInside(worktreesRoot, worktree)) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Task ${task.id} worktree path is outside ${worktreesRoot}`,
      {
        details: { taskId: task.id, worktreePath: task.worktreePath },
        remediation:
          "Use a worktree created under `.ekatools/worktrees/<taskId>` via `eka task start`.",
      },
    );
  }
  if (!existsSync(worktree) || !isGitRepository(worktree)) {
    throw validationError(`Task ${task.id} worktree is missing or not a git worktree`, {
      taskId: task.id,
      worktreePath: worktree,
    });
  }
  if (!task.branch) {
    throw validationError(`Task ${task.id} has no branch`, { taskId: task.id });
  }
  if (!task.baseSha || !/^[0-9a-f]{40}$/i.test(task.baseSha)) {
    throw validationError(`Task ${task.id} has no valid base SHA`, {
      taskId: task.id,
      baseSha: task.baseSha,
    });
  }
  const baseSha = resolveCommit(worktree, task.baseSha);
  const targetSha = resolveCommit(root, project.baseBranch);

  runGitChecked(["add", "-N", "--", "."], { cwd: worktree });
  const diffResult = runGitChecked(
    [
      "diff",
      "--binary",
      "--no-color",
      "--find-renames",
      "--no-ext-diff",
      "--unified=3",
      baseSha,
      "--",
    ],
    { cwd: worktree },
  );
  const parsed = parseUnifiedDiff(diffResult.stdout);

  for (const file of parsed.files) {
    if (!file.binary) continue;
    const absPath = join(worktree, file.path);
    if (existsSync(absPath)) {
      const stats = statSync(absPath);
      file.sizeBytes = stats.isFile() ? stats.size : null;
    } else {
      file.sizeBytes = null;
    }
  }

  return {
    taskId: task.id,
    branch: task.branch,
    baseSha,
    targetBranch: project.baseBranch,
    targetSha,
    targetMoved: targetSha !== baseSha,
    files: parsed.files,
    additions: parsed.additions,
    deletions: parsed.deletions,
  };
}

function buildFallbackHeader(file: DiffFile): string[] {
  const oldPath = file.oldPath ?? file.path;
  const lines = [`diff --git a/${oldPath} b/${file.path}`];
  if (file.change === "added") lines.push("new file mode 100644");
  if (file.change === "deleted") lines.push("deleted file mode 100644");
  if (file.change === "renamed") {
    lines.push(`rename from ${oldPath}`, `rename to ${file.path}`);
  }
  if (!file.binary) {
    lines.push(file.change === "added" ? "--- /dev/null" : `--- a/${oldPath}`);
    lines.push(file.change === "deleted" ? "+++ /dev/null" : `+++ b/${file.path}`);
  } else {
    const oldLabel = file.change === "added" ? "/dev/null" : `a/${oldPath}`;
    const newLabel = file.change === "deleted" ? "/dev/null" : `b/${file.path}`;
    lines.push(`Binary files ${oldLabel} and ${newLabel} differ`);
  }
  return lines;
}

function rewriteHunkHeader(hunk: DiffHunk, adjustedNewStart: number): string {
  if (adjustedNewStart === hunk.newStart) return hunk.header;
  const match = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@(.*)$/.exec(hunk.header);
  const suffix = match?.[1] ?? "";
  return `@@ -${hunk.oldStart},${hunk.oldLines} +${adjustedNewStart},${hunk.newLines} @@${suffix}`;
}

function renderFullFile(file: DiffFile): string {
  const meta = metaFor(file);
  if (meta) {
    return meta.rawSection.endsWith("\n") ? meta.rawSection : `${meta.rawSection}\n`;
  }
  const lines = buildFallbackHeader(file);
  for (const hunk of file.hunks) {
    lines.push(hunk.header, ...hunk.lines);
  }
  return `${lines.join("\n")}\n`;
}

function renderPartialFile(file: DiffFile, selectedIds: Set<string>): string {
  const meta = metaFor(file);
  const lines = meta ? [...meta.headerLines] : buildFallbackHeader(file);
  let skippedDelta = 0;
  let emittedHunk = false;
  for (const hunk of file.hunks) {
    if (!selectedIds.has(hunk.id)) {
      skippedDelta += hunk.newLines - hunk.oldLines;
      continue;
    }
    const adjustedNewStart = hunk.newStart - skippedDelta;
    lines.push(rewriteHunkHeader(hunk, adjustedNewStart), ...hunk.lines);
    emittedHunk = true;
  }
  if (!emittedHunk) return "";
  return `${lines.join("\n")}\n`;
}

export function buildApprovedPatch(
  diff: TaskDiff,
  decisions: ApprovalDecision[] | undefined,
): ApprovedPatchResult {
  const filesByPath = new Map(diff.files.map((file) => [file.path, file]));
  const invalidPaths: string[] = [];
  const duplicatePaths: string[] = [];
  const unknownPaths: string[] = [];
  const unknownHunks: Array<{ path: string; hunkId: string }> = [];
  const binaryFilesWithHunks: string[] = [];
  const decisionByPath = new Map<string, ApprovalDecision>();

  if (decisions !== undefined) {
    const seen = new Set<string>();
    for (const decision of decisions) {
      if (!isSafeRelativePath(decision.path)) {
        invalidPaths.push(decision.path);
        continue;
      }
      if (seen.has(decision.path)) {
        duplicatePaths.push(decision.path);
        continue;
      }
      seen.add(decision.path);
      const file = filesByPath.get(decision.path);
      if (!file) {
        unknownPaths.push(decision.path);
        continue;
      }
      if (Array.isArray(decision.hunks)) {
        if (file.binary && decision.hunks.length > 0) {
          binaryFilesWithHunks.push(decision.path);
        }
        for (const hunkId of decision.hunks) {
          if (!file.hunks.some((hunk) => hunk.id === hunkId)) {
            unknownHunks.push({ path: decision.path, hunkId });
          }
        }
      }
      decisionByPath.set(decision.path, decision);
    }
  }

  if (
    invalidPaths.length > 0 ||
    duplicatePaths.length > 0 ||
    unknownPaths.length > 0 ||
    unknownHunks.length > 0 ||
    binaryFilesWithHunks.length > 0
  ) {
    throw new EkaError("VALIDATION_ERROR", "Invalid approval decisions", {
      details: {
        invalidPaths,
        duplicatePaths,
        unknownPaths,
        unknownHunks,
        binaryFilesWithHunks,
      },
      remediation:
        'Use safe relative paths from the diff, one decision per path, and hunk IDs returned by review. Binary files accept only "all" or [].',
    });
  }

  const approvedFiles: string[] = [];
  const rejectedFiles: string[] = [];
  const approvedHunks: Record<string, string[] | "all"> = {};
  const sections: string[] = [];

  for (const file of diff.files) {
    const decision =
      decisions === undefined
        ? { path: file.path, hunks: "all" as const }
        : decisionByPath.get(file.path);
    if (!decision) {
      rejectedFiles.push(file.path);
      approvedHunks[file.path] = [];
      continue;
    }
    if (decision.hunks === "all") {
      approvedFiles.push(file.path);
      approvedHunks[file.path] = "all";
      sections.push(renderFullFile(file));
      continue;
    }
    if (decision.hunks.length === 0) {
      rejectedFiles.push(file.path);
      approvedHunks[file.path] = [];
      continue;
    }
    const selectedIds = new Set(decision.hunks);
    const orderedSelected = file.hunks.filter((hunk) => selectedIds.has(hunk.id));
    if (orderedSelected.length === file.hunks.length) {
      approvedFiles.push(file.path);
      approvedHunks[file.path] = decision.hunks;
      sections.push(renderFullFile(file));
      continue;
    }
    approvedFiles.push(file.path);
    approvedHunks[file.path] = decision.hunks;
    const partial = renderPartialFile(file, selectedIds);
    if (partial.length > 0) sections.push(partial);
  }

  return {
    patch: sections.join(""),
    approvedFiles,
    rejectedFiles,
    approvedHunks,
  };
}
