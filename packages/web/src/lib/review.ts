import type {
  ApprovalDecision,
  DiffFile,
  DiffHunk,
  MergeStrategy,
  ReviewCommentDto,
  TaskDiff,
} from "@ekatools/shared";

/** Selected hunk ids per file path. A file with every hunk selected is approved fully. */
export type Selections = Record<string, string[]>;

/**
 * Marker used for files without hunks (binary or empty files): they can only be approved or
 * rejected as a whole, so their selection holds this pseudo hunk id instead of real ones.
 */
export const WHOLE_FILE_HUNK = "__whole_file__";

export type HunkLineKind = "add" | "del" | "context";

export interface HunkLine {
  kind: HunkLineKind;
  line: string;
}

function hunkIds(file: DiffFile): string[] {
  return file.hunks.map((hunk) => hunk.id);
}

/** Selectable units of a file: its hunks, or the whole-file marker when it has none. */
function selectableIds(file: DiffFile): string[] {
  return file.hunks.length === 0 ? [WHOLE_FILE_HUNK] : hunkIds(file);
}

function sortHunkIds(file: DiffFile, ids: readonly string[]): string[] {
  const order = new Map(selectableIds(file).map((id, index) => [id, index]));
  return [...ids].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}

/** Every hunk of every file starts approved. Binary files select their single implicit unit. */
export function buildInitialSelections(diff: TaskDiff): Selections {
  const selections: Selections = {};
  for (const file of diff.files) {
    selections[file.path] = selectableIds(file);
  }
  return selections;
}

/** True when every selectable unit of the file is selected. */
function isFullySelected(file: DiffFile, selected: readonly string[]): boolean {
  return selectableIds(file).every((id) => selected.includes(id));
}

function isKnownHunk(file: DiffFile, hunkId: string): boolean {
  return selectableIds(file).includes(hunkId);
}

/** Flip one hunk. Unknown paths or ids are ignored. */
export function toggleHunk(selections: Selections, path: string, hunkId: string): Selections {
  const current = selections[path];
  if (current === undefined) return selections;
  const next = current.includes(hunkId)
    ? current.filter((id) => id !== hunkId)
    : [...current, hunkId];
  return { ...selections, [path]: next };
}

/**
 * Checkbox for a whole file: a fully or partially selected file is cleared, an empty file
 * selects all of its hunks.
 */
export function toggleFile(diff: TaskDiff, selections: Selections, path: string): Selections {
  const file = diff.files.find((candidate) => candidate.path === path);
  if (!file) return selections;
  const current = selections[path] ?? [];
  const all = hunkIds(file);
  const fullySelected = isFullySelected(file, current);
  const next = fullySelected || current.length > 0 ? [] : all;
  return { ...selections, [path]: next };
}

/**
 * Convert selections into approval decisions in diff file order:
 * all hunks selected → "all", none → [], a subset → the selected hunk ids.
 */
export function decisionsFromSelections(
  diff: TaskDiff,
  selections: Selections,
): ApprovalDecision[] {
  return diff.files.map((file) => {
    const selected = (selections[file.path] ?? []).filter((id) => isKnownHunk(file, id));
    if (file.hunks.length === 0) {
      // Binary or empty files have no hunks: they are approved or rejected as a whole.
      return { path: file.path, hunks: selected.length > 0 ? "all" : [] };
    }
    if (selected.length === 0) {
      return { path: file.path, hunks: [] };
    }
    if (isFullySelected(file, selected)) {
      return { path: file.path, hunks: "all" };
    }
    return { path: file.path, hunks: sortHunkIds(file, selected) };
  });
}

/** Short diff stat: per-file "+N -M", per-diff "+N files, -M files". */
export function formatDiffStat(target: DiffFile | TaskDiff): string {
  if ("files" in target) {
    return `+${target.additions} files, -${target.deletions} files`;
  }
  return `+${target.additions} -${target.deletions}`;
}

