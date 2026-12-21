import type { TaskDto, TaskWorktreeInfo, WorkspaceInfo } from "@ekatools/shared";

export function formatStartTaskHuman(
  taskId: string,
  worktree: TaskWorktreeInfo,
  warnings: string[],
): string {
  const lines = [
    `✓ ${worktree.created ? "Started" : "Reused"} worktree for ${taskId}`,
    `  Branch: ${worktree.branch}`,
    `  Base SHA: ${worktree.baseSha}`,
    `  Worktree: ${worktree.worktreePath}`,
  ];
  for (const warning of warnings) {
    lines.push(`  ! ${warning}`);
  }
  return lines.join("\n");
}

export function formatTaskLine(task: TaskDto): string {
  return `${task.id} ${task.title} [${task.status}]`;
}

export function formatWorkspaceHuman(info: WorkspaceInfo): string {
  const lines = [
    `✓ Workspace ${info.rootPath}`,
    `  Base branch: ${info.baseBranch}`,
    `  Base SHA: ${info.baseSha}`,
    `  HEAD SHA: ${info.headSha}`,
    `  Git repository: ${info.isGitRepo ? "yes" : "no"}`,
  ];
  if (info.dirty) {
    lines.push(`  Dirty checkout: ${info.dirtyFiles.length} uncommitted file(s)`);
    for (const file of info.dirtyFiles.slice(0, 10)) {
      lines.push(`    ${file}`);
    }
  }
  for (const warning of info.warnings) {
    lines.push(`  ! ${warning}`);
  }
  return lines.join("\n");
}
