# API reference

The local studio exposes an HTTP API on `http://127.0.0.1:4321` (loopback only; the server refuses to bind anything else). It is the same API the web UI and the CLI use.

## Conventions

- Base URL: `http://127.0.0.1:<port>/api`
- Content type: `application/json; charset=utf-8`
- Timestamps are ISO 8601 UTC
- Unknown request fields are rejected (strict schemas)
- Every response carries an `X-Request-Id` header; error bodies include it

## Authentication

All `/api/*` paths except `GET /api/health` require a session token:

```text
Authorization: Bearer <session-token>
```

The token is a 32-byte random hex value generated at server start, written to `.ekatools/.env.local` as `EKA_SESSION_TOKEN`, and printed in the URL by `eka open`. The CLI picks it up automatically; for scripted use set `EKA_DAEMON_URL` and `EKA_SESSION_TOKEN` (optionally `EKA_DAEMON_CSRF` and `EKA_DAEMON_PORT`).

Mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`) additionally require a CSRF token:

- Header `X-EKA-CSRF` whose value matches the `eka_csrf` cookie set on the first GET response.

The web UI handles this automatically. For scripts, send the cookie and header with the same value.

## Error envelope

Every error is a single JSON shape:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Task T-99 not found",
    "remediation": "List tasks with `eka task list` and use an existing task id.",
    "requestId": "req_abc123"
  }
}
```

`code` and `message` are always present; `details` and `remediation` are optional.

### Error codes

| HTTP | Codes | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Invalid input (Zod issue list in `details.issues`) |
| 401 | `AUTH_MISSING_TOKEN`, `AUTH_INVALID_TOKEN`, `AUTH_MISSING_KEY`, `AUTH_NO_MODEL_CONFIGURED` | Missing or bad session token; missing provider key |
| 403 | `AUTH_CSRF_INVALID`, `EXTERNAL_ORIGIN`, `POLICY_DENIED` | Bad CSRF token; non-loopback origin; policy denial |
| 404 | `NOT_FOUND` | Unknown resource |
| 409 | `CONFLICT_ALREADY_EXISTS`, `CONFLICT_TASK_RUNNING`, `CONFLICT_APPROVAL_CONFLICT`, `CONFLICT_WORKTREE_DIRTY`, `CONFLICT_TASK_NOT_REVIEWABLE`, `CONFLICT_CHAT_TURN_ACTIVE`, `CONFLICT_CHAT_TOOL_CALL`, `CONFIRMATION_REQUIRED` | State conflict |
| 422 | `POLICY_SECRET_DETECTED`, `AGENT_FAILED`, `LLM_REQUEST_FAILED`, `PLAN_PROMPT_INVALID`, `SANDBOX_UNAVAILABLE` | Semantically valid but not executable; sandbox Docker/image unavailable |
| 429 | `BUDGET_EXCEEDED`, `RATE_LIMITED` | Limit hit |
| 500 | `INTERNAL_ERROR` | Bug; includes `requestId` |
| 502 | `SANDBOX_FAILED` | Unexpected Docker sandbox execution failure |

Deploy-specific codes map to their own statuses: `DEPLOY_NOT_FOUND` 404; `DEPLOY_ALREADY_RUNNING`, `DEPLOY_CANCELLED`, `DEPLOY_INVALID_STATE` 409; `DEPLOY_TOKEN_MISSING`, `DEPLOY_TOKEN_INVALID`, `DEPLOY_CLI_MISSING`, `DEPLOY_MISSING_ENV`, `DEPLOY_BUILD_FAILED`, `DEPLOY_ROLLBACK_CONFIG_MISSING`, `DEPLOY_ROLLBACK_UNSUPPORTED` 422; `DEPLOY_UPLOAD_FAILED`, `DEPLOY_ROLLBACK_FAILED` 502; `DEPLOY_TIMEOUT` 504.

Pull request codes also use their own statuses: `PR_WORKTREE_DIRTY` 409; `PR_BRANCH_MISSING`, `PR_BASE_INVALID`, `PR_NO_COMMITS`, `PR_REMOTE_NOT_FOUND`, `PR_REMOTE_INVALID`, `PR_GH_MISSING`, `PR_AUTH_REQUIRED` 422; `PR_PUSH_FAILED`, `PR_CREATE_FAILED` 502. Pull request creation also returns `CONFLICT_TASK_RUNNING` or `CONFLICT_TASK_NOT_REVIEWABLE` 409 for invalid task states and `CONFIRMATION_REQUIRED` 409 when `confirm: true` is missing.

