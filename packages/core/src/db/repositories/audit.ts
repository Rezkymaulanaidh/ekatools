import { type AuditEventDto, newId } from "@ekatools/shared";
import { type Kysely, sql } from "kysely";
import type { Database } from "../schema";

export interface RecordAuditEventInput {
  projectId: string;
  taskId?: string | null;
  type: string;
  payload: unknown;
  now?: string;
}

interface AuditEventRow {
  id: string;
  projectId: string;
  taskId: string | null;
  type: string;
  payload: string;
  createdAt: string;
}

function parsePayload(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function toAuditEventDto(row: AuditEventRow): AuditEventDto {
  return {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId,
    type: row.type,
    payload: parsePayload(row.payload),
    createdAt: row.createdAt,
  };
}

export async function recordAuditEvent(
  db: Kysely<Database>,
  input: RecordAuditEventInput,
): Promise<AuditEventDto> {
  const id = newId("aud");
  const createdAt = input.now ?? new Date().toISOString();
  const serialized = JSON.stringify(input.payload === undefined ? null : input.payload) ?? "null";

  await db
    .insertInto("auditEvents")
    .values({
      id,
      projectId: input.projectId,
      taskId: input.taskId ?? null,
      type: input.type,
      payload: serialized,
      createdAt,
    })
    .execute();

  return {
    id,
    projectId: input.projectId,
    taskId: input.taskId ?? null,
    type: input.type,
    payload: parsePayload(serialized),
    createdAt,
  };
}

export async function listAuditEvents(
  db: Kysely<Database>,
  projectId: string,
  taskId?: string,
): Promise<AuditEventDto[]> {
  let query = db.selectFrom("auditEvents").selectAll().where("projectId", "=", projectId);
  if (taskId !== undefined) {
    query = query.where("taskId", "=", taskId);
  }
  const rows = await query.orderBy("createdAt", "asc").orderBy(sql`rowid`, "asc").execute();
  return rows.map(toAuditEventDto);
}
