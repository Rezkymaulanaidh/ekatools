import type { TaskDiff } from "@ekatools/shared";
import pc from "picocolors";

export function formatDiffHuman(diff: TaskDiff): string {
  const lines = [
    `Diff for ${diff.taskId} (${diff.branch})`,
    `  Base: ${diff.baseSha}`,
    `  Target: ${diff.targetBranch} @ ${diff.targetSha}${
      diff.targetMoved ? pc.yellow(" (moved since base)") : ""
    }`,
    `  Changes: +${diff.additions} -${diff.deletions} across ${diff.files.length} file(s)`,
  ];
  for (const file of diff.files) {
    const stats = file.binary ? "binary" : `+${file.additions} -${file.deletions}`;
    lines.push("");
    lines.push(pc.bold(`${file.path} (${file.change}) ${stats}`));
    for (const hunk of file.hunks) {
      lines.push(pc.cyan(hunk.header));
      for (const line of hunk.lines) {
        if (line.startsWith("+")) {
          lines.push(pc.green(line));
        } else if (line.startsWith("-")) {
          lines.push(pc.red(line));
        } else {
          lines.push(line);
        }
      }
    }
  }
  if (diff.files.length === 0) {
    lines.push("  No changes.");
  }
  return lines.join("\n");
}
