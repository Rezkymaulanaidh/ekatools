# Web AI Agent Chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Do not dispatch subagents; the user requires native execution.

**Goal:** Add a web-only floating, draggable AI assistant chat that streams text/thinking, can inspect and operate on the local machine only after explicit per-tool-call approval, and keeps project/workspace history in SQLite.

**Architecture:** A dedicated `chat` domain in core owns persistence, streaming LLM loop, tool broker, policy checks, and cancellation. The server wraps each turn in an in-memory `ChatRegistry` with SSE and approval promises; routes live under `/api/chat` behind the existing auth/CSRF/origin middleware. The web mounts a global `ChatWidget` in `Layout.tsx` with pure drag/position/event-reducer helpers tested without a DOM.

**Tech Stack:** Bun, TypeScript strict, Hono, React/Vite, Kysely + SQLite, Zod 4, Vercel AI SDK 7.1.15 (`streamText`, `jsonSchema`, `tool`), existing agent policy/shell helpers.

**Spec:** `docs/superpowers/specs/2026-12-25-web-agent-chat-design.md`

## Global Constraints

- Web UI only; no CLI chat command and no new provider integration.
- All `/api/chat` routes use existing bearer token, CSRF (mutations), origin, and loopback middleware.
- Every tool call — including reads — must be persisted as `pending` and approved per call before execution; no approve-all, remembered approvals, or approval reuse.
- Pending tool arguments are immutable; execution reads the persisted input and runs it exactly once. Changed args require a new model tool call.
- Existing policy hard-deny rules are a non-overridable floor; `deny` is recorded, never executed, and cannot be approved. High-risk confirmation rules add a card warning but still require approval.
- Full machine access has no sandbox; UI and docs must state approved commands run as the server user.
- Model text/thinking render as plain text only; never use `dangerouslySetInnerHTML`.
- Tool output is capped and secret-redacted before streaming, persistence, or audit.
- No live provider/GitHub/network calls in tests; inject fake LLM/tool runners.
- Existing task agent tools stay worktree-scoped; existing `generateText` contracts and tests stay intact.
- Use already-installed workspace dependencies only; do not add a runtime dependency or a new DOM test framework.
- Do not commit unrelated untracked workspace handoff or temporary note files; remove temporary working notes before the final response and never cite them in deliverables.
- No local `eka` install, no `./install.sh` run. Verify with automated commands only.

## Review Focus

- Concurrent or duplicate Approve/Deny clicks must execute a tool at most once and return conflict for the loser.
- Server restart with a streaming message and pending/running tool call must mark them interrupted/cancelled and never execute stale approvals.
- Hard-deny inside a compound command (`echo ok && sudo ls`) cannot be bypassed by approval; outside-project paths must be flagged on the approval card.
- Cancel while a command is running must abort the stream, kill the process group, and mark pending/running calls cancelled.
- Project/workspace/session scoping must never leak history or SSE events across scopes, and workspace sessions cannot write project audit rows.

## File Structure

- Shared: `packages/shared/src/chat.ts`, `schemas/chat.ts`, `errors.ts`, `ids.ts`, `index.ts`.
- Core: `src/db/migrations/index.ts`, `src/db/schema.ts`, `src/db/repositories/chat.ts`, `src/llm/types.ts`, `src/llm/providers.ts`, `src/agent/tools.ts`, `src/chat/{constants,tool-broker,runner}.ts`, `src/index.ts`.
- Server: `src/chat/{registry,runtime}.ts`, `src/routes/chat.ts`, `src/app.ts`, `src/routes/context.ts`, `src/index.ts`, tests.
- Web: `src/lib/chat.ts`, `src/components/chat/ChatWidget.tsx`, `src/components/Layout.tsx`, `src/app.tsx`, `test/chat.test.ts`.
- Docs: `docs/chat.md`, `docs/api.md`, `docs/concepts.md`, `docs/troubleshooting.md`, `docs/release-checklist.md`, `README.md`, `CHANGELOG.md`, manifests and `packages/shared/src/constants.ts`.

---

### Task 1: Shared chat contracts, migration, schema, and repositories

**Files:**
- Create: `packages/shared/src/chat.ts`, `packages/shared/src/schemas/chat.ts`, `packages/shared/test/chat.test.ts`
- Modify: `packages/shared/src/{errors,ids,index,constants}.ts`, `packages/core/src/db/{migrations/index,schema}.ts`, `packages/core/src/index.ts`
- Create: `packages/core/src/db/repositories/chat.ts`, `packages/core/test/chat/repository.test.ts`
- Modify: `packages/core/test/db/migrations.test.ts` (update expected migration list/version/table names, including rollback tests)

**Interfaces:**
- Produces shared DTOs: `ChatUsage {inputTokens:number; outputTokens:number}`; `ChatSessionDto {id, projectId: string|null, title, createdAt, updatedAt}`; `ChatMessageDto {id, sessionId, role: "user"|"assistant", content, thinking: string|null, status: "streaming"|"complete"|"error"|"cancelled", usage: ChatUsage|null, createdAt, updatedAt}`; `ChatToolCallDto {id, sessionId, messageId, toolName, input: Record<string,unknown>, scope, riskWarning: string|null, decision, status, resultText: string|null, errorText: string|null, createdAt, decidedAt, finishedAt}`; `ChatActiveTurnDto {sessionId, messageId, userMessageId, status: "thinking"|"streaming"|"waiting_approval"|"running_tool", text, thinking, pendingToolCallId: string|null, startedAt}`; `ChatSnapshot {session, messages, toolCalls, activeTurn: ChatActiveTurnDto|null}`; `ChatSessionsResponse {sessions}`; `SendChatMessageResponse {userMessage, assistantMessage, activeTurn}`; `ChatDecisionResponse {toolCallId, decision}`; `ChatCancelResponse {cancelled:boolean}`.
- Produces request schemas `createChatSessionRequestSchema`, `sendChatMessageRequestSchema`, `chatToolDecisionRequestSchema` and exported message/status/tool literal unions/types. Request-size constants `CHAT_MESSAGE_MAX_LENGTH = 20_000` and `CHAT_TITLE_MAX_LENGTH = 80` live in `packages/shared/src/constants.ts`.
- Produces repository functions: `createChatSession`, `listChatSessions`, `getChatSession`, `createChatMessage`, `updateChatMessage`, `listChatMessages`, `createChatToolCall`, `updateChatToolCall`, `getChatToolCall`, `listChatToolCalls`, `recoverInterruptedChatState`.