/** Classify raw hunk lines for +/- styling. */
export function splitHunkLines(lines: readonly string[]): HunkLine[] {
  return lines.map((line) => {
    if (line.startsWith("+")) return { kind: "add", line };
    if (line.startsWith("-")) return { kind: "del", line };
    return { kind: "context", line };
  });
}

const STRATEGY_LABELS: Record<MergeStrategy, string> = {
  squash: "Squash into one commit",
  merge: "Merge commit (--no-ff)",
  rebase: "Rebase then fast-forward",
  "patch-only": "Write patch, keep review",
};

export function mergeStrategyLabel(strategy: MergeStrategy): string {
  return STRATEGY_LABELS[strategy];
}

export type DiffViewMode = "unified" | "split";

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const body = escaped.replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${body}$`, "i");
}

/** Match one diff path query term: substring (case-insensitive) or * / ? glob. */
export function matchesDiffPath(path: string, query: string): boolean {
  const pattern = query.trim();
  if (pattern.length === 0) return true;
  if (pattern.includes("*") || pattern.includes("?")) {
    return globToRegExp(pattern).test(path);
  }
  return path.toLowerCase().includes(pattern.toLowerCase());
}

/** Filter a task diff to files matching a comma-separated path query. */
export function filterDiffFiles(diff: TaskDiff, query: string): DiffFile[] {
  const terms = query
    .split(",")
    .map((term) => term.trim())
    .filter((term) => term.length > 0);
  if (terms.length === 0) return diff.files;
  return diff.files.filter((file) =>
    terms.some(
      (term) =>
        matchesDiffPath(file.path, term) ||
        (file.oldPath !== null && matchesDiffPath(file.oldPath, term)),
    ),
  );
}

/** Split a diff line into chunks of at most width characters (for letter wrapping). */
export function wrapDiffText(line: string, width?: number): string[] {
  if (width === undefined || width <= 0 || line.length <= width) return [line];
  const chunks: string[] = [];
  for (let index = 0; index < line.length; index += width) {
    chunks.push(line.slice(index, index + width));
  }
  return chunks.length > 0 ? chunks : [""];
}

export interface SplitLineCell {
  kind: HunkLineKind;
  lineNumber: number | null;
  text: string;
}

export interface SplitLineRow {
  left: SplitLineCell | null;
  right: SplitLineCell | null;
}

/**
 * Pair deletions (left) and additions (right) into side-by-side rows, keeping
 * context lines present on both sides. Line numbers follow the hunk origin.
 */
export function splitHunkLineColumns(hunk: DiffHunk): SplitLineRow[] {
  const rows: SplitLineRow[] = [];
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  let pendingDeletes: SplitLineCell[] = [];
  let pendingAdds: SplitLineCell[] = [];
  const flush = () => {
    const count = Math.max(pendingDeletes.length, pendingAdds.length);
    for (let index = 0; index < count; index += 1) {
      rows.push({
        left: pendingDeletes[index] ?? null,
        right: pendingAdds[index] ?? null,
      });
    }
    pendingDeletes = [];
    pendingAdds = [];
  };
  for (const raw of hunk.lines) {
    if (raw.startsWith("+")) {
      pendingAdds.push({ kind: "add", lineNumber: newLine, text: raw });
      newLine += 1;
      continue;
    }
    if (raw.startsWith("-")) {
      pendingDeletes.push({ kind: "del", lineNumber: oldLine, text: raw });
      oldLine += 1;
      continue;
    }
    flush();
    rows.push({
      left: { kind: "context", lineNumber: oldLine, text: raw },
      right: { kind: "context", lineNumber: newLine, text: raw },
    });
    oldLine += 1;
    newLine += 1;
  }
  flush();
  return rows;
}

/** Count unresolved and stale saved review comments. */
export function reviewCommentCounts(comments: readonly ReviewCommentDto[]): {
  total: number;
  open: number;
  stale: number;
} {
  return {
    total: comments.length,
    open: comments.filter((comment) => !comment.resolved).length,
    stale: comments.filter((comment) => !comment.resolved && comment.stale).length,
  };
}
