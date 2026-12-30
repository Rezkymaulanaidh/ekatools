import {
  newId,
  type PlanningMessage,
  type PlanningSessionDto,
  planningMessageSchema,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import type { Database } from "../schema";

interface PlanningSessionRow {
  id: string;
  projectId: string;
  messages: string;
  promptDraft: string;
  createdAt: string;
  updatedAt: string;
}

function parseMessages(raw: string): PlanningMessage[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const messages: PlanningMessage[] = [];
    for (const item of parsed) {
      const result = planningMessageSchema.safeParse(item);
      if (result.success) messages.push(result.data);
    }
    return messages;
  } catch {
    return [];
  }
}

function toDto(row: PlanningSessionRow): PlanningSessionDto {
  return {
    id: row.id,
    projectId: row.projectId,
    messages: parseMessages(row.messages),
    promptDraft: row.promptDraft,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function readPlanningSession(
  db: Kysely<Database>,
  projectId: string,
): Promise<PlanningSessionDto | null> {
  const row = await db
    .selectFrom("planningSessions")
    .selectAll()
    .where("projectId", "=", projectId)
    .executeTakeFirst();
  return row ? toDto(row) : null;
}

export async function writePlanningSession(
  db: Kysely<Database>,
  projectId: string,
  input: { messages: PlanningMessage[]; promptDraft: string },
  now: string = new Date().toISOString(),
): Promise<PlanningSessionDto> {
  const existing = await readPlanningSession(db, projectId);
  const messages = JSON.stringify(input.messages);
  if (existing) {
    await db
      .updateTable("planningSessions")
      .set({
        messages,
        promptDraft: input.promptDraft,
        updatedAt: now,
      })
      .where("projectId", "=", projectId)
      .execute();
    return {
      ...existing,
      messages: input.messages,
      promptDraft: input.promptDraft,
      updatedAt: now,
    };
  }

  const row: PlanningSessionRow = {
    id: newId("pln"),
    projectId,
    messages,
    promptDraft: input.promptDraft,
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("planningSessions").values(row).execute();
  return toDto(row);
}

export async function deletePlanningSession(
  db: Kysely<Database>,
  projectId: string,
): Promise<boolean> {
  const result = await db
    .deleteFrom("planningSessions")
    .where("projectId", "=", projectId)
    .executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}
