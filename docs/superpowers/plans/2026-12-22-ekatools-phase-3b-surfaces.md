# ekatools Phase 3b — Run Surfaces (Server, Web, CLI) Implementation Plan

**Goal:** Expose the agent run lifecycle built by the Phase 3a (core loop) agent: start a run
(`POST /api/tasks/:id/run`), list/get/cancel runs, stream events over SSE with replay and heartbeats,
download a plain-text run log, and mirror the surface in the web UI (`TaskRunView` + `useRunEvents`)
and the CLI (`eka build`, `eka runs`, `eka logs`).

**Architecture:** New `packages/server/src/routes/runs.ts` owns the run endpoints. A narrow local
`RunStarter` interface is injected via `RouteContext`/`AppOptions` (`runStarter?`) because the core
loop export (`packages/core/src/agent/`) is being built by another agent right now; when that export
lands the controller unifies it. Run persistence goes through a new core repository
`packages/core/src/db/repositories/runs.ts` (runs + run_events tables already exist from migration 1,
owned by this agent — additive only, no core/agent/ edits). The run store records the run row,
appends events, exposes replay-from-seq and live-subscription fan-out (in-process event emitter), and
an abort registry for cancel. SSE endpoint replays persisted events after the client's
`Last-Event-ID`, then live events; heartbeat comment every 15s. Web adds `TaskRunView` with a pure
helper module `lib/run.ts` (event grouping, token formatting, status coloring) and an SSE-based
`useRunEvents` hook. Because the server auth middleware only accepts `Authorization: Bearer` headers
and `EventSource` cannot set headers, the web hook uses **fetch-based streaming** over the same SSE
endpoint (documented deviation; query-param auth deliberately not added). CLI adds `build`, `runs`,
`logs` commands using the same core run store directly, with a `RunStarter` injected via
`CliContext.io` (same pattern as `llmFactory`).

**Spec:** `plan.md` §8.2 F-09/F-12/F-17, §9.4, §14.3, §14.4, §18.5.

## Global Constraints

- No new dependencies. Never touch `packages/core/src/agent/**` or
  `packages/shared/src/schemas/tools.ts` (other agent owns them). Additive edits only to
  `shared/src/schemas/api.ts`, `shared/src/events.ts`, `core/src/index.ts`, `core/src/db/schema.ts`
  (only if Kysely types need additions — runs tables already exist), and app registration files.
- Strict Zod (`z.strictObject`) for new request bodies; unknown fields → 400 VALIDATION_ERROR.
- Errors use the existing `{error:{code,message,details?,remediation?,requestId}}` envelope; 404 for
  unknown run/task, 409 for cancel on a finished run, 202 for accepted cancel.
- SSE frames: `event: <type>\nid: <seq>\n<data: <json>>\n\n`; heartbeat `: heartbeat\n\n` every 15s.
- All timestamps ISO 8601 UTC; never log secrets; no shell interpolation (arg arrays only).
- TypeScript strict + `noUncheckedIndexedAccess`; biome clean; TDD where practical; stubbed
  `RunStarter` in tests so no dependency on the other agent's code.

## Tasks

### Task 1: Shared contracts + core run repository

**Files:**
- Modify: `packages/shared/src/schemas/api.ts` (add `startRunRequestSchema`, `listRunsQuerySchema`)
- Modify: `packages/shared/src/types.ts` (add `RunDto`, `RunEventDto` if not present)
- Create: `packages/core/src/db/repositories/runs.ts`
- Modify: `packages/core/src/index.ts` (export repository)
- Test: `packages/core/test/db/runs-repository.test.ts`

**Interfaces:**
- `startRunRequestSchema = z.strictObject({ agent: nonEmptyString.optional(), model: modelStringSchema.optional(), budgetTokens: z.number().int().positive().optional() })`
- `listRunsQuerySchema = z.strictObject({ taskId: z.string().optional(), projectId: z.string().optional() })`
- `RunDto { id, taskId, agent, model, status, attempt, parentRunId, promptTokens, outputTokens, costUsd, steps, exitCode, error, startedAt, finishedAt, createdAt }`
- `RunEventDto` = persisted `RunEvent` (reuses `shared/src/events.ts` union).
- Repository: `createRun(db, {taskId, agent, model?, budgetTokens?}) => RunDto` (id `run_`), `getRunById`,
  `listRuns(db, filter?)`, `updateRunStatus(db, id, patch)`, `appendRunEvent(db, runId, event: RunEvent)`,
  `listRunEvents(db, runId, afterSeq?: number) => RunEventDto[]`, `getRunEventSeqRange`.
- The repository is storage only: no loop logic, no process spawning.

- [ ] Step 1: Failing tests for the repository roundtrip (create, append ordered events, replay after seq, status transitions, list filter).
- [ ] Step 2: RED run; implement; GREEN.