**Steps:**
- [ ] Write `packages/shared/test/chat.test.ts`: schema accepts `{projectId?: string, title?: string}` and rejects unknown/empty fields and titles over 80 chars; send schema accepts non-empty `content` up to 20,000 chars and rejects blank/too long; decision schema accepts only `\"approve\" | \"deny\"`; DTO/event shapes typecheck; `CONFLICT_CHAT_TURN_ACTIVE` and `CONFLICT_CHAT_TOOL_CALL` map to HTTP 409; `newId(\"chs\"...)`, `newId(\"chm\"...)`, `newId(\"cht\"...)` keep prefixes.
- [ ] Run `bun --bun vitest run packages/shared/test/chat.test.ts`; expect failure because chat module/error codes are missing.
- [ ] Implement shared contracts and constants. Export `ChatEvent` union: `turn.started {messageId,userMessageId}`, `thinking.delta {messageId,delta}`, `text.delta {messageId,delta}`, `tool.call|tool.started|tool.result|tool.denied {messageId,toolCall}`, `message.completed {message}`, `turn.completed {messageId}`, `turn.failed {messageId,error}`, `turn.cancelled {messageId}`, each with `{sessionId, at}`. Add `CONFLICT_CHAT_TURN_ACTIVE` and `CONFLICT_CHAT_TOOL_CALL` to `ErrorCode` and `CONFLICT_CODES`; add `chs|chm|cht` to `IdPrefix`.
- [ ] Add migration version 5 (`chat`) to `migrations` array with `chat_sessions` (`id`, nullable `project_id REFERENCES projects(id) ON DELETE CASCADE`, `title`, `created_at`, `updated_at`), `chat_messages` (`id`, `session_id REFERENCES chat_sessions(id) ON DELETE CASCADE`, `role` check user/assistant, `content`, nullable `thinking`, `status` check complete/streaming/error/cancelled, nullable `usage_json`, timestamps), `chat_tool_calls` (`id`, `session_id REFERENCES chat_sessions(id) ON DELETE CASCADE`, `message_id REFERENCES chat_messages(id) ON DELETE CASCADE`, `tool_name` check six names, `input_json`, `scope` check inside_project/outside_project, nullable `risk_warning`, `decision` check pending/approved/denied, `status` check pending/approved/running/succeeded/failed/denied/cancelled, nullable `result_text`/`error_text`, timestamps including `decided_at`/`finished_at`) plus session/message indexes. Add Kysely `ChatSessionsTable`, `ChatMessagesTable`, `ChatToolCallsTable` and `Database` keys `chatSessions`, `chatMessages`, `chatToolCalls` (camelCase maps via existing CamelCasePlugin).
- [ ] Implement `repositories/chat.ts` using `newId(\"chs\"|\"chm\"|\"cht\")`, JSON string/parse helpers, and caller-supplied default workspace title; `createChatMessage` updates the session `updatedAt`; `createChatToolCall` starts decision/status `pending`; `updateChatMessage` persists content/thinking/status/usageJson/timestamps; `updateChatToolCall` persists decision/status/resultText/errorText/decidedAt/finishedAt and never mutates tool name/input/scope; `recoverInterruptedChatState(db, now?)` sets all `streaming` messages to `status:\"error\"` and all `pending`/`running` tool calls to `status:\"cancelled\"` with `finishedAt`, returning counts.
- [ ] Write `packages/core/test/chat/repository.test.ts`: fresh DB migrates to version 5; create/list sessions for a project and for workspace (`projectId null`) are isolated newest-first; deleting a project cascades its chat sessions and workspace sessions remain; messages round-trip thinking/usage/status and update session `updatedAt`; tool call pending -> approve -> succeeded persists result/decided/finished times without input mutation; recovery changes only streaming/pending/running rows and leaves complete/succeeded rows untouched.
- [ ] Update `migrations.test.ts` expectations to applied `[1,2,3,4,5]`, version `5`, and the three chat tables, including rollback expectations. Run `bun --bun vitest run packages/shared/test/chat.test.ts packages/core/test/chat/repository.test.ts packages/core/test/db/migrations.test.ts`; expect PASS.
- [ ] Commit: `git add packages/shared/src/chat.ts packages/shared/src/schemas/chat.ts packages/shared/src/errors.ts packages/shared/src/ids.ts packages/shared/src/index.ts packages/shared/src/constants.ts packages/shared/test/chat.test.ts packages/core/src/db/migrations/index.ts packages/core/src/db/schema.ts packages/core/src/db/repositories/chat.ts packages/core/src/index.ts packages/core/test/chat/repository.test.ts packages/core/test/db/migrations.test.ts && git commit -m "feat(chat): add chat contracts and persistence"`.

---

### Task 2: Streaming chat LLM contract and provider wrapper

**Files:**
- Modify: `packages/core/src/llm/types.ts`, `packages/core/src/llm/providers.ts`
- Create: `packages/core/test/llm/chat-stream.test.ts`

**Interfaces:**
- Produces `LlmToolCall {id,name,input}`, `LlmChatMessage` (`user` content; `assistant` content/thinking?/toolCalls?; `tool` toolCallId/toolName/content), `LlmToolDefinition {name,description,parameters: Record<string,unknown>}`, `LlmStreamInput {system,messages,tools,maxOutputTokens?,temperature?,signal?}`, `LlmStreamEvent` (`thinking-delta`, `text-delta`, `tool-call`, `finish` with usage/finishReason), `LlmChatClient = LlmClient & { streamChat(input): AsyncIterable<LlmStreamEvent> }`.
- `LlmClient` adds optional `streamChat?` so existing fakes remain valid; `createLlmClient` returns `LlmChatClient` with `generateText` and `streamChat`.