Unknown routes return 404 with the same envelope.

## Endpoints

### Health

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness, version, schema version (no auth) |

Response: `{status, name, version, schemaVersion}`.

### Projects

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects` | List active projects; `?archived=true` lists archived projects |
| POST | `/api/projects` | Create/register a project (`{name, path?, idea?, outputLanguage?, template?}`) |
| GET | `/api/projects/:id` | Project detail with config |
| PATCH | `/api/projects/:id` | Update name, base branch, output language, model |
| DELETE | `/api/projects/:id` | Remove the project from the registry (`204`); files on disk are kept |
| POST | `/api/projects/:id/archive` | Hide a project from the active list while keeping files and data (`{project}`) |
| POST | `/api/projects/:id/restore` | Restore an archived project to the active list (`{project}`) |
| POST | `/api/projects/:id/backup` | Create a local `tar.gz` backup (`201 {backup}`) |
| GET | `/api/backups?projectId=` | List local backups, optionally filtered by project id |
| POST | `/api/backups/:id/restore` | Restore a local backup into the original or a new/empty workspace folder (`{targetPath?}` → `201 {project, targetPath}`) |

`POST /api/projects` returns `201` with `{project, detection, config}` (and `template` metadata when a template id is supplied). `path` is resolved relative to the workspace root. Optional `template` is one of `next-saas`, `hono-api`, `vite-spa`, `astro-site`, `fullstack-vite-hono`, `fullstack-next-sqlite`, or `bun-cli`; validation happens before any filesystem writes. `DELETE /api/projects/:id` removes the project from the workspace registry only; project files and local state remain on disk. Backups live under `<workspace>/.ekatools/backups/` and exclude `.git`, `node_modules`, `dist`, `.env.local`, worktrees, previews, backups, and export output. Restore rejects unsafe archive entries, non-empty targets, and registered project ids.

### Planning

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/projects/:id/plan` | Generate PRD, stack, and tasks (`{model?, regenerate?, idea?}`) |

### Artifacts

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:id/artifacts` | List artifacts |
| GET | `/api/artifacts/:id` | Artifact with current content and versions |
| GET | `/api/artifacts/:id/versions/:version` | A specific version (`{meta, content}`) |
| PUT | `/api/artifacts/:id` | Save a user edit as a new version (`{content}`) |
| POST | `/api/artifacts/:id/regenerate` | Regenerate with options (`{model?}`) |

### Tasks

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:id/tasks` | List tasks |
| POST | `/api/projects/:id/tasks` | Create a task (title, description, requirementIds, acceptance, dependsOn, filesHint, priority, estimateRuns) |
| PATCH | `/api/tasks/:id` | Edit task fields (validates the graph when deps change) |

