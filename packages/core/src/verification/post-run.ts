import type { ProjectConfig, TaskDto } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { recordAuditEvent } from "../db/repositories/audit";
import type { Database } from "../db/schema";
import { collectTaskChangedFiles } from "../monorepo";
import {
  resolveVerificationCommands,
  runAndEvaluateVerification,
  type VerificationExecutor,
  type VerificationResult,
} from "./index";

export interface RepairAttemptInput {
  attempt: number;
  failureNotes: string[];
}

export interface RepairAttemptResult {
  runId: string;
  status: "succeeded" | "failed" | "cancelled";
}

export type PostRunRepairHandler = (input: RepairAttemptInput) => Promise<RepairAttemptResult>;

export interface RunPostRunVerificationInput {
  db: Kysely<Database>;
  projectId: string;
  task: TaskDto;
  config: ProjectConfig;
  worktree: string;
  runId: string;
  changedFiles?: string[];
  repair?: PostRunRepairHandler;
  executor?: VerificationExecutor;
  now?: () => Date;
}

export interface PostRunVerificationResult {
  status: "skipped" | "passed" | "failed";
  attempts: number;
  verification: VerificationResult | null;
  history: VerificationResult[];
}

function failureNotes(result: VerificationResult, attempt: number): string[] {
  const notes: string[] = [`Verification attempt ${attempt + 1} failed.`];
  for (const reason of result.definitionOfDone.unmet) {
    notes.push(`Definition of done: ${reason}`);
  }
  for (const evidence of result.evidence) {
    if (evidence.status === "passed" || evidence.status === "skipped") continue;
    const command = evidence.command ? ` (${evidence.command})` : "";
    notes.push(`Check ${evidence.kind} failed${command}: ${evidence.summary}`);
  }
  return notes.slice(0, 12);
}

export async function runPostRunVerification(
  input: RunPostRunVerificationInput,
): Promise<PostRunVerificationResult> {
  const verification = input.config.verification;
  if (!verification.enabled || !verification.autoRun) {
    return { status: "skipped", attempts: 0, verification: null, history: [] };
  }
  const changedFiles =
    input.changedFiles ??
    (input.config.monorepo.enabled
      ? collectTaskChangedFiles(input.worktree, input.task)
      : undefined);
  const commands = resolveVerificationCommands(input.worktree, input.config, changedFiles);
  if (commands.length === 0) {
    return { status: "skipped", attempts: 0, verification: null, history: [] };
  }

  const history: VerificationResult[] = [];
  let current = await runAndEvaluateVerification({
    db: input.db,
    projectId: input.projectId,
    task: input.task,
    config: input.config,
    cwd: input.worktree,
    runId: input.runId,
    commands,
    ...(changedFiles !== undefined ? { changedFiles } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
    ...(input.executor !== undefined ? { executor: input.executor } : {}),
  });
  history.push(current);

  let attempts = 0;
  const maxAttempts = input.config.verification.autoRepairAttempts;
  while (current.run.status !== "passed" && attempts < maxAttempts && input.repair !== undefined) {
    attempts += 1;
    const notes = failureNotes(current, attempts - 1);
    const repair = await input.repair({ attempt: attempts, failureNotes: notes });
    if (repair.status === "cancelled") break;
    if (repair.status !== "succeeded") {
      await recordAuditEvent(input.db, {
        projectId: input.projectId,
        taskId: input.task.id,
        type: "verification.repair_failed",
        payload: { attempt: attempts, runId: repair.runId, status: repair.status },
      });
      continue;
    }
    current = await runAndEvaluateVerification({
      db: input.db,
      projectId: input.projectId,
      task: input.task,
      config: input.config,
      cwd: input.worktree,
      runId: repair.runId,
      commands,
      ...(changedFiles !== undefined ? { changedFiles } : {}),
      ...(input.now !== undefined ? { now: input.now } : {}),
      ...(input.executor !== undefined ? { executor: input.executor } : {}),
    });
    history.push(current);
  }

  const passed = current.run.status === "passed";
  await recordAuditEvent(input.db, {
    projectId: input.projectId,
    taskId: input.task.id,
    type: "verification.post_run",
    payload: {
      runId: input.runId,
      verificationRunId: current.run.id,
      status: passed ? "passed" : "failed",
      attempts,
      summary: current.run.summary,
    },
  });

  return {
    status: passed ? "passed" : "failed",
    attempts,
    verification: current,
    history,
  };
}