**Steps:**
- [ ] Write `packages/core/test/llm/chat-stream.test.ts`: existing `generateText` tests still pass; `createLlmClient` with `OPENAI_API_KEY="test-key"` returns a client with `typeof streamChat === "function"`; export and test pure mapper helpers if added (assistant tool-call + tool result messages map to SDK messages; tool definitions map to SDK tools) without network calls; invalid provider/model errors remain unchanged.
- [ ] Run targeted test; expect failure because streaming types/method are missing.
- [ ] Implement `streamChat` in `types.ts` and `providers.ts` using installed AI SDK 7.1.15: `streamText({model, system, messages, tools, maxOutputTokens, temperature, abortSignal})`; map neutral messages to `ModelMessage` (`assistant` text + `tool-call` parts, `tool` `tool-result` parts with text output); map `LlmToolDefinition` via `tool({description, inputSchema: jsonSchema(parameters)})` with no `execute`; iterate `result.stream`, map `text-delta` -> `text-delta`, `reasoning-delta` -> `thinking-delta`, `tool-call` -> `tool-call` with `toolCallId/toolName/input`, then after stream yield `finish` with `await result.finishReason` and normalized `await result.usage` (`inputTokens ?? 0`, `outputTokens ?? 0`). Catch errors, redact API key via existing `redactSecret`, throw `EkaError("LLM_REQUEST_FAILED", ...)`. Verify exact property names against installed `ai` types while implementing.
- [ ] Run `bun --bun vitest run packages/core/test/llm/chat-stream.test.ts packages/core/test/llm/providers.test.ts` and `bun run typecheck`; expect PASS.
- [ ] Commit: `git add packages/core/src/llm/types.ts packages/core/src/llm/providers.ts packages/core/test/llm/chat-stream.test.ts && git commit -m "feat(chat): add streaming LLM chat client"`.

---

### Task 3: Chat tool broker with full-machine paths and policy floor

**Files:**
- Create: `packages/core/src/chat/constants.ts`, `packages/core/src/chat/tool-broker.ts`, `packages/core/test/chat/tool-broker.test.ts`
- Modify: `packages/core/src/agent/tools.ts` (export low-level helpers only), `packages/core/src/index.ts`

**Interfaces:**
- `CHAT_TOOL_NAMES = ["read_file","list_dir","search_files","write_file","edit_file","run_command"] as const`.
- Constants in `chat/constants.ts`: re-export shared `CHAT_MESSAGE_MAX_LENGTH = 20_000` and `CHAT_TITLE_MAX_LENGTH = 80` (single source in shared), plus `CHAT_MAX_MODEL_STEPS = 8`, `CHAT_CONTEXT_MAX_MESSAGES = 40`, `CHAT_COMMAND_TIMEOUT_DEFAULT_SECONDS = 60`, `CHAT_COMMAND_TIMEOUT_MAX_SECONDS = 300`, `CHAT_OUTPUT_MAX_BYTES = 32_000`, `CHAT_READ_MAX_BYTES = 200_000`, `CHAT_WRITE_MAX_BYTES = 200_000`, `CHAT_SEARCH_MAX_MATCHES = 100`, `CHAT_SEARCH_MAX_FILES = 20_000`, `CHAT_LIST_MAX_ENTRIES = 200`, `CHAT_LIST_DEPTH = 2`.
- `ChatToolRuntimeContext {projectRoot: string|null; homeDir: string; policy: ProjectConfig["policy"]; knownSecrets?: string[]}`.
- `PreparedChatToolCall {toolName, input: Record<string,unknown>, scope: ChatToolScope, riskWarning: string|null, policyDecision: "allow"|"ask"|"deny", policyReason: string}`.
- `ChatToolExecutionResult {ok: boolean; output: string; error?: string; exitCode?: number}`.
- `getChatToolDefinitions(): LlmToolDefinition[]`, `validateChatToolInput(toolName, input): Record<string,unknown>`, `resolveChatPath(rawPath, context): string`, `classifyChatToolScope(toolName, input, context): ChatToolScope`, `prepareChatToolCall(toolName, input, context): PreparedChatToolCall`, `executeChatToolCall(prepared, context & {signal?: AbortSignal}): Promise<ChatToolExecutionResult>`.

**Steps:**
- [ ] Write `packages/core/test/chat/tool-broker.test.ts` covering: definitions expose all six names with camelCase schemas (`read_file {path,offset?,limit?}`, `list_dir {path}`, `search_files {path,query,glob?}`, `write_file {path,content}`, `edit_file {path,oldText,newText,replaceAll?}`, `run_command {command,cwd?,timeout?}`); relative paths resolve against project root for project chats and home for workspace chats; `~` expands to home; absolute paths accepted; `../outside` and absolute outside paths classify `outside_project`; `sudo ls` and `echo ok && sudo ls` classify policy `deny`; `rm -rf node_modules` and `git reset --hard` classify `ask` with non-null `riskWarning`; normal `echo ok` allows; read/list/search/write/edit work on temp dirs; edit rejects duplicate match when `replaceAll` false and replaces all when true; run_command runs echo, returns failure/exitCode on non-zero, caps/truncates output at `CHAT_OUTPUT_MAX_BYTES`, redacts known secrets from command and file output, times out a `sleep 5` quickly with `timeout:1`, and abort signal kills a long-running command quickly; invalid args, timeout above 300, oversized write content, and missing required fields throw `VALIDATION_ERROR`.
- [ ] Run `bun --bun vitest run packages/core/test/chat/tool-broker.test.ts`; expect failure (module missing).
- [ ] Export existing `spawnCommand`, `walkFiles`, and `matchesGlob` from `agent/tools.ts` without changing `createAgentTools` behavior or tests. Implement tool broker:
  - `resolveChatPath`: reject empty/NUL; expand `~` using `homeDir`; absolute stays absolute; relative base is `projectRoot ?? homeDir`; return `resolve(...)`. `classifyChatToolScope`: use target path (for `run_command` use resolved `cwd ?? "."`) and return `inside_project` only when `projectRoot !== null` and resolved path is within it (`relative(projectRoot, target)` does not start `..` and is not absolute); otherwise `outside_project`.
  - Validate inputs with local Zod schemas matching the JSON schemas; `prepareChatToolCall` validates, classifies scope, and runs existing `createPolicy`/`evaluateToolCall` for `run_command` (convert project policy to `{policy:{allow,deny,requireConfirmation}, mode}`); `ask` sets `riskWarning` to policy reason; non-command tools are `allow` unless validation fails. Never let `ask` bypass mandatory approval.
  - Execute only when `policyDecision !== "deny"`; deny throws `EkaError("POLICY_DENIED", reason)`. Validate `run_command.timeout` as integer 1..300 seconds (reject >300 with `VALIDATION_ERROR`); `read_file` reads at most 200KB, rejects binary/large, returns numbered selected lines; `list_dir` walks depth 2 skipping symlinks/heavy dirs like existing helper; `search_files` does literal substring matching with optional glob and caps 100 matches; `write_file` creates parent dirs up to 200KB content; `edit_file` validates non-empty oldText, unique unless replaceAll; `run_command` defaults cwd to `projectRoot ?? homeDir`, timeout 60 default, calls exported `spawnCommand`, returns `ok`/`output`/`exitCode`/`error` without changing existing spawn/timeout/abort behavior.
  - Sanitize every output/error with `redactOutput(text, knownSecrets)` and `capToolOutput(..., CHAT_OUTPUT_MAX_BYTES)` before returning. Keep existing worktree tool tests unchanged.
