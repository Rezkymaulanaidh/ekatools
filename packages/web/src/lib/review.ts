import type { ApprovalDecision, DiffFile, MergeStrategy, TaskDiff } from "@ekatools/shared";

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
