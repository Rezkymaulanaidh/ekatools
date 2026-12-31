import type { DiffFile, DiffHunk, ReviewCommentDto, TaskDiff } from "@ekatools/shared";

export type DiffViewMode = "unified" | "split";
export type DiffLineKind = "add" | "del" | "context";

function escapeRegex(value: string): string {
  return value.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(pattern: string): RegExp {
  const source = pattern
    .split("")
    .map((char) => {
      if (char === "*") return ".*";
      if (char === "?") return ".";
      return escapeRegex(char);
    })
    .join("");
  return new RegExp(`^${source}$`, "i");
}

/** Match a file path against a comma-separated list of substrings or glob patterns. */
export function matchesDiffPath(path: string, query: string): boolean {
  const patterns = query
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (patterns.length === 0) return true;
  return patterns.some((pattern) => {
    if (pattern.includes("*") || pattern.includes("?")) {
      return globToRegex(pattern).test(path);
    }
    return path.toLowerCase().includes(pattern.toLowerCase());
  });
}

/** Filter diff files by path and recalculate the resulting diff totals. */
export function filterTaskDiff(diff: TaskDiff, query: string): TaskDiff {
  const trimmed = query.trim();
  if (trimmed.length === 0) return diff;
  const files = diff.files.filter(
    (file) =>
      matchesDiffPath(file.path, trimmed) ||
      (file.oldPath !== null && matchesDiffPath(file.oldPath, trimmed)),
  );
  return {
    ...diff,
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}

/** Wrap a single diff display line at the given width. */
export function wrapDiffLine(line: string, width?: number): string[] {
  if (width === undefined || !Number.isFinite(width) || width <= 0 || line.length <= width) {
    return [line];
  }
  const step = Math.max(1, Math.floor(width));
  const chunks: string[] = [];
  for (let index = 0; index < line.length; index += step) {
    chunks.push(line.slice(index, index + step));
  }
  return chunks.length > 0 ? chunks : [""];
}

function lineKind(line: string): DiffLineKind {
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "context";
}

export interface UnifiedDiffRow {
  kind: "file" | "hunk" | "line";
  filePath: string;
  hunkId?: string;
  header?: string;
  text?: string;
  lineKind?: DiffLineKind;
  oldLine?: number | null;
  newLine?: number | null;
  continuation?: boolean;
}

export interface UnifiedRenderOptions {
  filter?: string;
  wrapWidth?: number;
}

/** Build a flat unified diff view with old/new line numbers and optional wrapping. */
export function buildUnifiedRows(
  diff: TaskDiff,
  options: UnifiedRenderOptions = {},
): UnifiedDiffRow[] {
  const visible = options.filter !== undefined ? filterTaskDiff(diff, options.filter) : diff;
  const rows: UnifiedDiffRow[] = [];
  for (const file of visible.files) {
    const stats = file.binary ? "binary" : `+${file.additions} -${file.deletions}`;
    rows.push({
      kind: "file",
      filePath: file.path,
      text: `${file.path} (${file.change}) ${stats}`,
    });
    for (const hunk of file.hunks) {
      rows.push({
        kind: "hunk",
        filePath: file.path,
        hunkId: hunk.id,
        header: hunk.header,
        text: hunk.header,
      });
      let oldLine = hunk.oldStart;
      let newLine = hunk.newStart;
      for (const rawLine of hunk.lines) {
        const kind = lineKind(rawLine);
        let currentOld: number | null = null;
        let currentNew: number | null = null;
        if (kind === "add") {
          currentNew = newLine;
          newLine += 1;
        } else if (kind === "del") {
          currentOld = oldLine;
          oldLine += 1;
        } else {
          currentOld = oldLine;
          currentNew = newLine;
          oldLine += 1;
          newLine += 1;
        }
        const chunks = wrapDiffLine(rawLine, options.wrapWidth);
        chunks.forEach((text, index) => {
          rows.push({
            kind: "line",
            filePath: file.path,
            hunkId: hunk.id,
            text,
            lineKind: kind,
            oldLine: index === 0 ? currentOld : null,
            newLine: index === 0 ? currentNew : null,
            continuation: index > 0,
          });
        });
      }
    }
  }
  return rows;
}

export interface SplitDiffCell {
  kind: DiffLineKind;
  lineNumber: number | null;
  text: string;
}

export interface SplitDiffRow {
  kind: "file" | "hunk" | "split";
  filePath: string;
  hunkId?: string;
  header?: string;
  text?: string;
  left?: SplitDiffCell;
  right?: SplitDiffCell;
}

export interface SplitRenderOptions {
  filter?: string;
  wrapWidth?: number;
}

interface PendingDelete {
  lineNumber: number;
  text: string;
}

/** Build a side-by-side diff view pairing deletions with additions. */
export function buildSplitRows(diff: TaskDiff, options: SplitRenderOptions = {}): SplitDiffRow[] {
  const visible = options.filter !== undefined ? filterTaskDiff(diff, options.filter) : diff;
  const rows: SplitDiffRow[] = [];
  for (const file of visible.files) {
    const stats = file.binary ? "binary" : `+${file.additions} -${file.deletions}`;
    rows.push({
      kind: "file",
      filePath: file.path,
      text: `${file.path} (${file.change}) ${stats}`,
    });
    for (const hunk of file.hunks) {
      rows.push({
        kind: "hunk",
        filePath: file.path,
        hunkId: hunk.id,
        header: hunk.header,
        text: hunk.header,
      });
      let oldLine = hunk.oldStart;
      let newLine = hunk.newStart;
      let deletes: PendingDelete[] = [];
      let adds: PendingDelete[] = [];
      const flushAligned = () => {
        while (deletes.length > 0 || adds.length > 0) {
          const left = deletes[0];
          const right = adds[0];
          if (left !== undefined || right !== undefined) {
            const leftChunks = left ? wrapDiffLine(left.text, options.wrapWidth) : [""];
            const rightChunks = right ? wrapDiffLine(right.text, options.wrapWidth) : [""];
            const count = Math.max(leftChunks.length, rightChunks.length, 1);
            for (let index = 0; index < count; index += 1) {
              const row: SplitDiffRow = { kind: "split", filePath: file.path, hunkId: hunk.id };
              if (left !== undefined) {
                row.left = {
                  kind: "del",
                  lineNumber: index === 0 ? left.lineNumber : null,
                  text: leftChunks[index] ?? "",
                };
              }
              if (right !== undefined) {
                row.right = {
                  kind: "add",
                  lineNumber: index === 0 ? right.lineNumber : null,
                  text: rightChunks[index] ?? "",
                };
              }
              rows.push(row);
            }
          }
          deletes = deletes.slice(1);
          adds = adds.slice(1);
        }
      };
      for (const rawLine of hunk.lines) {
        const kind = lineKind(rawLine);
        if (kind === "del") {
          deletes.push({ lineNumber: oldLine, text: rawLine });
          oldLine += 1;
        } else if (kind === "add") {
          adds.push({ lineNumber: newLine, text: rawLine });
          newLine += 1;
        } else {
          flushAligned();
          rows.push({
            kind: "split",
            filePath: file.path,
            hunkId: hunk.id,
            left: { kind: "context", lineNumber: oldLine, text: rawLine },
            right: { kind: "context", lineNumber: newLine, text: rawLine },
          });
          oldLine += 1;
          newLine += 1;
        }
      }
      flushAligned();
    }
  }
  return rows;
}

export interface HunkRef {
  filePath: string;
  hunkId: string;
}

export interface HunkComparison {
  added: HunkRef[];
  removed: HunkRef[];
  changed: HunkRef[];
  unchanged: HunkRef[];
}

function hunkSignature(hunk: DiffHunk): string {
  return JSON.stringify({
    header: hunk.header,
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    lines: hunk.lines,
  });
}

function collectHunks(diff: TaskDiff): Map<string, { ref: HunkRef; signature: string }> {
  const map = new Map<string, { ref: HunkRef; signature: string }>();
  for (const file of diff.files) {
    for (const hunk of file.hunks) {
      map.set(`${file.path}\u0000${hunk.id}`, {
        ref: { filePath: file.path, hunkId: hunk.id },
        signature: hunkSignature(hunk),
      });
    }
  }
  return map;
}

/** Compare hunks between two diffs (for example before and after a rerun). */
export function compareDiffHunks(left: TaskDiff, right: TaskDiff): HunkComparison {
  const leftHunks = collectHunks(left);
  const rightHunks = collectHunks(right);
  const result: HunkComparison = { added: [], removed: [], changed: [], unchanged: [] };
  for (const [key, entry] of leftHunks) {
    const other = rightHunks.get(key);
    if (other === undefined) {
      result.removed.push(entry.ref);
    } else if (other.signature === entry.signature) {
      result.unchanged.push(entry.ref);
    } else {
      result.changed.push(entry.ref);
    }
  }
  for (const [key, entry] of rightHunks) {
    if (!leftHunks.has(key)) result.added.push(entry.ref);
  }
  return result;
}

export function diffHunkSignature(hunk: DiffHunk): string {
  return hunkSignature(hunk);
}

export interface DiffFileSignature extends DiffFile {
  hunks: DiffHunk[];
}

export interface StaleDiffReport {
  stale: boolean;
  targetMoved: boolean;
  addedHunks: number;
  removedHunks: number;
  changedHunks: number;
}

/** Report whether the current diff no longer matches a baseline or the target branch moved. */
export function detectStaleDiff(diff: TaskDiff, baseline?: TaskDiff | null): StaleDiffReport {
  if (baseline === undefined || baseline === null) {
    return {
      stale: diff.targetMoved,
      targetMoved: diff.targetMoved,
      addedHunks: 0,
      removedHunks: 0,
      changedHunks: 0,
    };
  }
  const compare = compareDiffHunks(baseline, diff);
  const changed =
    compare.added.length > 0 || compare.removed.length > 0 || compare.changed.length > 0;
  return {
    stale: diff.targetMoved || changed,
    targetMoved: diff.targetMoved,
    addedHunks: compare.added.length,
    removedHunks: compare.removed.length,
    changedHunks: compare.changed.length,
  };
}

export type StaleReason = "file_missing" | "hunk_missing" | "line_missing";

export interface CommentStaleness {
  stale: boolean;
  reason: StaleReason | null;
}

function lineInHunk(hunk: DiffHunk, line: number): boolean {
  const inNew = line >= hunk.newStart && line < hunk.newStart + Math.max(hunk.newLines, 1);
  const inOld = line >= hunk.oldStart && line < hunk.oldStart + Math.max(hunk.oldLines, 1);
  return inNew || inOld;
}

/** Check whether a saved comment still points at an existing file, hunk and line. */
export function getReviewCommentStaleness(
  diff: TaskDiff,
  comment: Pick<ReviewCommentDto, "filePath" | "hunkId" | "line">,
): CommentStaleness {
  const file = diff.files.find(
    (candidate) => candidate.path === comment.filePath || candidate.oldPath === comment.filePath,
  );
  if (file === undefined) return { stale: true, reason: "file_missing" };
  if (comment.hunkId !== null && comment.hunkId !== undefined) {
    const hunk = file.hunks.find((candidate) => candidate.id === comment.hunkId);
    if (hunk === undefined) return { stale: true, reason: "hunk_missing" };
    if (comment.line !== null && comment.line !== undefined && !lineInHunk(hunk, comment.line)) {
      return { stale: true, reason: "line_missing" };
    }
    return { stale: false, reason: null };
  }
  if (comment.line !== null && comment.line !== undefined && file.hunks.length > 0) {
    if (!file.hunks.some((hunk) => lineInHunk(hunk, comment.line as number))) {
      return { stale: true, reason: "line_missing" };
    }
  }
  return { stale: false, reason: null };
}

export function isReviewCommentStale(
  diff: TaskDiff,
  comment: Pick<ReviewCommentDto, "filePath" | "hunkId" | "line">,
): boolean {
  return getReviewCommentStaleness(diff, comment).stale;
}

export function computeStaleCommentIds(
  diff: TaskDiff,
  comments: Array<Pick<ReviewCommentDto, "id" | "filePath" | "hunkId" | "line">>,
): string[] {
  return comments
    .filter((comment) => isReviewCommentStale(diff, comment))
    .map((comment) => comment.id);
}