### Workspace, board, review

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/workspace/prepare` | Resolve the base branch and ensure directories (`{base?}`) |
| GET | `/api/projects/:id/board` | Task board with statuses and progress |
| POST | `/api/tasks/:id/start` | Create the worktree and branch (`{base?}`) |
| GET | `/api/tasks/:id/diff` | Unified diff with per-file hunks |
| POST | `/api/tasks/:id/approve` | Approve (full or partial via `decisions`; optional pull request via `createPullRequest` / `pullRequest`) |
| POST | `/api/tasks/:id/pull-request` | Push the task branch and create or reuse an open GitHub pull request (`{confirm: true, title?, body?, draft?, base?}`) |
| POST | `/api/tasks/:id/reject` | Reject and clean up |
| POST | `/api/tasks/:id/request-changes` | Request changes with notes |
| GET | `/api/tasks/:id/audit` | Chronological audit trail |
| GET | `/api/tasks/:id/comments` | List saved inline review comments and refresh stale flags (`{comments}`) |
| POST | `/api/tasks/:id/comments` | Create an inline review comment (`{filePath, body, hunkId?, line?, author?}`) → `201` `{comment}` |
| PATCH | `/api/tasks/:id/comments/:commentId` | Update a comment body or resolved flag (`{body?, resolved?}`) → `{comment}` |
| DELETE | `/api/tasks/:id/comments/:commentId` | Delete a review comment → `{deleted: true, id}` |

`POST /api/tasks/:id/approve` accepts optional `createPullRequest: true` and `pullRequest: {title?, body?, draft?, base?}`. Pull request creation is allowed only for full approval (not partial `decisions` or `patch-only`) and runs before the local merge, so a failed push or PR leaves the task unmerged. The standalone endpoint requires `confirm: true` (409 `CONFIRMATION_REQUIRED` otherwise) and returns `{pullRequest}`. A pull request DTO is `{taskId, provider: "github", owner, repo, number, url, title, baseBranch, headBranch, draft, alreadyExisted, createdAt}`. The task branch must have committed changes and a clean worktree (when present), `origin` must be a GitHub remote, and `gh` must be installed and authenticated. Creating a pull request pushes the branch to `origin`; an existing open PR for the same head/base is returned with `alreadyExisted: true`. Metadata is stored in project settings and the action is recorded as `pull_request.created` in the audit trail. When `github.autoPullRequest` is true and `createPullRequest` is not explicitly `false`, a full approval also creates the pull request automatically; partial approvals and `patch-only` still reject pull request creation. `POST /api/tasks/:id/rerun` accepts an optional JSON body `{model?: "provider/model"}` to start a comparison rerun on another model while preserving the previous agent, budget, parent run, and attempt progression; omitting the body keeps the previous run's model. Review comments store `{id, taskId, filePath, hunkId, line, body, author, resolved, stale, createdAt, updatedAt}`; creating requires a safe relative `filePath`, non-empty `body`, and optional hunk id (`h_` plus 12 lowercase hex characters) and line number. `GET /api/tasks/:id/comments` recomputes diff references and marks comments stale when the referenced file, hunk, or line is no longer in the diff. Comment routes on unknown tasks or comments return `404 NOT_FOUND`; invalid input returns `400 VALIDATION_ERROR`.

### Runs

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/tasks/:id/run` | Queue or start a run (`{agent?, model?, budgetTokens?}`) → `202` `{runId, taskId, status, eventsUrl}` where `status` is `queued` or `running` |
| GET | `/api/runs?taskId=` | List runs, optionally filtered |
| GET | `/api/runs/:id` | Run detail |
| POST | `/api/runs/:id/cancel` | Cancel a queued or running run → `202` |
| GET | `/api/runs/:id/events` | SSE event stream with replay; queued runs stay open with a snapshot comment |
| GET | `/api/runs/:id/log` | Full log as plain text |

`POST /api/tasks/:id/run` creates a durable run with `queueSource: "manual"` and enters the global queue; the scheduler may return the run as `queued` when the concurrency cap is full, or start it immediately as `running`. Run records include `queueSource` (`manual` or `continuous`) and `cancelReason` (`user`, `continuous_stop`, or `null`). A task that already has a running or queued run returns `409 CONFLICT_TASK_RUNNING`. Cancelling a queued run persists a terminal `run.cancelled` event with reason `user`, records `cancelReason: "user"`, leaves `startedAt` null, writes a `continuous.queue_cancelled` audit event, and does not signal a process. Cancelling a running run uses the normal abort path. Cancelling a finished run returns `409 CONFLICT_TASK_NOT_REVIEWABLE`.

