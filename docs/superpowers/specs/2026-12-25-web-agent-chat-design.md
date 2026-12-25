# Web AI agent chat and 0.3.1 roadmap design (0.3.1)

Status: approved; implementation in progress.

## Intent

Give ekatools web users an always-available AI helper that can explain the app,
think through problems, inspect the machine, and perform actions on the user's
behalf. The chat lives in a floating box that can be dragged anywhere in the
web studio, and it can execute tools on the user's system only with explicit
approval for every action.

This is the "all-role" assistant: guide, pair programmer, operator, and
executor. It is not tied to a task worktree, a run, or an external CLI adapter.

## Goals

- A floating chat launcher and panel on every web studio page, draggable by
  its header, constrained to the viewport, minimizable, and remembered across
  reloads.
- Real streaming chat: assistant text streams into the panel, and a visible
  thinking/activity area shows provider reasoning when available plus the
  current step (thinking, waiting for approval, running a tool).
- Full machine access for the chat agent, including paths and commands outside
  the active project, with an explicit Approve/Deny decision required for every
  tool call before it executes.
- A shared tool broker that reuses the existing policy and low-level file and
  command primitives without changing the task/run agent's worktree isolation.
- Server-side conversation history per active project (and a workspace-level
  history when no project is open), with live streaming over the existing
  authenticated web/API channel.
- Safe defaults: no silent execution, no approval bypass, no secret leakage in
  streams or audit events, no HTML injection from model output.
- Automated tests for the chat loop, tool approvals, policy blocks, streaming
  events, API/CSRF behavior, persistence, and web panel state helpers.

## Non-goals

- No CLI/TUI chat command and no chat in external terminal agents.
- No autonomous background loops: the chat only acts during an active user
  conversation turn.
- No "approve all" or remembered tool approval in this release. Every tool
  call is approved once.
- No new model/provider integrations; chat uses the configured ekatools
  providers and models.
- No multi-user collaboration, remote access, voice, image input, or file
  attachments.
- No replacement for the task board, run loop, or preview/deploy workflows.

## Anti-goals

The feature fails if any of these is true:

- A tool can execute before the user approves that exact call.
- Approving one call unlocks different arguments, a different path, or a
  different command later.
- A hard-denied or catastrophically destructive command runs because the user
  clicked Approve.
- Existing task agent tools gain unconfined access to the machine.
- Chat history appears under the wrong project or leaks across projects.
- Model output is rendered as raw HTML or tool output exposes credentials.
- An unbounded model/tool loop can run forever or execute without a stop/cancel
  path.

## Constraints

- Web-only UI in `packages/web`; core domain in `packages/core`; HTTP/SSE
  routes in `packages/server`; shared schemas/DTOs in `packages/shared`.
- Existing loopback-only auth, bearer token, CSRF, and origin checks apply to
  every chat API request.
- Existing task agent (`runAgentLoop`, worktree tools) stays worktree-scoped;
  no regression there.
- Existing project safety policy and command deny rules are reused as a floor;
  chat adds an unconditional per-action approval gate.
- Model streaming and tool calling must use the installed Vercel AI SDK
  provider stack. Exact SDK streaming/tool API details must be checked with
  Context7 against the installed `ai` version before coding.
- No new runtime dependency is expected; keep the web panel in the existing
  React/CSS system.
- Tests must not call real LLM providers, GitHub, or the network; inject fake
  streaming clients and tool executors.
- Code, docs, UI copy, comments, and commits remain in English.

## Approaches considered

1. **Extend the existing task/run agent loop.** Add a chat mode to
   `runAgentLoop` and expose its events in a floating panel.
   - Reuses the loop quickly, but that loop is built around tasks, worktrees,
     run commits, and a JSON tool-call protocol. Adding full machine access
     would undermine worktree isolation, and its event/persistence model is
     shaped around runs rather than conversations.
   - Rejected.

2. **Dedicated chat domain with a shared tool broker (chosen).** Add
   chat-specific persistence, turn orchestration, streaming events, and routes,
   with a broker that reuses policy and low-level file/command primitives.
   - Keeps the task agent untouched and isolates approval/session/streaming
     concerns. Gives clean per-call approval and a purpose-built web panel.
   - Chosen.