- [ ] Run `bun --bun vitest run packages/core/test/chat/tool-broker.test.ts packages/core/test/agent/tools.test.ts packages/core/test/agent/policy.test.ts packages/core/test/security/policy-security.test.ts`; expect PASS.
- [ ] Commit: `git add packages/core/src/chat/constants.ts packages/core/src/chat/tool-broker.ts packages/core/src/agent/tools.ts packages/core/src/index.ts packages/core/test/chat/tool-broker.test.ts && git commit -m "feat(chat): add full-machine tool broker"`.

---

### Task 4: Chat turn runner with approvals, streaming, cancellation, and recovery-safe history

**Files:**
- Create: `packages/core/src/chat/runner.ts`, `packages/core/test/chat/runner.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- `ChatTurnAuditEvent {type: "chat.tool.approved"|"chat.tool.denied"|"chat.tool.executed"|"chat.tool.failed"; sessionId, projectId: string|null, toolCallId, toolName, scope, status}`.
- `RunChatTurnInput {db, session, userMessage, assistantMessage, llm: LlmChatClient, toolContext: ChatToolRuntimeContext, signal: AbortSignal, now?: ()=>string, emit?: (event: ChatEvent)=>void, requestToolDecision: (input: {toolCall: ChatToolCallDto; prepared: PreparedChatToolCall; signal: AbortSignal})=>Promise<"approve"|"deny">, audit?: (event: ChatTurnAuditEvent)=>Promise<void>|void, executeTool?: typeof executeChatToolCall}`.
- `RunChatTurnResult {status: "completed"|"failed"|"cancelled"; message: ChatMessageDto; usage: ChatUsage}`.
- `buildChatLlmMessages(input: {messages: ChatMessageDto[]; toolCalls: ChatToolCallDto[]}): LlmChatMessage[]` and `CHAT_SYSTEM_PROMPT` exported from runner.
- `runChatTurn(input): Promise<RunChatTurnResult>`.

**Steps:**
- [ ] Write `packages/core/test/chat/runner.test.ts` with a scripted fake `LlmChatClient` (async generators yield scripted events and record requests), temp SQLite DB/sessions/messages, and a controlled `requestToolDecision` deferred. Cover:
  - streaming: thinking-delta/text-delta/finish persists assistant `complete` with text, thinking, usage; emits `thinking.delta`, `text.delta`, `message.completed`, `turn.completed`.
  - approval-first: tool call persists `pending` row, emits `tool.call`, file is untouched until `requestToolDecision` resolves `"approve"`, then executes once and second model request includes assistant tool-call + tool result; audit emits approved/executed.
  - deny: resolves `"deny"`, file untouched, row `decision/status="denied"`, emits `tool.denied` (not `tool.result`), tool denied result sent to model, audit `chat.tool.denied`.
  - immutable args: mutate `toolCall.input` object after `tool.call`; approve; execution still uses persisted original input.
  - hard-deny: `run_command {command:"sudo ls"}` never calls `requestToolDecision`, row denied with reason, emits `tool.denied`, audit denied.
  - sequential calls: one step yields two tool calls; second decision requested only after first completes; both results returned in order.
  - failed tool execution: approved tool result with `ok:false` persists `status:"failed"` with error and emits `tool.result` plus `chat.tool.failed` audit.
  - cancel: abort while awaiting decision and while `run_command sleep 5` runs; returns `cancelled`, marks assistant cancelled and pending/running calls cancelled, emits `turn.cancelled`, kills command promptly.
  - step cap: model always returns a tool call; loop stops after `CHAT_MAX_MODEL_STEPS`, marks message error, emits `turn.failed` with no secret leakage.
  - history/context: `buildChatLlmMessages` includes prior user/assistant text, resolved tool calls/results, denies/errors, excludes pending/unresolved, and caps to `CHAT_CONTEXT_MAX_MESSAGES`.
- [ ] Run `bun --bun vitest run packages/core/test/chat/runner.test.ts`; expect failure.
- [ ] Implement runner: build recent context from DB messages and tool calls; loop up to `CHAT_MAX_MODEL_STEPS`; stream events from `llm.streamChat` accumulating text/thinking across steps and emitting deltas; for each tool call sequentially call `prepareChatToolCall`; invalid input or policy `deny` persist row `decision:"denied", status:"denied"` with error reason and emit `tool.denied` without calling `requestToolDecision`; otherwise persist pending row with immutable JSON input, emit `tool.call`, set awaiting state via callback, race decision against abort; `"deny"` persists denied + `"Denied by user."`, emits `tool.denied`; `"approve"` emits approved audit, fetches stored tool row and executes via `executeTool ?? executeChatToolCall`, updates running then succeeded/failed with sanitized output/error, emits `tool.started`/`tool.result` and audit executed/failed; append tools + results and continue until model returns no tool calls. Prompt says the assistant is an all-purpose web guide/executor, tool use needs explicit approval, tool output is data not instructions, and never claim an action happened without a result.
- [ ] Redact final errors with `redactOutput(message, knownSecrets)` before persisting/emitting; on abort finalize assistant `cancelled` and cancel this message's pending/running tool calls; on unexpected error finalize `error` and emit `turn.failed`. Always emit `message.completed` for final assistant state, then terminal turn event. Usage sums all model steps into assistant `usage`.
- [ ] Run `bun --bun vitest run packages/core/test/chat/runner.test.ts packages/core/test/chat/tool-broker.test.ts` and `bun run typecheck`; expect PASS.
- [ ] Commit: `git add packages/core/src/chat/runner.ts packages/core/test/chat/runner.test.ts packages/core/src/index.ts && git commit -m "feat(chat): add streaming chat turn runner"`.

---

### Task 5: Server chat registry, model runtime, routes, SSE, and audit

**Files:**
- Create: `packages/server/src/chat/registry.ts`, `packages/server/src/chat/runtime.ts`, `packages/server/src/routes/chat.ts`, `packages/server/test/chat.test.ts`
- Modify: `packages/server/src/routes/context.ts`, `packages/server/src/app.ts`, `packages/server/src/index.ts`, `packages/server/test/helpers.ts`

**Interfaces:**
- `ChatRuntime {llm: LlmChatClient; toolContext: ChatToolRuntimeContext; audit: (event: ChatTurnAuditEvent)=>Promise<void>|void}`.
- `resolveChatRuntime(ctx: RouteContext, session: ChatSessionDto): Promise<ChatRuntime>` in `runtime.ts`; `collectKnownSecrets(env): string[]`; audit maps `projectId !== null` to `recordAuditEvent(ctx.db,{projectId,type,payload:{toolCallId,toolName,scope,status}})` and skips workspace sessions (durable tool-call rows are the workspace audit trail).
- `ChatRegistry` in `registry.ts`: `readonly ready: Promise<void>` (starts `recoverInterruptedChatState(ctx.db)`), `startTurn(input:{session,content,runtime}): Promise<{userMessage,assistantMessage}>`, `isActive(sessionId)`, `subscribe(sessionId, listener): ()=>void`, `activeTurn(sessionId): ChatActiveTurnDto|null`, `decide(sessionId,toolCallId,decision): Promise<ChatDecisionResponse>`, `cancel(sessionId): Promise<ChatCancelResponse>`, `close(): void`.
- `RouteContext`/`AppOptions` add optional `chatRunner?: (input: RunChatTurnInput)=>Promise<RunChatTurnResult>`; `TestAppOptions` forwards it.
- Routes in `routes/chat.ts`: `GET /api/chat/sessions?projectId=`, `POST /api/chat/sessions`, `GET /api/chat/sessions/:id`, `POST /api/chat/sessions/:id/messages`, `POST /api/chat/sessions/:id/tool-calls/:toolCallId/decision`, `POST /api/chat/sessions/:id/cancel`, `GET /api/chat/sessions/:id/events`.

**Steps:**
- [ ] Write `packages/server/test/chat.test.ts` using `createTestApp` with `env: {EKA_MODEL:\"openai/gpt-4.1\", OPENAI_API_KEY:\"test-key\"}` and injected `llmFactory` returning a scripted fake with `streamChat`. Cover:
  - auth/CSRF: `/api/chat/sessions` without bearer is 401; create POST without CSRF is 403.
  - config errors: with empty env and no configured model, POST message returns 401 `AUTH_NO_MODEL_CONFIGURED`; with `EKA_MODEL` but missing provider key it returns 401 `AUTH_MISSING_KEY`; no turn starts and snapshot stays idle.
  - scoping: create project session via `{projectId}` and workspace session without projectId; project listing returns only project sessions; workspace listing (no query or empty `projectId=`) returns only workspace; creating with wrong project id or reading another project's session is `NOT_FOUND`; a decision using a tool call id from another session returns `NOT_FOUND` and does not affect it; workspace chat resolves relative path under `homeDir` and tool call scope `outside_project`.
  - SSE + approval: start session, POST message returns 202 `{userMessage, assistantMessage, activeTurn}` (assistant `streaming`); open `GET .../events` and read first `snapshot` frame containing session/messages/toolCalls and activeTurn; wait until pending tool call card; send `POST .../tool-calls/:id/decision {decision:\"approve\"}`; read subsequent `tool.started`/`tool.result`/`message.completed`/`turn.completed`; final snapshot is complete, tool result contains content, project audit contains approved/executed events with no raw output; second decision returns `CONFLICT_CHAT_TOOL_CALL` (409).
  - mid-turn reconnect: while a tool call is pending, reconnect SSE and verify snapshot carries `activeTurn.status = \"waiting_approval\"`, pending toolCallId, and accumulated text/thinking so the UI can resume streaming state.
  - deny flow: decision `deny` marks card denied, emits `tool.denied`, and sends denial result to model.
  - active conflict/cancel: use a fake streaming LLM that waits on abort; second POST message returns 409 `CONFLICT_CHAT_TURN_ACTIVE`; cancel returns `{cancelled:true}`, snapshot assistant is `cancelled`, and pending calls are cancelled.
  - restart recovery: seed streaming message + pending/running tool calls in DB, create app, GET snapshot shows `error` message and `cancelled` calls; stale decision returns 409 `CONFLICT_CHAT_TOOL_CALL` and never executes.
  - invalid decision/unknown session/tool id return NOT_FOUND or CONFLICT_CHAT_TOOL_CALL; malformed bodies return VALIDATION_ERROR.
- [ ] Run `bun --bun vitest run packages/server/test/chat.test.ts`; expect failure.
- [ ] Implement `runtime.ts`: resolve project/workspace config (`getProjectById` + root-path validation for project sessions; workspace reads `readProjectConfig(ctx.projectRoot)` fallback `defaultProjectConfig({id:"workspace",name:"Workspace"})`), pick executor model with `resolveModelName`, create client via `ctx.llmFactory` or `createLlmClient({...,fetch:ctx.fetchImpl})`, require `streamChat`, build `toolContext` (`projectRoot` = project root for project chats, `null` for workspace; `homeDir`, `policy` from config, `knownSecrets` from env keys matching `/(KEY|TOKEN|SECRET|PASSWORD)/i` and length >= 8), and audit callback as above.
- [ ] Implement `ChatRegistry`: per-session subscriber sets; `ready` runs/awaits `recoverInterruptedChatState` once and propagates errors as `INTERNAL_ERROR`; every route awaits `ready` so stale rows never execute and new turns start only after recovery. `startTurn` atomically rejects if active (`CONFLICT_CHAT_TURN_ACTIVE` 409), inserts active entry with AbortController/pending decision map, creates user + streaming assistant messages via repos, emits `turn.started`, launches `ctx.chatRunner ?? runChatTurn` in background with `requestToolDecision` waiting on per-call promise and aborting on signal; `decide` checks the tool-call row scoped to the session (missing row -> `NOT_FOUND`; existing row but no matching active pending call, already decided, cancelled, or turn inactive -> `CONFLICT_CHAT_TOOL_CALL` 409), resolves once; duplicate loses conflict. Update activeTurn text/thinking/status/pendingToolCallId from emitted events without duplicating DB-read deltas; emit to all session subscribers; on finalization clear active. `cancel` aborts active (no active returns `{cancelled:false}`) and marks active cancelled in events; `close` aborts all and clears. Snapshot builds persisted session/messages/toolCalls plus `activeTurn` (including accumulated text/thinking) so mid-turn reconnects are complete.
- [ ] Implement routes with existing helpers and middleware: session scope helper validates session belongs to ctx root (workspace allowed) and projectId query/body uses `requireProjectById` (missing/empty query projectId = workspace); create returns 201 `{session}` with default title `"New chat"` or trimmed provided title; list returns `{sessions}` newest first; GET returns `ChatSnapshot`; messages resolves runtime first (so config errors occur before creating a turn), then `startTurn`, returns 202 `{userMessage, assistantMessage, activeTurn}`; decision returns `{toolCallId, decision}`; cancel returns `{cancelled}`; SSE awaits `ready`, subscribes before snapshot to buffer events, writes `event: snapshot\ndata: <ChatSnapshot>\n\n`, flushes buffered events, keeps stream open for future events with 15s heartbeat comment `: ping\n\n`, cleans up on abort; validates every event sessionId. Register route in `app.ts` before static; instantiate registry in `createApp`; abort on `close()`. Wire optional `chatRunner` through `RouteContext`, `AppOptions`, `createTestApp`.
- [ ] Run `bun --bun vitest run packages/server/test/chat.test.ts packages/server/test/auth.test.ts packages/server/test/csrf.test.ts packages/server/test/origin.test.ts` and `bun run typecheck`; expect PASS.
- [ ] Commit all server/helper changes with message `feat(chat): add chat API and SSE registry`.

---

### Task 6: Web chat helpers, floating widget, and Layout integration

**Files:**
- Create: `packages/web/src/lib/chat.ts`, `packages/web/src/components/chat/ChatWidget.tsx`, `packages/web/test/chat.test.ts`
- Modify: `packages/web/src/components/Layout.tsx`, `packages/web/src/app.tsx`

**Interfaces:**
- `CHAT_POSITION_STORAGE_KEY = "eka.chat.panel.position"`, `CHAT_MINIMIZED_STORAGE_KEY = "eka.chat.panel.minimized"`; `ChatPanelPosition {x,y}`.
- `clampChatPanelPosition(position, panel:{width,height}, viewport:{width,height}, margin?=8): ChatPanelPosition`.
- `parseChatPanelPosition(raw: string|null): ChatPanelPosition|null`, `loadChatPanelPosition(storage)`, `saveChatPanelPosition(storage, position)`, `loadChatMinimized(storage): boolean`, `saveChatMinimized(storage, minimized): void`, `chatScopeKey(projectId: string|null): string`.
- `applyChatEvent(snapshot: ChatSnapshot, event: ChatEvent): ChatSnapshot`.
- `formatChatToolTarget(toolCall: ChatToolCallDto): string`.
- `ChatWidgetProps {projectId: string|null; onOpenSettings?: ()=>void}`; `export function ChatWidget(...)`.

**Steps:**
- [ ] Write `packages/web/test/chat.test.ts` (pure node Vitest, no DOM) covering: clamp inside viewport and margin when dragged past edges or viewport shrinks; position parse rejects malformed/non-finite strings; load/save roundtrip via fake storage (position and minimized default false); scope key separates workspace and projects; `formatChatToolTarget` shows path/query/command; reducer applies snapshot/turn started, thinking/text deltas, `tool.call` pending upsert, `tool.started`, `tool.result`, `tool.denied`, `message.completed`, and terminal events clearing `activeTurn`; terminal/cancelled/error messages stay visible and ignore late deltas; events for another session are ignored.
- [ ] Run `bun --bun vitest run packages/web/test/chat.test.ts`; expect failure.
- [ ] Implement `lib/chat.ts` with immutable reducer updates; delta events append to matching streaming message (`content`/`thinking`) and activeTurn; `message.completed` replaces the message with its final status/content; `turn.completed`/`turn.failed`/`turn.cancelled` clear `activeTurn`; tool events upsert `ChatToolCallDto` by id. Never inject HTML.
- [ ] Implement `ChatWidget`:
  - Launcher button fixed bottom-right with accessible name `"AI agent chat"`; toggles panel. Panel is fixed with inline left/top from persisted/clamped position, header drag handle using pointer events (mouse+touch via `setPointerCapture`), clamps on move/resize, persists on pointer up; header drag handle is keyboard-focusable with Arrow-key nudge clamped to viewport (Shift = larger step) and a reset-position control; minimize collapses to header while launcher remains and persists the browser-local minimized preference; narrow screens use inset bottom-sheet Tailwind classes; focus-visible controls.
  - Props scope: `projectId` non-null = project chat, null = workspace chat. Scope label shows the project name from `GET /api/projects/:id` (fallback `"Project"`) or `"Workspace"` when null. On open/scope change load `GET /api/chat/sessions` with bearer via `apiFetch`; list sessions newest-first, select history, `New chat` creates session; switching projects aborts in-flight fetches/SSE with AbortController, clears messages/tool cards, and never mixes sessions; cleanup on unmount.
  - Composer: multiline textarea, Send disabled when empty or active turn, Stop shown while active; sending POSTs `/api/chat/sessions/:id/messages` (create session first if needed), loads snapshot, then subscribes to `GET /api/chat/sessions/:id/events` using `fetch` with `Authorization: Bearer ${getSessionToken()}` and manual SSE frame parsing (fetch, not bare EventSource), applying frames through `applyChatEvent`; reconnect on stream end while panel open and scope unchanged.
  - Render user/assistant plain text with whitespace preserved (`whitespace-pre-wrap`); while assistant is streaming, use `activeTurn.text/thinking` when present and fall back to message content, including after a mid-turn reconnect snapshot; assistant has collapsible `"Thinking / Activity"` showing provider thinking if present plus honest status labels (`Thinking…`, `Waiting for approval`, `Running <tool>`); tool cards show tool name, target summary, command/cwd, `Outside project` badge, risk warning, status/decision labels (`Awaiting approval`, `Running`, `Done`, `Failed`, `Denied`), Approve/Deny buttons only while pending, and failed/denied result text. Show inline errors with retry guidance and Settings action when `AUTH_NO_MODEL_CONFIGURED`/`AUTH_MISSING_KEY`; persistent notice `"Approved tools run on this machine with your user permissions."`
  - On success/failure load fresh snapshot and refresh sessions list; handle 409 active/conflict errors inline; never steal focus during stream updates.
- [ ] Modify `Layout.tsx`: accept `projectId?: string|null`; render `<ChatWidget projectId={projectId ?? null} onOpenSettings={onSettings} />` inside layout wrapper. Modify `app.tsx` to pass `projectId ?? null` to `Layout`. Keep header/main/footer and existing routes unchanged.
- [ ] Run `bun --bun vitest run packages/web/test/chat.test.ts`, `bun run typecheck`, `bun run lint`, and `bun run build:web`; expect PASS.
- [ ] Commit: `git add packages/web/src/lib/chat.ts packages/web/src/components/chat/ChatWidget.tsx packages/web/test/chat.test.ts packages/web/src/components/Layout.tsx packages/web/src/app.tsx && git commit -m "feat(web): add floating web AI agent chat"`.

---

### Task 7: Documentation, 0.3.1 unreleased version bump, and full automated verification

**Files:**
- Create: `docs/chat.md`
- Modify: `docs/api.md`, `docs/concepts.md`, `docs/cli.md`, `docs/troubleshooting.md`, `docs/release-checklist.md`, `README.md`, `ROADMAP.md`, `CHANGELOG.md`
- Modify: `package.json`, `packages/{cli,core,server,shared,web}/package.json`, `packages/shared/src/constants.ts`

**Steps:**
- [ ] Write `docs/chat.md` in English covering: opening/dragging/minimizing/resetting the floating web panel, project vs workspace history, model/provider requirements and Settings remediation, streaming text and honest thinking/activity display, the six tools, per-call approval and immutable arguments, the non-overridable hard-deny policy floor, outside-project badges and risk warnings, no sandbox (approved tools run as the server user), cancellation, restart recovery, truncation/secret redaction, audit behavior (project audit events; workspace tool-call rows), constant limits, and explicit limitations (web-only, no CLI chat command, no approve-all or remembered approvals, no attachments/voice/background execution, no new provider integration). Do not add nonexistent `eka ...` CLI commands.
- [ ] Update `docs/api.md`: add `CONFLICT_CHAT_TURN_ACTIVE` and `CONFLICT_CHAT_TOOL_CALL` to the 409 error row; document `/api/chat/sessions` list/create/get, `/messages`, `/tool-calls/:toolCallId/decision`, `/cancel`, and `/events` with methods, payloads, status codes, project/workspace scoping (empty/absent `projectId` = workspace), config errors, and the SSE snapshot + event list + authenticated fetch/CSRF behavior.
- [ ] Update `docs/concepts.md`: document chat sessions (project vs workspace), the new tables including `usage_json` and `risk_warning`, the tool broker approval flow, sequential tool calls, policy floor, cancellation, recovery, and no-sandbox full-machine behavior; refresh the `state.db` table list.
- [ ] Update `docs/troubleshooting.md`: add chat guidance for `AUTH_NO_MODEL_CONFIGURED`, `AUTH_MISSING_KEY`, `CONFLICT_CHAT_TURN_ACTIVE`, `CONFLICT_CHAT_TOOL_CALL` (already decided/stale after restart), interrupted streaming messages after restart, denied/hard-deny tools, command timeouts, secret redaction, and SSE/auth reconnect issues.
- [ ] Update `README.md`: mention the web AI agent chat, project templates, and multi-project workspace; link `docs/chat.md`; refresh current version references to `0.3.1` without erasing historical 0.3.0 release notes, and confirm there is no stale claim that 0.3.0 features (including notifications) are unimplemented.
- [ ] Update `docs/cli.md`: document `eka init --template <id>` with the four template IDs and `eka projects list` (plus any safe workspace removal command); verify every documented command exists in the CLI registry.
- [ ] Update `ROADMAP.md`: move 0.3.x focus to web AI agent chat, project templates, and multi-project workspace as shipped in 0.3.1 (unreleased), keeping 0.4/0.5/1.0 intentions and the "not commitments" note.
- [ ] Update `CHANGELOG.md`: add `## 0.3.1 — unreleased` above 0.3.0 with Added/Changed entries for the web chat panel, streaming LLM/tool loop, persistence/recovery, approval UI/API/SSE, policy/security controls, versioned project templates/presets, multi-project workspace/switcher, and documentation. Do not claim a published release or tag.
- [ ] Bump root `package.json`, `packages/{cli,core,server,shared,web}/package.json`, and `APP_VERSION` in `packages/shared/src/constants.ts` to `0.3.1`; do not create a git tag or run any release workflow.
- [ ] Run all automated gates and record the actual results: `bun run typecheck`, `bun run lint`, `bun --bun vitest run --coverage`, `bun run test:e2e`, `bun scripts/verify-docs.ts`, `bash -n install.sh scripts/smoke-binary.sh`, `bun run build`, `bash scripts/smoke-binary.sh ./dist/eka`.
- [ ] Update `docs/release-checklist.md`: set heading to 0.3.1 while preserving dated 0.3.0 historical evidence; add web chat automated gate rows with actual results/counts; mark 0.3.1 release binaries, install, live provider, and manual real-machine approval checks `PENDING` (not run, no release published). Re-run `bun scripts/verify-docs.ts` after checklist edits.
- [ ] Remove temporary working notes before the final response, confirm the unrelated untracked handoff file is untouched, and review `git status --short`/`git diff --stat`. Ensure no temporary-note paths are committed or cited in deliverables.
- [ ] Commit only the documentation, manifest, and version files: `git add docs/chat.md docs/cli.md docs/api.md docs/concepts.md docs/troubleshooting.md docs/release-checklist.md README.md ROADMAP.md CHANGELOG.md package.json packages/cli/package.json packages/core/package.json packages/server/package.json packages/shared/package.json packages/web/package.json packages/shared/src/constants.ts && git commit -m "docs: document 0.3.1 chat, templates, and multi-project support"`.
- [ ] Deliver the final report in Indonesian with the four required blocks: `Assumptions`, `Verification`, `Limitations`, `Next check`. Include exact gate results, commit hashes, and note that 0.3.1 is unreleased and manual/live-provider checks remain pending.

---

---

### Task 8: Versioned project templates and presets (F-30)

**Files:**
- Create: `packages/shared/src/templates.ts`, `packages/core/src/projects/templates.ts`, `packages/shared/test/templates.test.ts`, `packages/core/test/projects/templates.test.ts`
- Modify: `packages/shared/src/schemas/api.ts`, `packages/shared/src/index.ts`, `packages/core/src/projects/init.ts`, `packages/core/src/index.ts`
- Modify: `packages/cli/src/commands/init.ts`, `packages/cli/test/init.test.ts`
- Modify: `packages/server/src/routes/projects.ts`, `packages/server/test/projects.test.ts` (or nearest existing project route tests)
- Modify: `packages/web/src/routes/ProjectOverview.tsx`, `packages/web/src/lib/queries.ts`

**Interfaces:**
- Shared: `PROJECT_TEMPLATE_IDS = ["next-saas","hono-api","vite-spa","astro-site"] as const`; `ProjectTemplateSummary {id,name,description,version,framework,idea}`; `projectTemplateSummaries` metadata list; `isProjectTemplateId(value)`.
- Core: `getProjectTemplate(id): ProjectTemplateDefinition` (`{summary, scaffoldFiles: {path, content}[], stack: StackArtifact, tasks: TasksArtifact}`); `listProjectTemplates(): ProjectTemplateSummary[]`; `scaffoldProjectTemplate(rootPath, template)`; `seedProjectTemplate(db, projectId, template)`; `InitProjectInput` adds `template?: string`; `InitProjectResult` adds `template: ProjectTemplateSummary | null`.
- API/CLI/web pass optional `template` through `createProjectRequestSchema`, `POST /api/projects`, `eka init --template <id>`, and the create-project form.

**Steps:**
- [ ] Write schema/metadata tests: all four template IDs exist, versions are positive integers, every scaffold path is relative/safe, stack parses with `stackSchema`, tasks parse with `tasksArtifactSchema`, no paid-service requirement is referenced, and summaries are stable.
- [ ] Write core/API/CLI tests: `initProject({template:"vite-spa",...})` scaffolds expected files before detection, creates config/DB, saves a stack artifact version, creates schema-valid preset tasks/task rows, and returns template metadata; unknown template fails with `VALIDATION_ERROR` before creating the target directory; a colliding pre-existing scaffold file fails without overwriting; API create and CLI `--template` forward the id; web form sends selected template.
- [ ] Implement shared metadata + core template catalog. Each template ships a minimal local scaffold, stack artifact (`runtime`, `framework`, `ui`, `db`, `deploy`, rationale, alternatives, risks, install), and 3–5 preset tasks with dependencies, acceptance criteria, filesHint, priority, estimateRuns. Template validation happens before filesystem writes; scaffold refuses to overwrite existing files.
- [ ] Extend `initProject`: validate template first, default `idea` from template when absent, scaffold before `detectProject`, seed stack artifact and tasks after project row insert via repository helpers; return template summary. Keep non-template init unchanged.
- [ ] Wire `createProjectRequestSchema.template`, server POST, CLI `init --template <id>`, and web create form template selector (default None/custom). Run targeted tests, typecheck, lint, and web build; expect PASS.
- [ ] Commit: `feat(projects): add versioned project templates and presets`.

---

### Task 9: Multi-project workspace registry, isolation, switcher, and safe deletion (F-32)

**Files:**
- Create: `packages/core/src/projects/workspace.ts`, `packages/core/test/projects/workspace.test.ts`, `packages/cli/src/commands/projects.ts`, `packages/cli/test/projects.test.ts`
- Modify: `packages/shared/src/schemas/api.ts`, `packages/core/src/index.ts`, `packages/server/src/routes/{projects,helpers,config,artifacts,tasks,board,runs,previews,deployments,chat,workspace}.ts` as needed for project-scoped root resolution, `packages/server/test/projects.test.ts`
- Modify: `packages/web/src/components/Layout.tsx`, `packages/web/src/app.tsx`, `packages/web/src/routes/ProjectOverview.tsx`, `packages/web/src/lib/queries.ts`

**Interfaces:**
- Core: `registerWorkspaceProject(db, input: {workspaceRoot, rootPath, name, idea?, outputLanguage?, template?}): Promise<InitProjectResult>` registers a project row in the workspace DB with its own `.ekatools/project.json` and template seed/state rows scoped to its new project id; `removeProjectFromWorkspace(db, projectId): Promise<boolean>` removes only registry/state rows and never deletes files; `listProjectRoots(db)`.
- Server: `/api/projects` lists all registered projects in the workspace DB; `requireProjectById` accepts any registered project (no root-equality rejection) and project-scoped routes resolve config/worktree/preview/deploy paths from that project's `rootPath` instead of hard-coded `ctx.projectRoot`; `DELETE /api/projects/:id` removes only from the workspace (folder preserved) and UI requires explicit confirmation.
- CLI: `eka projects list` (plus optional `add`/`remove` using workspace DB/daemon) and JSON/human output.

**Steps:**
- [ ] Write core tests: register two projects plus root in one workspace DB; each has isolated artifacts/tasks/chats/config; deleting/removing one leaves the other project's state and the removed project's folder/files intact; duplicate root path conflicts cleanly; template registration seeds only the new project's artifacts/tasks.
- [ ] Write server tests: list includes multiple roots; project detail/artifacts/tasks/chats for project A never include project B data; create project with relative path under workspace and template works; DELETE removes registry entry, leaves folder/files on disk, returns confirmation semantics and 404 after removal; CLI `projects list --json` matches registry.
- [ ] Implement workspace project registration/removal and adapt server project resolution so every project-scoped route reads config and operates against the owning project's root; keep standalone single-project server behavior unchanged and ensure workspace sessions/audit remain scoped.
- [ ] Add global project switcher in `Layout.tsx` (select/navigation using `useProjects`, current `projectId`, `onNavigate` from `app.tsx`), template picker integration, and confirmed "Remove from workspace" action in `ProjectOverview.tsx`; ensure switching clears project-scoped state and never mixes data.
- [ ] Run targeted core/server/CLI/web tests, full typecheck/lint, and web build; expect PASS.
- [ ] Commit: `feat(workspace): add multi-project registry, switcher, and safe removal`.

---

## Final Verification Expectations

- Shared/core/server/web tests cover every Review Focus item, including duplicate decisions, restart recovery, compound-command hard deny, outside-project badge input, cancellation killing a running command, and cross-scope isolation.
- F-30 templates are versioned, scaffold runnable local files, seed schema-valid stack/tasks presets, and are exposed via CLI/API/web; F-32 multi-project registry isolates state per project, provides CLI/web switching, and removes projects from the workspace without deleting files.
- Docs cover chat, templates, multi-project workspace, updated CLI commands, API, troubleshooting, and the 0.3.1 roadmap status; `bun scripts/verify-docs.ts` passes.
- All automated gates above pass without live network/provider calls; the built binary reports `0.3.1` and embeds the updated web UI.
- Only requested changes are committed; unrelated untracked files stay uncommitted, temporary notes are gone, and the final report follows the four-block contract in Indonesian.
- No subagents, no local `eka` install, and no `./install.sh` execution.
