export interface DevicePreset {
  id: "mobile" | "tablet" | "desktop";
  label: string;
  /** Fixed viewport width in px, or null for full-width (desktop). */
  width: number | null;
}

export const DEVICE_PRESETS: DevicePreset[] = [
  { id: "mobile", label: "Mobile", width: 390 },
  { id: "tablet", label: "Tablet", width: 768 },
  { id: "desktop", label: "Desktop", width: null },
];

export function previewStatusStyle(status: string): string {
  if (status === "ready") {
    return "border-status-ok-border bg-status-ok-bg text-status-ok-text";
  }
  if (status === "crashed" || status === "stopped") {
    return "border-status-danger-border bg-status-danger-bg text-status-danger-text";
  }
  if (status === "starting" || status === "stopping") {
    return "border-status-warn-border bg-status-warn-bg text-status-warn-text";
  }
  return "border-status-info-border bg-status-info-bg text-status-info-text";
}

export interface ConsoleEntry {
  id: number;
  text: string;
  at: string;
}

/**
 * Extracts a `file:line` (optionally `file:line:col`) reference from a console
 * error message, e.g. `Uncaught TypeError: x (LineItems.tsx:42)`.
 */
export function parseConsoleText(text: string): string | null {
  const match = /([A-Za-z0-9_./-]+\.[A-Za-z]{1,8}):(\d+)(?::(\d+))?/.exec(text);
  if (match === null) return null;
  const line = match[2];
  const column = match[3];
  return column !== undefined ? `${match[1]}:${line}:${column}` : `${match[1]}:${line}`;
}

export interface ConsoleErrorGroup {
  file: string | null;
  entries: ConsoleEntry[];
}

export function groupConsoleErrors(entries: ConsoleEntry[]): ConsoleErrorGroup[] {
  const groups: ConsoleErrorGroup[] = [];
  const byFile = new Map<string, ConsoleErrorGroup>();
  const unfiled: ConsoleErrorGroup = { file: null, entries: [] };

  for (const entry of entries) {
    const file = parseConsoleText(entry.text);
    if (file === null) {
      unfiled.entries.push(entry);
      continue;
    }
    const existing = byFile.get(file);
    if (existing !== undefined) {
      existing.entries.push(entry);
      continue;
    }
    const group: ConsoleErrorGroup = { file, entries: [entry] };
    byFile.set(file, group);
    groups.push(group);
  }

  if (unfiled.entries.length > 0) {
    groups.push(unfiled);
  }
  return groups;
}