3. **Wrap external CLI adapters (Claude/OpenCode/etc.) as the chat backend.**
   Proxy prompts and events through an installed CLI.
   - Provider-dependent behavior, weak structured approval/thinking events,
     and no reliable way to pause every tool call for confirmation.
   - Rejected.

## Decisions

### Domain model and persistence

Add a new SQLite migration and three tables:

- `chat_sessions`: `id`, nullable `project_id` (null = workspace-level chat),
  `title`, `created_at`, `updated_at`. Sessions are listed newest-first and are
  scoped to the active project id or to null.
- `chat_messages`: `id`, `session_id`, `role` (`user` or `assistant`),
  `content`, nullable `thinking`, `status` (`complete`, `streaming`, `error`,
  `cancelled`), `created_at`, `updated_at`. User messages are stored before the
  turn starts; assistant messages are created with status `streaming` and
  finalized on completion.
- `chat_tool_calls`: `id`, `session_id`, `message_id`, `tool_name`,
  `input_json`, `scope` (`inside_project` or `outside_project`), `decision`
  (`pending`, `approved`, `denied`), `status` (`pending`, `approved`,
  `running`, `succeeded`, `failed`, `denied`, `cancelled`), nullable
  `result_text`, nullable `error_text`, `created_at`, `decided_at`,
  `finished_at`.

An active turn also lives in an in-memory registry (stream buffer, queued tool
calls, abort controller, SSE subscribers). Completed text/thinking and tool
results are persisted. If the server restarts, `streaming` messages become
`error` (interrupted) and pending/running tool calls become `cancelled`; stale
pending approvals are never executed after restart.

Conversation context sent to the model includes prior chat messages and
resolved tool calls/results (approved, denied, failed), capped to a recent
window. The exact context window size and output truncation limits are small
implementation constants, not user settings.

### Chat turn loop, thinking, and streaming

- Add a streaming chat client contract in core alongside the existing
  `generateText` client. The existing non-streaming model client stays intact
  for task planning/execution.
- Chat streams text deltas, optional provider reasoning deltas, tool calls,
  usage, and finish/error events. The model is called with native tool
  definitions and the chat conversation; the server loops through model steps
  and tool results until the assistant produces a final response.
- Use the active project's executor model with the existing auto-selection
  fallback. Workspace-level chats use the same configured provider/model
  resolution available to the server.
- The "thinking" UI shows model-exposed reasoning deltas when the provider
  returns them. When a provider exposes none, it shows an honest activity
  timeline (thinking, waiting for approval, running a tool) instead of
  fabricating hidden chain-of-thought. Thinking is collapsible and stored in
  the assistant message when present.
- Process tool calls sequentially even if a model response contains several:
  queue them in order, require a decision for the current call, execute or
  record denial, then continue with the remaining calls and send all results
  back to the model.
- One active turn per session. Starting another while one is active returns a
  conflict. Cancelling a turn aborts the model stream, kills any running
  command process, marks pending tool calls cancelled, and leaves a visible
  cancelled message/state.
- Cap each turn with a maximum number of model/tool steps and per-call command
  timeout; record usage on the assistant message. Limits are constants chosen
  by the implementation and covered by tests.

### Tool broker and approvals

The chat broker exposes a small, explicit tool set:

- `read_file` — path, optional offset/limit.
- `list_dir` — path.
- `search_files` — path, query, optional glob.
- `write_file` — path, content.
- `edit_file` — path, old text, new text, optional replace-all.
- `run_command` — command, optional cwd, optional timeout within a hard cap.

Paths support `~` expansion and absolute paths. File tools resolve relative
paths against the active project root for project chats, or the user's home
directory for workspace-level chats. Commands default cwd to the same root and
run with the server user's OS permissions. There is no sandbox.

Every tool call, including reads, is persisted as `pending` and surfaced to
the panel with an approval card before execution:

- The card shows the tool name, exact resolved path(s) or command, cwd, a
  `Outside project` warning badge when the target is outside the active
  project root, and a short argument summary.
- Approve runs exactly the stored input once. Deny records the denial and
  sends it back to the model as the tool result. Decisions apply only to that
  tool call and cannot be batched or reused.
- The model cannot edit a pending call's arguments. Pending calls are
  immutable; a changed request is a new tool call requiring a new approval.
- Cancelling a turn or shutting down the server cancels pending calls.
- Tool output is truncated to a safe limit and passed through the existing
  secret-redaction helpers before streaming, persisting, or auditing.

