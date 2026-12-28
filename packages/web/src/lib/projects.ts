export function formatBackupSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = units[0] ?? "KB";
  for (let i = 1; i < units.length && value >= 1024; i += 1) {
    value /= 1024;
    unit = units[i] ?? unit;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${unit}`;
}

export function archiveProjectConfirmationMessage(name: string): string {
  return `Archive "${name}"? It is hidden from the active project list; its files, chats, and data are kept. You can restore it anytime.`;
}

export function backupRestoreConfirmationMessage(projectName: string, targetPath?: string): string {
  const target =
    targetPath !== undefined && targetPath.trim().length > 0
      ? targetPath.trim()
      : "the original project folder (must be empty or new)";
  return `Restore "${projectName}" from a local backup into ${target}? Existing files are never overwritten, and the restored project is registered in this workspace.`;
}
