import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Kysely } from "kysely";
import type { Database } from "./schema";

export const DEFAULT_EVENT_RETENTION_DAYS = 30;
export const DEFAULT_LOG_RETENTION_BYTES = 200 * 1024 * 1024;

export interface RetentionOptions {
  now?: Date;
  olderThanDays?: number;
  maxLogBytes?: number;
}

export interface RetentionResult {
  compactedRuns: number;
  deletedEvents: number;
  deletedLogFiles: number;
  deletedLogBytes: number;
}

function terminalSummary(payload: string): string | null {
  try {
    const parsed = JSON.parse(payload) as {
      type?: string;
      summary?: string;
      error?: string;
      reason?: string;
    };
    if (parsed.type === "run.finished" && typeof parsed.summary === "string") return parsed.summary;
    if (parsed.type === "run.failed" && typeof parsed.error === "string") return parsed.error;
    if (parsed.type === "run.cancelled") return parsed.reason ?? "cancelled";
  } catch {
    // Corrupted payloads are skipped during compaction.
  }
  return null;
}

/**
 * Compact persisted run events older than the retention window into
 * `runs.summary` and delete the old rows (§13.4). Pinned runs are never
 * compacted. Returns counters so callers (and tests) can report what happened.
 */
export async function compactRunEvents(
  db: Kysely<Database>,
  opts: RetentionOptions = {},
): Promise<{ compactedRuns: number; deletedEvents: number }> {
  const now = opts.now ?? new Date();
  const days = opts.olderThanDays ?? DEFAULT_EVENT_RETENTION_DAYS;
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

  const runs = await db
    .selectFrom("runs")
    .select(["id", "finishedAt"])
    .where("pinned", "=", 0)
    .where("finishedAt", "is not", null)
    .where("finishedAt", "<", cutoff)
    .execute();

  let compactedRuns = 0;
  let deletedEvents = 0;
  for (const run of runs) {
    const terminal = await db
      .selectFrom("runEvents")
      .select(["payload"])
      .where("runId", "=", run.id)
      .where("type", "in", ["run.finished", "run.failed", "run.cancelled"])
      .orderBy("seq", "desc")
      .executeTakeFirst();
    if (terminal === undefined) continue;
    const summary = terminalSummary(terminal.payload);
    const deleted = await db
      .deleteFrom("runEvents")
      .where("runId", "=", run.id)
      .where("createdAt", "<", cutoff)
      .executeTakeFirst();
    const removed = Number(deleted.numDeletedRows);
    if (removed === 0) continue;
    deletedEvents += removed;
    compactedRuns += 1;
    if (summary !== null) {
      await db.updateTable("runs").set({ summary }).where("id", "=", run.id).execute();
    }
  }
  return { compactedRuns, deletedEvents };
}

/**
 * Prune `.log` files under the given directories oldest-first until their
 * combined size is below `maxLogBytes` (§13.4).
 */
export function pruneLogFiles(
  directories: readonly string[],
  maxBytes: number = DEFAULT_LOG_RETENTION_BYTES,
): { deletedFiles: number; deletedBytes: number } {
  const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
  for (const dir of directories) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".log")) continue;
      const path = join(dir, name);
      try {
        const stat = statSync(path);
        if (stat.isFile()) files.push({ path, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        // Ignore files that vanish between readdir and stat.
      }
    }
  }
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let total = files.reduce((sum, file) => sum + file.size, 0);
  let deletedFiles = 0;
  let deletedBytes = 0;
  for (const file of files) {
    if (total <= maxBytes) break;
    try {
      unlinkSync(file.path);
      total -= file.size;
      deletedFiles += 1;
      deletedBytes += file.size;
    } catch {
      // Best effort: a failed unlink keeps the file and the size total.
    }
  }
  return { deletedFiles, deletedBytes };
}

export async function runRetention(
  db: Kysely<Database>,
  opts: RetentionOptions & { logDirs?: readonly string[] } = {},
): Promise<RetentionResult> {
  const events = await compactRunEvents(db, opts);
  const logs = pruneLogFiles(opts.logDirs ?? [], opts.maxLogBytes ?? DEFAULT_LOG_RETENTION_BYTES);
  return {
    compactedRuns: events.compactedRuns,
    deletedEvents: events.deletedEvents,
    deletedLogFiles: logs.deletedFiles,
    deletedLogBytes: logs.deletedBytes,
  };
}
