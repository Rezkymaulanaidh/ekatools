import { newId } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "../schema";

export type ApprovalDecisionKind = "approved" | "rejected" | "partial";

export interface ApprovalRow {
  id: string;
  taskId: string;
  runId: string | null;
  scope: string;
  decision: ApprovalDecisionKind;
  notes: string | null;
  mergeSha: string | null;
  createdAt: string;
}

export interface InsertApprovalInput {
  taskId: string;
  runId?: string | null;
  scope: string;
  decision: ApprovalDecisionKind;
  notes?: string | null;
  mergeSha?: string | null;
  createdAt?: string;
}

function toApprovalRow(row: ApprovalRow): ApprovalRow {
  return {
    id: row.id,
    taskId: row.taskId,
    runId: row.runId,
    scope: row.scope,
    decision: row.decision,
    notes: row.notes,
    mergeSha: row.mergeSha,
    createdAt: row.createdAt,
  };
}

export async function insertApproval(
  db: Kysely<Database>,
  input: InsertApprovalInput,
): Promise<ApprovalRow> {
  const id = newId("apr");
  const createdAt = input.createdAt ?? new Date().toISOString();
  await db
    .insertInto("approvals")
    .values({
      id,
      taskId: input.taskId,
      runId: input.runId ?? null,
      scope: input.scope,
      decision: input.decision,
      notes: input.notes ?? null,
      mergeSha: input.mergeSha ?? null,
      createdAt,
    })
    .execute();
  return {
    id,
    taskId: input.taskId,
    runId: input.runId ?? null,
    scope: input.scope,
    decision: input.decision,
    notes: input.notes ?? null,
    mergeSha: input.mergeSha ?? null,
    createdAt,
  };
}

export async function listApprovalsForTask(
  db: Kysely<Database>,
  taskId: string,
): Promise<ApprovalRow[]> {
  const rows = await db
    .selectFrom("approvals")
    .selectAll()
    .where("taskId", "=", taskId)
    .orderBy(sql`rowid`, "asc")
    .execute();
  return rows.map(toApprovalRow);
}

export async function findLatestApprovalForTask(
  db: Kysely<Database>,
  taskId: string,
): Promise<ApprovalRow | undefined> {
  const row = await db
    .selectFrom("approvals")
    .selectAll()
    .where("taskId", "=", taskId)
    .orderBy(sql`rowid`, "desc")
    .executeTakeFirst();
  return row ? toApprovalRow(row) : undefined;
}