### Task 2: Server run routes + SSE

**Files:**
- Create: `packages/server/src/routes/runs.ts`
- Create: `packages/server/src/runs/store.ts` (in-process live bus + abort registry)
- Modify: `packages/server/src/routes/context.ts`, `packages/server/src/app.ts`
- Test: `packages/server/test/runs.test.ts`

**Interfaces:**
- `RunStarter { start(input: { taskId: string; agent?: string; model?: string; budgetTokens?: number; runId: string; signal: AbortSignal; emit: (event: RunEvent) => void }): Promise<{ status: 'succeeded' | 'failed' | 'cancelled'; exitCode: number }> }`
- `POST /api/tasks/:id/run` → 202 `{ runId, taskId, status, eventsUrl }`; 404 unknown task; 409 `CONFLICT_TASK_RUNNING` if the task already has a running run; the starter runs detached (fire-and-forget) after persisting the queued run.
- `GET /api/runs?taskId=&projectId=` → `{ runs: RunDto[] }`; `GET /api/runs/:id` → `{ run }`; unknown → 404.
- `POST /api/runs/:id/cancel` → 202 `{ runId, status }` via AbortController; 404 unknown; 409 if already finished.
- `GET /api/runs/:id/events` — SSE; `Last-Event-ID` header (or `?lastEventId=`) replays persisted events with seq > that; then live; heartbeat comment every 15s (injectable interval for tests); events terminated by `run.finished`/`run.failed`/`run.cancelled` stay open for late heartbeats but the client closes.
- `GET /api/runs/:id/log` → `text/plain` download rendering each event as a line (step lines `step N tool summary`).

- [ ] Step 1: Failing server tests (auth/CSRF on all verbs, 404s, unknown-field 400, cancel unknown/finished, SSE replay from Last-Event-ID, event ordering, heartbeat presence with short timeout, 409 double-run) using a stub RunStarter.
- [ ] Step 2: RED; implement routes/store/app wiring; GREEN.

### Task 3: Web run view + hook + helpers

**Files:**
- Create: `packages/web/src/routes/TaskRunView.tsx`
- Create: `packages/web/src/lib/run.ts` (pure helpers)
- Modify: `packages/web/src/lib/queries.ts` (useRunEvents, useRun, useRuns, useStartRun, useCancelRun)
- Modify: `packages/web/src/app.tsx` (route), `packages/web/src/routes/TaskReviewView.tsx` + `ProjectOverview.tsx` (nav links)
- Test: `packages/web/test/run.test.ts`

**Interfaces:**
- Pure helpers: `groupRunEvents(events)` (tool call/result pairing, step numbering), `formatTokens(n)` (`41k`, `1.2m`), `runStatusStyle(status)`, `budgetPercent(used, limit)`, `summarizeRun(events)`.
- `useRunEvents(runId)`: fetch-streaming SSE reader (Authorization header via fetch), parses `event:`/`id:`/`data:` frames, replays `Last-Event-ID` automatically on first connect, returns `{ events, status, usage, error, connected }`.
- `TaskRunView` at `/p/:projectId/tasks/:taskId/run/:runId`: live timeline, budget meter, cancel button, finish summary, back links.

- [ ] Step 1: Failing tests for pure helpers (grouping, formatting, status coloring, budget percent).
- [ ] Step 2: RED; implement hook/view/routing/links; GREEN.

### Task 4: CLI build/runs/logs

**Files:**
- Create: `packages/cli/src/commands/build.ts`, `packages/cli/src/commands/runs.ts`, `packages/cli/src/commands/logs.ts`
- Modify: `packages/cli/src/context.ts` (add `runStarter?: RunStarter` to CliIO), `packages/cli/src/index.ts`
- Test: `packages/cli/test/build.test.ts`

**Interfaces:**
- `eka build [taskId] [--agent <id>] [--model <m>] [--budget <n>] [--follow] [--json]` — starts a run (uses core run store directly + injected `runStarter`, falling back to an error if not configured), prints live events (human: `step N tool path` dim lines; json: newline-delimited RunEvent), `--follow` blocks until finish; exits with the run exit code.
- `eka runs [taskId] [--json]` — list runs (human table / JSON).
- `eka logs <runId> [--follow] [--json]` — stream/print persisted events.

- [ ] Step 1: Failing CLI tests with a stubbed RunStarter injected via CliContext (human step lines, json event lines, exit code propagation, runs list, logs).
- [ ] Step 2: RED; implement commands; GREEN.

### Final verification

- [ ] `bun --bun vitest run packages/server packages/web packages/cli` green
- [ ] `bun run typecheck` exit 0
- [ ] `bun run lint` 0 errors (pre-existing web css warnings allowed)
- [ ] Report files, test counts, deviations (EventSource auth).
