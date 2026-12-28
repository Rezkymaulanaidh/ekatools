import {
  type ChatMessageDto,
  type ChatMessageRole,
  type ChatMessageStatus,
  type ChatSessionDto,
  type ChatSessionExportBundle,
  type ChatToolCallDto,
  type ChatToolDecision,
  type ChatToolName,
  type ChatToolScope,
  type ChatToolStatus,
  type ChatUsage,
  newId,
} from "@ekatools/shared";
import { type Kysely, sql } from "kysely";
import type { Database } from "../schema";

function parseUsage(raw: string | null): ChatUsage | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ChatUsage>;
    if (typeof parsed.inputTokens !== "number" || typeof parsed.outputTokens !== "number")
      return null;
    return { inputTokens: parsed.inputTokens, outputTokens: parsed.outputTokens };
  } catch {
    return null;
  }
}

function serializeUsage(usage: ChatUsage | null): string | null {
  return usage ? JSON.stringify(usage) : null;
}

function parseInput(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function toSession(row: {
  id: string;
  projectId: string | null;
  title: string;
  archivedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}): ChatSessionDto {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    archivedAt: row.archivedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toMessage(row: {
  id: string;
  sessionId: string;
  role: ChatMessageRole;
  content: string;
  thinking: string | null;
  status: ChatMessageStatus;
  usageJson: string | null;
  createdAt: string;
  updatedAt: string;
}): ChatMessageDto {
  return {
    id: row.id,
    sessionId: row.sessionId,
    role: row.role,
    content: row.content,
    thinking: row.thinking,
    status: row.status,
    usage: parseUsage(row.usageJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toToolCall(row: {
  id: string;
  sessionId: string;
  messageId: string;
  toolName: ChatToolName;
  inputJson: string;
  scope: ChatToolScope;
  riskWarning: string | null;
  decision: ChatToolDecision;
  status: ChatToolStatus;
  resultText: string | null;
  errorText: string | null;
  createdAt: string;
  decidedAt: string | null;
  finishedAt: string | null;
}): ChatToolCallDto {
  return {
    id: row.id,
    sessionId: row.sessionId,
    messageId: row.messageId,
    toolName: row.toolName,
    input: parseInput(row.inputJson),
    scope: row.scope,
    riskWarning: row.riskWarning,
    decision: row.decision,
    status: row.status,
    resultText: row.resultText,
    errorText: row.errorText,
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
    finishedAt: row.finishedAt,
  };
}

export async function createChatSession(
  db: Kysely<Database>,
  input: { projectId: string | null; title: string; now?: string },
): Promise<ChatSessionDto> {
  const now = input.now ?? new Date().toISOString();
  const id = newId("chs");
  await db
    .insertInto("chatSessions")
    .values({
      id,
      projectId: input.projectId,
      title: input.title,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  return {
    id,
    projectId: input.projectId,
    title: input.title,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

export async function listChatSessions(
  db: Kysely<Database>,
  projectId: string | null,
  opts: { archived?: boolean } = {},
): Promise<ChatSessionDto[]> {
  let query = db.selectFrom("chatSessions").selectAll();
  query =
    projectId === null
      ? query.where("projectId", "is", null)
      : query.where("projectId", "=", projectId);
  query =
    opts.archived === true
      ? query.where("archivedAt", "is not", null)
      : query.where("archivedAt", "is", null);
  const rows = await query.orderBy("updatedAt", "desc").orderBy("createdAt", "desc").execute();
  return rows.map(toSession);
}

export async function archiveChatSession(
  db: Kysely<Database>,
  id: string,
  now: string = new Date().toISOString(),
): Promise<ChatSessionDto | undefined> {
  const row = await db
    .updateTable("chatSessions")
    .set({ archivedAt: now, updatedAt: now })
    .where("id", "=", id)
    .returningAll()
    .executeTakeFirst();
  return row ? toSession(row) : undefined;
}

export async function restoreChatSession(
  db: Kysely<Database>,
  id: string,
  now: string = new Date().toISOString(),
): Promise<ChatSessionDto | undefined> {
  const row = await db
    .updateTable("chatSessions")
    .set({ archivedAt: null, updatedAt: now })
    .where("id", "=", id)
    .returningAll()
    .executeTakeFirst();
  return row ? toSession(row) : undefined;
}

export async function deleteChatSession(db: Kysely<Database>, id: string): Promise<boolean> {
  const result = await db.deleteFrom("chatSessions").where("id", "=", id).executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

export async function getChatSession(
  db: Kysely<Database>,
  id: string,
): Promise<ChatSessionDto | undefined> {
  const row = await db
    .selectFrom("chatSessions")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? toSession(row) : undefined;
}

export async function createChatMessage(
  db: Kysely<Database>,
  input: {
    sessionId: string;
    role: ChatMessageRole;
    content: string;
    status?: ChatMessageStatus;
    thinking?: string | null;
    usage?: ChatUsage | null;
    now?: string;
  },
): Promise<ChatMessageDto> {
  const now = input.now ?? new Date().toISOString();
  const id = newId("chm");
  const row = {
    id,
    sessionId: input.sessionId,
    role: input.role,
    content: input.content,
    thinking: input.thinking ?? null,
    status: input.status ?? "complete",
    usageJson: serializeUsage(input.usage ?? null),
    createdAt: now,
    updatedAt: now,
  };
  await db.insertInto("chatMessages").values(row).execute();
  await db
    .updateTable("chatSessions")
    .set({ updatedAt: now })
    .where("id", "=", input.sessionId)
    .execute();
  return toMessage(row);
}

export async function updateChatMessage(
  db: Kysely<Database>,
  id: string,
  patch: {
    content?: string;
    thinking?: string | null;
    status?: ChatMessageStatus;
    usage?: ChatUsage | null;
  },
  now: string = new Date().toISOString(),
): Promise<ChatMessageDto | undefined> {
  const update: {
    content?: string;
    thinking?: string | null;
    status?: ChatMessageStatus;
    usageJson?: string | null;
    updatedAt: string;
  } = { updatedAt: now };
  if (patch.content !== undefined) update.content = patch.content;
  if (patch.thinking !== undefined) update.thinking = patch.thinking;
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.usage !== undefined) update.usageJson = serializeUsage(patch.usage);

  const row = await db
    .updateTable("chatMessages")
    .set(update)
    .where("id", "=", id)
    .returningAll()
    .executeTakeFirst();
  if (!row) return undefined;
  await db
    .updateTable("chatSessions")
    .set({ updatedAt: now })
    .where("id", "=", row.sessionId)
    .execute();
  return toMessage(row);
}

export async function listChatMessages(
  db: Kysely<Database>,
  sessionId: string,
): Promise<ChatMessageDto[]> {
  const rows = await db
    .selectFrom("chatMessages")
    .selectAll()
    .where("sessionId", "=", sessionId)
    .orderBy("createdAt", "asc")
    .orderBy(sql`rowid`, "asc")
    .execute();
  return rows.map(toMessage);
}

export async function createChatToolCall(
  db: Kysely<Database>,
  input: {
    sessionId: string;
    messageId: string;
    toolName: ChatToolName;
    input: Record<string, unknown>;
    scope: ChatToolScope;
    riskWarning?: string | null;
    now?: string;
  },
): Promise<ChatToolCallDto> {
  const now = input.now ?? new Date().toISOString();
  const id = newId("cht");
  const row = {
    id,
    sessionId: input.sessionId,
    messageId: input.messageId,
    toolName: input.toolName,
    inputJson: JSON.stringify(input.input),
    scope: input.scope,
    riskWarning: input.riskWarning ?? null,
    decision: "pending" as const,
    status: "pending" as const,
    resultText: null,
    errorText: null,
    createdAt: now,
    decidedAt: null,
    finishedAt: null,
  };
  await db.insertInto("chatToolCalls").values(row).execute();
  return toToolCall(row);
}

export async function updateChatToolCall(
  db: Kysely<Database>,
  id: string,
  patch: {
    decision?: ChatToolDecision;
    status?: ChatToolStatus;
    resultText?: string | null;
    errorText?: string | null;
    decidedAt?: string | null;
    finishedAt?: string | null;
  },
): Promise<ChatToolCallDto | undefined> {
  const update: {
    decision?: ChatToolDecision;
    status?: ChatToolStatus;
    resultText?: string | null;
    errorText?: string | null;
    decidedAt?: string | null;
    finishedAt?: string | null;
  } = {};
  if (patch.decision !== undefined) update.decision = patch.decision;
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.resultText !== undefined) update.resultText = patch.resultText;
  if (patch.errorText !== undefined) update.errorText = patch.errorText;
  if (patch.decidedAt !== undefined) update.decidedAt = patch.decidedAt;
  if (patch.finishedAt !== undefined) update.finishedAt = patch.finishedAt;

  const row = await db
    .updateTable("chatToolCalls")
    .set(update)
    .where("id", "=", id)
    .returningAll()
    .executeTakeFirst();
  return row ? toToolCall(row) : undefined;
}

export async function getChatToolCall(
  db: Kysely<Database>,
  id: string,
): Promise<ChatToolCallDto | undefined> {
  const row = await db
    .selectFrom("chatToolCalls")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? toToolCall(row) : undefined;
}

export async function listChatToolCalls(
  db: Kysely<Database>,
  sessionId: string,
): Promise<ChatToolCallDto[]> {
  const rows = await db
    .selectFrom("chatToolCalls")
    .selectAll()
    .where("sessionId", "=", sessionId)
    .orderBy("createdAt", "asc")
    .orderBy(sql`rowid`, "asc")
    .execute();
  return rows.map(toToolCall);
}

export async function deleteChatMessage(
  db: Kysely<Database>,
  sessionId: string,
  messageId: string,
): Promise<boolean> {
  const existing = await db
    .selectFrom("chatMessages")
    .select("id")
    .where("id", "=", messageId)
    .where("sessionId", "=", sessionId)
    .executeTakeFirst();
  if (!existing) return false;
  await db.deleteFrom("chatMessages").where("id", "=", messageId).execute();
  await db
    .updateTable("chatSessions")
    .set({ updatedAt: new Date().toISOString() })
    .where("id", "=", sessionId)
    .execute();
  return true;
}

export async function exportChatSession(
  db: Kysely<Database>,
  sessionId: string,
): Promise<ChatSessionExportBundle | undefined> {
  const session = await getChatSession(db, sessionId);
  if (!session) return undefined;
  const messages = await listChatMessages(db, sessionId);
  const toolCalls = await listChatToolCalls(db, sessionId);
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    session: {
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    },
    messages,
    toolCalls,
  };
}

export async function importChatSession(
  db: Kysely<Database>,
  bundle: ChatSessionExportBundle,
  input: { projectId: string | null; now?: string },
): Promise<ChatSessionDto> {
  const now = input.now ?? new Date().toISOString();
  const sessionId = newId("chs");
  const sessionRow = {
    id: sessionId,
    projectId: input.projectId,
    title: bundle.session.title,
    archivedAt: null,
    createdAt: safeIso(bundle.session.createdAt, now),
    updatedAt: now,
  };
  await db.insertInto("chatSessions").values(sessionRow).execute();

  const messageIds = new Map<string, string>();
  for (const message of bundle.messages) {
    if (messageIds.has(message.id)) continue;
    const id = newId("chm");
    messageIds.set(message.id, id);
    await db
      .insertInto("chatMessages")
      .values({
        id,
        sessionId,
        role: message.role,
        content: message.content,
        thinking: message.thinking,
        status: message.status === "streaming" ? "error" : message.status,
        usageJson: serializeUsage(message.usage),
        createdAt: safeIso(message.createdAt, now),
        updatedAt: now,
      })
      .execute();
  }

  for (const call of bundle.toolCalls) {
    const messageId = messageIds.get(call.messageId);
    if (!messageId) continue;
    const status =
      call.status === "pending" || call.status === "running" ? "cancelled" : call.status;
    await db
      .insertInto("chatToolCalls")
      .values({
        id: newId("cht"),
        sessionId,
        messageId,
        toolName: call.toolName,
        inputJson: JSON.stringify(call.input),
        scope: call.scope,
        riskWarning: call.riskWarning,
        decision: call.decision,
        status,
        resultText: call.resultText,
        errorText: call.errorText,
        createdAt: safeIso(call.createdAt, now),
        decidedAt: call.decidedAt === null ? null : safeIso(call.decidedAt, now),
        finishedAt: call.finishedAt === null ? null : safeIso(call.finishedAt, now),
      })
      .execute();
  }

  return toSession(sessionRow);
}

function safeIso(value: string, fallback: string): string {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? fallback : new Date(parsed).toISOString();
}

export async function recoverInterruptedChatState(
  db: Kysely<Database>,
  now: string = new Date().toISOString(),
): Promise<{ messages: number; toolCalls: number }> {
  const messageResult = await db
    .updateTable("chatMessages")
    .set({ status: "error", updatedAt: now })
    .where("status", "=", "streaming")
    .executeTakeFirst();
  const toolResult = await db
    .updateTable("chatToolCalls")
    .set({ status: "cancelled", finishedAt: now })
    .where("status", "in", ["pending", "running"])
    .executeTakeFirst();
  return {
    messages: Number(messageResult.numUpdatedRows),
    toolCalls: Number(toolResult.numUpdatedRows),
  };
}