### Continuous mode

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:id/continuous` | Read scheduler status for a project |
| POST | `/api/projects/:id/continuous/start` | Enable continuous mode, clear paused, preflight Docker if configured, and tick |
| POST | `/api/projects/:id/continuous/pause` | Pause automatic continuous dispatch; active runs keep running and queued continuous runs wait |
| POST | `/api/projects/:id/continuous/resume` | Enable continuous mode, clear paused, and tick |
| POST | `/api/projects/:id/continuous/stop` | Disable continuous mode and cancel queued `continuous` runs with reason `continuous_stop` |

All five endpoints require the normal bearer token and CSRF for `POST`, and return `200` with `{status}`:

```json
{
  "status": {
    "projectId": "prj_abc",
    "state": "running",
    "enabled": true,
    "paused": false,
    "autoApprove": false,
    "maxConcurrentRuns": 2,
    "activeRunIds": ["run_1"],
    "queuedRunIds": ["run_2"],
    "readyTaskIds": ["T-03"]
  }
}
```

`state` is `stopped` when disabled, `paused` when enabled and paused, and `running` when enabled and not paused. `activeRunIds` and `queuedRunIds` are filtered to the project's tasks. Unknown project ids return `404 NOT_FOUND`. `start` on a project with `sandbox.mode: "docker"` preflights Docker and the local image first; a failure returns `422 SANDBOX_UNAVAILABLE` with `details.reason` set to `missing_image`, `docker_unavailable`, or `image_missing`, records a `continuous.sandbox_preflight_failed` audit event, and does not enable the project. `maxConcurrentRuns` comes from the scheduler setting `EKA_MAX_CONCURRENT_RUNS` (integer `1`–`16`, default `2`; invalid values are ignored). See [docs/continuous.md](continuous.md) for scheduling, pause/resume/stop, recovery, guarded auto-approval, and audit semantics.

### Adapters

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/adapters` | Detected external agents with versions and install hints |
| POST | `/api/projects/:id/adapter-ack` | Record the adapter isolation acknowledgment (`{acknowledged}`) |

### Config and providers

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/config` | Effective project config (current workspace, legacy-compatible) |
| PUT | `/api/config` | Update current workspace config (validated, merged) |
| GET | `/api/projects/:id/config` | Read project config from `.ekatools/project.json` |
| PUT | `/api/projects/:id/config` | Update project config, write `.ekatools/project.json`, and sync the project row |
| GET | `/api/providers?projectId=` | Provider list (built-in + custom) with configured/source/masked status |
| PUT | `/api/providers/:id/key` | Save an API key in the project `.ekatools/.env.local` (`{key}`) |
| DELETE | `/api/providers/:id/key` | Remove the project-scoped API key |
| POST | `/api/providers/:id/test` | Validate credentials with the cheapest provider call (optional `?projectId=`) |
| POST | `/api/providers/custom` | Add a custom provider with `protocol: "openai-compatible"` (default) or `"anthropic"` (`~/.config/ekatools/providers.json`) |
| PUT | `/api/providers/custom/:id` | Update a custom provider |
| DELETE | `/api/providers/custom/:id` | Delete a custom provider (saved env key remains) |
| PUT | `/api/providers/:id/config` | Override a built-in provider's base URL and/or default models (`{baseUrl?, defaultModels?}`) |
| DELETE | `/api/providers/:id/config` | Reset a built-in provider's override to its built-in defaults |

Provider responses never contain plaintext keys; only masked values and the
key source (`env`, `project`, `user`, or `missing`) are returned, along with
`protocol` and `overridden` flags. OpenAI-compatible providers and connection
tests request `<baseUrl>/models` with a Bearer token when one is configured.
Anthropic-protocol custom providers call `<baseUrl>/messages` with `x-api-key`
and `anthropic-version`. Built-in overrides apply only when the matching
environment variable (for example `OPENAI_BASE_URL`) is not set; reset and
connection tests use the effective URL.

The project config includes `notifications: {desktop: boolean}` (default `false`). `PUT /api/config` and `PUT /api/projects/:id/config` accept `notifications: {desktop?: boolean}` and merge it with the current value. When enabled, supported desktop environments (Linux `notify-send`, macOS `osascript`) receive best-effort notifications when a run finishes and awaits review, fails, or is cancelled; unsupported or missing notification binaries are skipped silently.

The project config also includes `continuous: {enabled, autoApprove}` (both default `false`) and `sandbox: {mode, image, network, envAllowlist}` (defaults: `mode: "none"`, `image: ""`, `network: "none"`, `envAllowlist: []`). `PUT /api/config` and `PUT /api/projects/:id/config` accept partial nested `continuous` and `sandbox` objects, validate the merged config, write `.ekatools/project.json`, sync `continuous.autoApprove` to the project row, and trigger a scheduler tick. Docker mode requires a non-empty `image`; `network` is `none` or `bridge`; `envAllowlist` accepts up to 32 unique uppercase names matching `^[A-Z][A-Z0-9_]*$` and rejects `EKA_*`. Env allowlist entries store names only, never values. ekatools never pulls Docker images automatically. See [docs/sandbox.md](sandbox.md) for Docker requirements and limitations.

### Chat

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/chat/sessions?projectId=&archived=` | List active sessions; `archived=true` lists archived sessions; absent or empty `projectId` lists workspace sessions (projectId `null`), a project id lists only that project's sessions |
| POST | `/api/chat/sessions` | Create a session (`{projectId?, title?}`; empty body allowed); returns `201 {session}` |
| POST | `/api/chat/sessions/import` | Import a JSON chat export bundle into the current scope with remapped ids (`201 {session}`) |
| GET | `/api/chat/sessions/:id` | Snapshot `{session, messages, toolCalls, activeTurn}` |
| POST | `/api/chat/sessions/:id/messages` | Send a user message (`{content}`); returns `202 {userMessage, assistantMessage, activeTurn}` |
| POST | `/api/chat/sessions/:id/tool-calls/:toolCallId/decision` | Approve or deny a pending tool call (`{decision: "approve"|"deny"}`); returns `{toolCallId, decision}` |
| POST | `/api/chat/sessions/:id/archive` | Archive a session (`{session}`) |
| POST | `/api/chat/sessions/:id/restore` | Restore an archived session (`{session}`) |
| DELETE | `/api/chat/sessions/:id` | Delete a session and its messages/tool calls (`204`) |
| DELETE | `/api/chat/sessions/:id/messages/:messageId` | Delete one message (`204`) |
| GET | `/api/chat/sessions/:id/export` | Download a JSON export bundle for the session |
| POST | `/api/chat/sessions/:id/cancel` | Cancel the active turn and running command; returns `{cancelled}` |
| GET | `/api/chat/sessions/:id/events` | SSE stream: first a `snapshot` frame, then live chat events (heartbeat comments every 15 s) |