The broker reuses existing policy evaluation and low-level file/command
helpers. Existing worktree tools wrap those helpers with worktree containment;
the chat broker wraps them with full-machine resolution and mandatory
confirmation. Low-level extraction must keep agent tool tests unchanged.

### Policy and security

- Existing hard-deny command rules remain a floor and cannot be overridden by
  approval. A denied tool call is recorded as denied/blocked and never
  executed. Existing high-risk confirmation patterns add a risk warning to the
  approval card.
- Policy `allow` rules do not bypass chat confirmation; chat always asks once
  per call.
- Commands run as the ekatools server user with no sandbox. The panel shows a
  persistent notice that approved actions run on this machine with the user's
  permissions, and docs state the same.
- `run_command` uses the existing command runner behavior: shell execution,
  abort support, process termination on cancel/timeout, bounded output, and
  redaction. Secret values are never returned by provider/config tools or
  echoed into audit events.
- Chat API routes live under the existing server middleware stack. Mutations
  require the existing CSRF header; all routes require the bearer session.
- Model text and thinking render as plain text (preserving whitespace), never
  raw HTML. No `dangerouslySetInnerHTML` for chat content.
- Audit events record chat tool decisions and executions (for example
  `chat.tool.approved`, `chat.tool.denied`, `chat.tool.executed`,
  `chat.tool.failed`) with tool name, scope, and status, without dumping raw
  command output or secrets.

### Server API and streaming events

Add `/api/chat` routes in the server, backed by core chat services and an
injectable turn/tool runner for tests:

- `GET /api/chat/sessions?projectId=<id>` — list sessions for that project, or
  workspace sessions when `projectId` is omitted/empty.
- `POST /api/chat/sessions` — create a session (`{projectId?, title?}`),
  returning `{session}`.
- `GET /api/chat/sessions/:id` — snapshot with session, messages, tool calls,
  and current active-turn status.
- `POST /api/chat/sessions/:id/messages` — `{content}`; stores the user
  message, starts a turn, returns the created message and turn info. Conflict
  when a turn is already active.
- `POST /api/chat/sessions/:id/tool-calls/:toolCallId/decision` —
  `{decision: "approve" | "deny"}`; only valid for the pending call. Conflict
  otherwise.
- `POST /api/chat/sessions/:id/cancel` — cancel the active turn.
- `GET /api/chat/sessions/:id/events` — authenticated streaming stream using
  the same fetch/SSE transport pattern as existing run events (not a bare
  unauthenticated `EventSource`). On connect it sends a snapshot, then events:
  `turn.started`, `thinking.delta`, `text.delta`, `tool.call`,
  `tool.started`, `tool.result`, `tool.denied`, `message.completed`,
  `turn.completed`, `turn.failed`, `turn.cancelled`.

Session details, project ownership, and tool-call ownership are validated on
every request. Unknown session/tool calls return `NOT_FOUND`; invalid state
transitions return conflict errors with explicit HTTP statuses. Error responses
follow the existing `EkaError` pattern and never include secrets.

### Web floating panel

Mount a global chat component from `Layout.tsx`; pass the active project id
from `App.tsx` (null on overview/settings-without-project routes).

- **Launcher:** floating button anchored bottom-right, accessible name
  "AI agent chat", toggles the panel. Visible on every page.
- **Panel:** fixed-position floating box with a header drag handle. Pointer
  drag works with mouse and touch, clamps the panel inside the viewport, and
  persists position in `localStorage`. A minimize control collapses it; the
  launcher remains. On narrow screens, clamp to an inset bottom sheet so it
  stays usable. Position/minimized preferences are browser-local only;
  conversations are server-side.
- **Header:** scope label (project name or "Workspace"), drag handle, New chat
  action, minimize/close control. The active project/workspace switches the
  loaded session list; conversations never mix scopes.
- **Conversation view:** latest session first; a history selector lists recent
  sessions for the current scope. Messages show user/assistant text. Each
  assistant message has a collapsible Thinking/Activity area and inline tool
  cards. Tool cards show Awaiting approval, Running, Done, Failed, or Denied
  states with target path/command; pending cards contain Approve and Deny
  buttons. Streaming text updates live over the authenticated event stream.
- **Composer:** multiline text input with Send and a Stop button while a turn
  is active. Send is disabled during an active turn or while input is empty.
  Errors show inline with retry guidance; failed tool output stays visible in
  the card.
