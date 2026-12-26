import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DiffStat, RunEvent, TaskDto } from "@ekatools/shared";
import type { Kysely } from "kysely";
import type { ProjectRow } from "../db/repositories/projects";
import type { Database } from "../db/schema";
import type { ProcessExecutor } from "../sandbox/executor";
import { getGitStatus, runGit, runGitChecked } from "../workspace/git";
import type { AdapterRunResult, AgentAdapter } from "./types";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type AdapterRunAgentStatus = "succeeded" | "failed" | "cancelled";

export interface RunAdapterInput {
  db: Kysely<Database>;
  project: ProjectRow;
  task: TaskDto;
  runId: string;
  adapter: AgentAdapter;
  worktree: string;
  prompt?: string;
  /** Set to false when the caller owns event persistence/serialization. */
  persistEvents?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: RunEvent) => void;
  now?: () => Date;
  processExecutor?: ProcessExecutor;
}

export interface RunAdapterResult {
  status: AdapterRunAgentStatus;
  reason?: string;
  summary: string;
  diffStat: DiffStat;
  exitCode: number;
  durationMs: number;
}

// Wall-clock guard mirroring the built-in loop (loop.ts). Token budget is not
// applicable for adapters: external binaries do not report token usage.
const WALL_CLOCK_LIMIT_MS = 30 * 60 * 1000;

export function buildAdapterPrompt(task: TaskDto): string {
  const sections: string[] = [];
  sections.push(`## Task ${task.id}: ${task.title}\n${task.description}`);
  sections.push(`## Acceptance criteria\n${task.acceptance.map((item) => `- ${item}`).join("\n")}`);
  return sections.join("\n\n");
}

function diffStatFor(worktree: string): DiffStat {
  const stat = runGit(["diff", "--numstat", "HEAD"], { cwd: worktree });
  const status = getGitStatus(worktree);
  let files = status.dirtyFiles.length;
  let additions = 0;
  let deletions = 0;
  if (stat.ok) {
    for (const line of stat.stdout.split("\n")) {
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      const added = parts[0];
      const removed = parts[1];
      if (added && removed) {
        if (added !== "-") additions += Number.parseInt(added, 10) || 0;
        if (removed !== "-") deletions += Number.parseInt(removed, 10) || 0;
      }
    }
  }
  const untracked = runGit(["ls-files", "--others", "--exclude-standard"], { cwd: worktree });
  if (untracked.ok) {
    const untrackedFiles = untracked.stdout
      .split("\n")
      .filter((line) => line.trim().length > 0 && existsSync(join(worktree, line.trim())));
    for (const line of untrackedFiles) {
      const size = require("node:fs").statSync(join(worktree, line.trim())).size as number;
      additions += size > 0 ? Math.max(1, Math.ceil(size / 40)) : 0;
    }
    files = Math.max(files, untrackedFiles.length);
  }
  return { files, additions, deletions };
}