Chat sessions are project-scoped or workspace-scoped. A project id must refer
to an initialized project; unknown or invalid ids return `404 NOT_FOUND`.
A session whose project was removed is also `404 NOT_FOUND`. Sending a message
requires a configured executor model and provider key; otherwise the request
fails before creating messages with `401 AUTH_NO_MODEL_CONFIGURED` or
`401 AUTH_MISSING_KEY`. Sending while a turn is already active returns
`409 CONFLICT_CHAT_TURN_ACTIVE`; deciding an already-resolved tool call returns
`409 CONFLICT_CHAT_TOOL_CALL`.

All chat routes require the normal bearer token; mutating routes (`POST`,
`DELETE`) also require the CSRF header and cookie. Archive, restore, delete,
message delete, and import actions return `409 CONFLICT_CHAT_TURN_ACTIVE` while
a turn is active. Import maps streaming messages to error state and pending tool
calls to cancelled. The SSE endpoint uses authenticated `fetch`
with `Authorization: Bearer <token>` (EventSource cannot set headers), parses
frames manually, and clients should reconnect if the stream ends while the
panel is open. Chat event frames have `event: <type>` and JSON `data` with
`sessionId`, `at`, and the event payload. Event types: `snapshot`, `turn.started`,
`thinking.delta`, `text.delta`, `tool.call`, `tool.started`, `tool.result`,
`tool.denied`, `message.completed`, `turn.completed`, `turn.failed`,
`turn.cancelled`. Events for a different session are ignored by the client.

### Export

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/export` | Export the plan (`{format, outDir?, dryRun?, projectId?}`) |

### Local analytics

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/analytics/overview` | Totals, daily activity, event-type counts, and recent events |
| GET | `/api/analytics/settings` | Read `{enabled}` (defaults to `true`) |
| PUT | `/api/analytics/settings` | Enable or disable collection (`{enabled}`) |
| POST | `/api/analytics/events` | Record a whitelisted UI event (`{type, payload?}`); returns `201 {recorded}` |
| DELETE | `/api/analytics/events` | Clear stored analytics events (`{deleted}`) |
| GET | `/api/analytics/export?format=json\|csv` | Download a local analytics report as an attachment (`no-store`) |

Analytics events live only in the workspace SQLite database. Payloads are
whitelisted event types with bounded scalar fields (no prompts, paths, keys, or
file contents). Disabling analytics stops new event writes. Exports are local
file downloads; nothing is uploaded or sent to a telemetry service.

