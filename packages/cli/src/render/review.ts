import {
  buildSplitRows,
  buildUnifiedRows,
  type DiffViewMode,
  filterTaskDiff,
} from "@ekatools/core";
import type { ReviewCommentDto, TaskDiff } from "@ekatools/shared";
import pc from "picocolors";

export interface DiffRenderOptions {
  mode?: DiffViewMode;
  filter?: string;
  wrapWidth?: number;
  comments?: ReviewCommentDto[];
  stale?: boolean;
}

function colorByKind(kind: string | undefined, text: string): string {
  if (kind === "add") return pc.green(text);
  if (kind === "del") return pc.red(text);
  return text;
}

function commentSuffix(
  comments: ReviewCommentDto[] | undefined,
  filePath: string,
  hunkId: string | undefined,
  line: number | null,
): string[] {
  if (comments === undefined || comments.length === 0) return [];
  return comments
    .filter(
      (comment) =>
        comment.filePath === filePath &&
        (comment.hunkId === (hunkId ?? null) ||
          (comment.hunkId === null && hunkId === undefined)) &&
        (line === null ||
          comment.line === null ||
          comment.line === undefined ||
          comment.line === line),
    )
    .map((comment) => {
      const marks = [comment.resolved ? "resolved" : null, comment.stale ? "stale" : null].filter(
        (value): value is string => value !== null,
      );
      const suffix = marks.length > 0 ? ` [${marks.join(", ")}]` : "";
      return pc.yellow(`  // ${comment.author}: ${comment.body}${suffix}`);
    });
}

function formatUnified(diff: TaskDiff, options: DiffRenderOptions, lines: string[]): void {
  const visible = filterTaskDiff(diff, options.filter ?? "");
  if (visible.files.length === 0) {
    lines.push("  No changes.");
    return;
  }
  const rows = buildUnifiedRows(visible, {
    ...(options.filter !== undefined ? { filter: options.filter } : {}),
    ...(options.wrapWidth !== undefined ? { wrapWidth: options.wrapWidth } : {}),
  });
  const comments = options.comments ?? [];
  const fileComments = comments.filter((comment) => comment.line === null);
  const emittedHunks = new Set<string>();
  for (const row of rows) {
    if (row.kind === "file") {
      lines.push("");
      lines.push(pc.bold(row.text ?? row.filePath));
      for (const comment of fileComments.filter((c) => c.filePath === row.filePath)) {
        for (const line of commentSuffix([comment], row.filePath, undefined, null))
          lines.push(line);
      }
      continue;
    }
    if (row.kind === "hunk") {
      lines.push(pc.cyan(row.header ?? row.text ?? ""));
      const key = `${row.filePath}\0${row.hunkId ?? ""}`;
      if (!emittedHunks.has(key)) {
        for (const comment of comments.filter(
          (c) =>
            c.filePath === row.filePath &&
            c.hunkId === (row.hunkId ?? null) &&
            (c.line === null || c.line === undefined),
        )) {
          for (const line of commentSuffix([comment], row.filePath, row.hunkId, null))
            lines.push(line);
        }
        emittedHunks.add(key);
      }
      continue;
    }
    if (row.continuation === true) {
      lines.push(colorByKind(row.lineKind, `  ${row.text ?? ""}`));
      continue;
    }
    lines.push(colorByKind(row.lineKind, row.text ?? ""));
    const lineNumber = row.newLine ?? row.oldLine ?? null;
    for (const comment of comments.filter(
      (c) =>
        c.filePath === row.filePath &&
        c.hunkId === (row.hunkId ?? null) &&
        c.line !== null &&
        c.line !== undefined &&
        c.line === lineNumber,
    )) {
      lines.push(
        pc.yellow(
          `  // ${comment.author}: ${comment.body}${comment.resolved ? " [resolved]" : ""}${comment.stale ? " [stale]" : ""}`,
        ),
      );
    }
  }
  if (visible.files.length === 0) lines.push("  No changes.");
}

function padCell(value: string, width: number): string {
  const length = [...value].length;
  return length >= width ? value : value + " ".repeat(width - length);
}

function formatSplit(diff: TaskDiff, options: DiffRenderOptions, lines: string[]): void {
  const visible = filterTaskDiff(diff, options.filter ?? "");
  if (visible.files.length === 0) {
    lines.push("  No changes.");
    return;
  }
  const rows = buildSplitRows(visible, {
    ...(options.filter !== undefined ? { filter: options.filter } : {}),
    ...(options.wrapWidth !== undefined ? { wrapWidth: options.wrapWidth } : {}),
  });
  const columnWidth = options.wrapWidth !== undefined ? Math.max(16, options.wrapWidth) : 48;
  for (const row of rows) {
    if (row.kind === "file") {
      lines.push("");
      lines.push(pc.bold(row.text ?? row.filePath));
      continue;
    }
    if (row.kind === "hunk") {
      lines.push(pc.cyan(row.text ?? row.header ?? ""));
      continue;
    }
    const left = row.left;
    const right = row.right;
    const leftLabel = left
      ? `${left.lineNumber !== null ? String(left.lineNumber).padStart(4) : "    "} ${left.text}`
      : "";
    const rightLabel = right
      ? `${right.lineNumber !== null ? String(right.lineNumber).padStart(4) : "    "} ${right.text}`
      : "";
    const leftColored = left
      ? colorByKind(left.kind, padCell(leftLabel, columnWidth))
      : " ".repeat(columnWidth);
    const sep = pc.dim(" │ ");
    lines.push(`${leftColored}${sep}${right ? colorByKind(right.kind, rightLabel) : ""}`);
  }
}

export function formatDiffHuman(diff: TaskDiff, options: DiffRenderOptions = {}): string {
  const lines = [
    `Diff for ${diff.taskId} (${diff.branch})`,
    `  Base: ${diff.baseSha}`,
    `  Target: ${diff.targetBranch} @ ${diff.targetSha}${
      diff.targetMoved ? pc.yellow(" (moved since base)") : ""
    }`,
    `  Changes: +${diff.additions} -${diff.deletions} across ${diff.files.length} file(s)`,
  ];
  if (options.stale === true && !diff.targetMoved) {
    lines.push(pc.yellow("  Stale: reviewed diff differs from the current task changes."));
  }
  if (options.mode === "split") formatSplit(diff, options, lines);
  else formatUnified(diff, options, lines);
  if (diff.files.length === 0) lines.push("  No changes.");
  return lines.join("\n");
}