export async function runAdapter(input: RunAdapterInput): Promise<RunAdapterResult> {
  const now = input.now ?? (() => new Date());
  const startedAt = now();
  const runId = input.runId;
  const adapter = input.adapter;
  const prompt = input.prompt ?? buildAdapterPrompt(input.task);
  const signal = input.signal ?? new AbortController().signal;
  const logDir = join(input.worktree, ".ekatools", "runs", runId);
  mkdirSync(logDir, { recursive: true });

  let seq = 0;
  let adapterTerminal = false;
  let persistChain: Promise<void> = Promise.resolve();
  const persistEvent = (event: RunEvent): Promise<void> => {
    if (input.persistEvents === false) return persistChain;
    persistChain = persistChain.then(() =>
      input.db
        .insertInto("runEvents")
        .values({
          runId,
          seq: event.seq,
          type: event.type,
          payload: JSON.stringify(event),
          createdAt: event.at,
        })
        .execute()
        .then(() => undefined)
        .catch(() => undefined),
    );
    return persistChain;
  };

  const emit = (event: DistributiveOmit<RunEvent, "runId" | "seq" | "at">) => {
    seq += 1;
    const full = { ...event, runId, seq, at: now().toISOString() } as RunEvent;
    if (
      full.type === "run.finished" ||
      full.type === "run.failed" ||
      full.type === "run.cancelled"
    ) {
      adapterTerminal = true;
    }
    void persistEvent(full);
    input.onEvent?.(full);
  };

  emit({ type: "run.started", agent: adapter.id });
  await input.db
    .insertInto("runs")
    .values({
      id: runId,
      taskId: input.task.id,
      agent: adapter.id,
      model: null,
      status: "running",
      promptTokens: 0,
      outputTokens: 0,
      steps: 0,
      startedAt: startedAt.toISOString(),
      createdAt: startedAt.toISOString(),
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        agent: adapter.id,
        model: null,
        status: "running",
        startedAt: startedAt.toISOString(),
      }),
    )
    .execute()
    .catch(() => {});

  const finalize = async (
    finalStatus: AdapterRunAgentStatus,
    summary: string,
    reason?: string,
    errorMessage?: string,
    exitCode = 0,
  ): Promise<RunAdapterResult> => {
    const diffStat = diffStatFor(input.worktree);
    const finishedAt = now();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    if (finalStatus === "succeeded") {
      const add = runGit(["add", "-A"], { cwd: input.worktree });
      if (add.ok) {
        runGitChecked(
          [
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-m",
            `feat: ${input.task.id} ${input.task.title}`,
          ],
          { cwd: input.worktree },
        );
      }
      if (!adapterTerminal) {
        emit({
          type: "run.finished",
          status: "done",
          summary,
          diffStat,
        });
      }
    } else if (finalStatus === "cancelled") {
      if (!adapterTerminal) emit({ type: "run.cancelled", reason: reason ?? "cancelled" });
    } else {
      if (!adapterTerminal) {
        emit({
          type: "run.failed",
          status: "failed",
          error: errorMessage ?? reason ?? "failed",
        });
      }
    }
    await input.db
      .updateTable("runs")
      .set({
        status: finalStatus,
        exitCode: finalStatus === "succeeded" ? 0 : exitCode,
        error: errorMessage ?? null,
        finishedAt: finishedAt.toISOString(),
      })
      .where("id", "=", runId)
      .execute()
      .catch(() => {});
    await persistChain;
    return {
      status: finalStatus,
      ...(reason !== undefined ? { reason } : {}),
      summary,
      diffStat,
      exitCode,
      durationMs,
    };
  };

  if (now().getTime() - startedAt.getTime() > WALL_CLOCK_LIMIT_MS) {
    return finalize("failed", "Wall clock limit exceeded", "wall_clock", "wall_clock", 1);
  }

  let result: AdapterRunResult;
  try {
    result = await adapter.run({
      taskId: input.task.id,
      runId,
      worktree: input.worktree,
      prompt,
      signal,
      onEvent: emit,
      logDir,
      ...(input.processExecutor !== undefined
        ? { processExecutor: input.processExecutor }
        : {}),
    });
  } catch (error) {
    return finalize(
      "failed",
      "Adapter crashed",
      "adapter_error",
      error instanceof Error ? error.message : String(error),
      1,
    );
  }

  const diffStat = diffStatFor(input.worktree);
  const hasDiff = diffStat.files > 0;

  if (result.status === "cancelled") {
    return finalize("cancelled", "Run cancelled", "cancelled", undefined, result.exitCode);
  }
  if (result.status === "failed") {
    return finalize(
      "failed",
      "Adapter reported failure",
      "adapter_failed",
      `adapter_failed: exit code ${result.exitCode}`,
      result.exitCode,
    );
  }
  if (!hasDiff) {
    return finalize(
      "failed",
      "Adapter finished with exit 0 but the worktree has no changes",
      "no_changes",
      "no_changes",
      result.exitCode,
    );
  }
  return finalize("succeeded", "Adapter completed the task", undefined, undefined, result.exitCode);
}