### Graphs

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:id/graph?kind=task\|module\|both` | Mermaid diagrams and progress (`{task?: {mermaid, progress}, module?: {mermaid, nodeCount, edgeCount, truncated}}`) |

### Previews

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/tasks/:id/preview/start` | Start a preview from the task worktree (`{command?, confirmCommand?, installFirst?, envOptIn?}`) |
| POST | `/api/projects/:id/preview/start` | Start a preview from the project base-branch checkout (same body; listed with `taskId=base`) |
| GET | `/api/previews?taskId=` | List previews |
| GET | `/api/previews/:id` | Preview detail |
| POST | `/api/previews/:id/stop` | Stop a preview |
| GET | `/api/previews/:id/log?lines=` | Preview log as plain text |
| GET | `/api/previews/:id/events` | SSE status stream |

Preview paths exist when the server was started with a preview manager (the default via `eka open`).

### Deployments and env vars

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/projects/:id/deploy/preflight?provider=` | Preflight checks |
| POST | `/api/projects/:id/deployments` | Start a deployment (`confirm: true` required) |
| GET | `/api/deployments?projectId=` | List deployments |
| GET | `/api/deployments/:id` | Deployment detail |
| GET | `/api/deployments/:id/log?lines=` | Deployment log as plain text |
| GET | `/api/deployments/:id/events` | SSE status/log stream |
| POST | `/api/deployments/:id/cancel` | Cancel a running deployment |
| POST | `/api/deployments/:id/rollback` | Roll back (`{confirm: true}` required) |
| GET | `/api/projects/:id/env-vars` | List env vars (masked values only) |
| PUT | `/api/projects/:id/env-vars` | Set an env var (`{key, value, provider?, environment?}`) |
| DELETE | `/api/env-vars/:id` | Delete an env var owned by the active project |

Deploy paths exist when the server was started with a deploy engine (the default via `eka open`).

`POST /api/deployments/:id/rollback` requires a `ready` deployment with a provider id, the provider token, and target config keys (`VERCEL_PROJECT_ID` for Vercel, `NETLIFY_SITE_ID` for Netlify, or `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_PROJECT_NAME` for Cloudflare Pages), read from the environment, `.ekatools/.env.local`, or deploy env vars scoped to that provider and environment. It calls the provider's restore API, propagates failures, records a new deployment row with `rollbackOf` set to the restored deployment (original rows are never deleted), and writes a `deployment.rolled_back` audit event.

## SSE event streams

`GET /api/runs/:id/events`, `/api/previews/:id/events`, `/api/deployments/:id/events`, and `/api/chat/sessions/:id/events` stream `text/event-stream`. If the run is still queued, `GET /api/runs/:id/events` first sends an SSE comment snapshot, keeps the stream open, polls every 250 ms, and switches to live events when the run starts without duplicating or losing persisted events:

```text
: snapshot {"runId":"run_abc","status":"queued"}
```

Every run event frame looks like:

```text
event: tool.call
id: 12
data: {"runId":"run_abc","seq":12,"type":"tool.call","tool":"write_file","input":{},"at":"2026-12-22T10:12:03Z"}
```

Run event types (see the `RunEvent` union in `packages/shared/src/events.ts`):

| Event | Payload beyond `runId`, `seq`, `at` |
|---|---|
| `run.started` | `agent`, `model?` |
| `agent.message` | `text` |
| `tool.call` | `tool`, `input` |
| `tool.result` | `tool`, `ok`, `summary`, `output?` |
| `tool.denied` | `tool`, `reason` |
| `command.output` | `stream` (`stdout`\|`stderr`), `chunk` |
| `usage.updated` | `prompt`, `output`, `costUsd?` |
| `budget.warning` | `used`, `limit` |
| `run.finished` | `status`, `summary`, `diffStat` |
| `run.failed` | `status`, `error` |
| `run.cancelled` | `reason?` (`user` or `continuous_stop`) |

Preview streams emit `preview.status` frames (`{previewId, status, at}`); deployment streams emit `deploy.log` and `deploy.status` frames. All streams send a heartbeat comment every 15 seconds. Resume with `Last-Event-ID` (header or `lastEventId` query param): the server replays persisted events after that sequence.

## Loopback only

The server binds `127.0.0.1` (or `localhost`) and refuses any other host. Requests carrying an `Origin` header from a non-loopback origin are rejected with `EXTERNAL_ORIGIN` (403). There is no LAN exposure, no tunnel, and no cloud component.