- **Accessibility/safety:** keyboard operability for launcher, drag handle
  alternatives, buttons, and composer; focus remains visible; streaming text
  updates do not steal focus; the panel shows a short notice that approved
  actions run on this machine with user permissions. Plain-text rendering only.
- **Client state:** pure helpers for drag clamping, panel position persistence,
  and session/turn event reduction, tested without a browser where possible.

### Compatibility and failure handling

- Existing task, run, preview, deploy, and CLI flows are unchanged.
- Chat without a configured provider/model shows a clear configuration error
  and links to Settings; it does not crash the panel.
- Provider stream failures, aborted turns, tool failures, and command timeouts
  produce visible error states and audit entries where relevant; the panel
  stays usable for a new turn.
- Project deletion/orphaned sessions must not crash session listing; sessions
  remain scoped by the stored project id and workspace sessions stay separate.

## Testing and verification

- **Shared:** schema tests for chat session/message/tool-call/event DTOs and
  request validation.
- **Core:** SQLite migration/repository tests; streaming loop tests with fake
  LLM stream events; multi-step tool call loop; mandatory approval (no tool
  execution before approve); deny flows back to model; immutable pending call
  arguments; policy hard-deny cannot be approved; sequential queued calls;
  cancellation aborts stream and kills a running command; outside-project
  paths are flagged and still require approval; secret redaction and output
  truncation; context reconstruction across turns; restart interruption marks
  stale turns/calls safely.
- **Server:** route auth/CSRF/origin tests; session scoping by project/workspace;
  message send and conflict while active; tool decision only for pending call;
  cancel; SSE snapshot and event ordering; audit events; injected fake
  runner/LLM (no network).
- **Web:** pure helper tests for drag clamping, position persistence, and
  event/session state reduction; component coverage where the existing web
  test harness supports it, including approval card actions and disabled
  composer. No new test framework.
- **Regression/gates:** existing full typecheck, lint, Vitest coverage, e2e,
  docs verification, build, and binary smoke gates remain green.

## Roadmap 0.3.1 extras (F-30 and F-32)

In addition to web agent chat, version 0.3.1 ships the remaining 0.3.x roadmap
items:

- **F-30 Project templates and presets:** four versioned built-in templates
  (`next-saas`, `hono-api`, `vite-spa`, `astro-site`) provide scaffold files,
  a seed stack artifact, and schema-valid preset tasks. Templates work locally
  with no paid service and are available through `eka init --template <id>`,
  `POST /api/projects`, and the web create form.
- **F-32 Multi-project workspace:** a workspace registry tracks multiple
  project roots with isolated project state and a web project switcher plus
  `eka projects list`. Removing a project from the workspace removes registry
  state only and requires confirmation; project folders are never deleted
  without explicit confirmation. Project-scoped server routes resolve project
  roots from the owning project and never leak state across projects.

## Docs, version, and release

- Add documentation for chat, templates/presets, and multi-project workspace
  covering the floating panel, full-machine permission model, per-action
  approvals, provider/model requirements, template usage, project switching,
  safe removal, and limitations; update `README.md`, `ROADMAP.md`,
  `docs/api.md`, `docs/concepts.md`, `docs/cli.md`, `docs/troubleshooting.md`,
  `docs/release-checklist.md`, and `CHANGELOG.md`.
- Planned release version: `0.3.1`; bump manifests/constants only when
  releasing. CLI additions are `eka init --template` and `eka projects list`.
- Docs verify script must pass; no stale claim that notifications, templates,
  multi-project support, or other shipped features are unimplemented.

## Implementation surface

Expected modules (names may follow local conventions during the plan):

- `packages/shared`: chat DTOs/schemas/events and exports.
- `packages/core`: DB migration, chat repository/service, tool broker/policy
  integration, streaming LLM chat contract and provider implementation, exports.
- `packages/server`: chat routes, active-turn registry/SSE handling, dependency
  injection seams, app route registration.
- `packages/web`: global floating chat component mounted from `Layout.tsx`,
  API/stream client helpers, drag/position/state pure helpers, styles.
- Tests alongside each package; docs listed above.

What remains for the builder after approval: confirm the exact installed AI SDK
streaming/tool API via Context7, choose schema/migration names consistent with
existing conventions, finalize error-code constants and truncation/timeout
constants, and produce the implementation plan with `writing-plans`.
