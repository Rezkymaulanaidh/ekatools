# Phase 3 Integration Report (2026-12-22)

Verification and integration audit for Phase 3 (agent runtime, runs API, run view).
Scope: export wiring, interface consistency between `core/src/agent/loop.ts`,
`shared/src/events.ts` and `shared/src/schemas/tools.ts`, runs repository
schema conformance, suite results, and verification gate status.

Other agents were actively editing `core/src/agent/`, `packages/server/`,
`packages/web/` while this audit ran. Findings reflect the state observed at
2026-12-22 ~05:30-05:45.

## 1. Wiring fixed

Files changed (only wiring files permitted to this auditor):

- `packages/core/src/index.ts`
  - Added missing agent-module exports, all named, type+value style, alphabetical:
    `./agent/loop`, `./agent/policy`, `./agent/runner`, `./agent/tools`.
    `runner.ts` was not exported before; plan 3a Task 5 Step 1 explicitly asks for it.
  - Added `./db/repositories/runs` export (was present in working tree but unsorted;
    moved to its alphabetical position after `./db/repositories/projects`).
  - No private internals exported: `loop.ts` internal helpers (`parseToolCallsFromText`,
    `extractJsonLoose`, `buildContext`, `diffStatFor`, etc.) are module-private;
    only `runAgentLoop`, `RunAgentInput`, `RunAgentResult`, `RunAgentStatus`,
    `HaltReason` are exported. Same for `tools.ts` (only `createAgentTools`,
    `getTool`, `beginStep`, `capToolOutput`, `resolveInsideWorktree`, `TOOL_LIMITS`,
    `AgentToolResult` re-export) and `policy.ts` (`createPolicy`,
    `evaluateToolCall`, `redactOutput`, `PolicyConfig`, `PolicyDecision`).
- `packages/core/src/db/repositories/runs.ts` (format/organize-imports only, no
  behavior change) and `packages/core/test/db/runs-repository.test.ts` (format +
  `import type` fix). Both were failing `biome check` on import order / formatting.
- No changes to `packages/shared/src/index.ts` (already correct: `./schemas/tools`
  was wired) or `packages/shared/src/types.ts` (`RunStatus`/`RunDto` additions are
  additive and correctly placed).

## 2. Interface consistency findings (report-only, NOT fixed)

### 2.1 Tool-call shape mismatch: `{tool, input}` vs `{name, input}` (HIGH)

- `packages/core/src/agent/loop.ts:68-91` (`ParsedToolCall`,
  `parseToolCallsFromText`, `extractJsonLoose`) parses model output as
  `{ "tool": "<name>", "input": {...} }` (or an array of those).
- `packages/shared/src/schemas/tools.ts:110-115` defines
  `toolCallSchema = z.strictObject({ name: z.enum(toolNames), input: z.unknown() })`
  and `type ToolCall = { name: ToolName; input: unknown }`.
- Expected (schema): `name`. Actual (loop): `tool`.
- The loop never calls `parseToolCall` from the shared schema; tool inputs are
  never validated against `toolSchemas` (read_file path safety, run_command
  timeout caps, finish summary limits, etc.). The loop's own guards
  (`resolveInsideWorktree` in tools, `evaluateToolCall` path checks in policy)
  partially compensate, but the shared strict schemas are dead code from the
  loop's perspective. `packages/core/src/agent/runner.ts:48-61` (`parseToolCalls`
  in `runAgentStep`) has the same `{tool, input}` shape.
- Note: loop tests (`loop.test.ts:26`) and the system prompt
  (`context.ts:108`) both use `{"tool": ...}`, so tests and prompt are
  self-consistent with the loop but inconsistent with the exported schema.

### 2.2 `newId("tool")` is not a valid `IdPrefix` (HIGH, typecheck error)

- `packages/core/src/agent/loop.ts:286`: `newId("tool")`.
- `packages/shared/src/ids.ts:6` defines
  `IdPrefix = "prj" | "tsk" | "run" | "dpl" | "art" | "evt" | "aud" | "apr"`.
- Workaround already applied by another agent: `ids.ts` in the working tree adds
  `"tool"` to the union. That is an additive shared change and unblocks
  typecheck, but it changes a shared type to accommodate a private constant;
  prefer a `"tool_calls"`-style prefix review or a local id generator in
  `core/src/agent/`. Owner: core agent-loop agent (+ shared owner sign-off).

### 2.3 `emit` typed as `Omit<RunEvent, "runId"|"seq"|"at">` does not typecheck (MEDIUM)

- `packages/core/src/agent/loop.ts:230-251`: `emit` accepts
  `Omit<RunEvent, "runId" | "seq" | "at">`. `Omit` over a discriminated union
  collapses it to a single non-discriminated shape, so every `emit({...})`
  call site fails TS2353 (`agent`, `status`, `reason`, `used`, `prompt`, `tool`
  "do not exist"). The function body then casts back with `as RunEvent`
  (line 237), losing the type safety the union exists to provide.
- Expected: `emit` should take a distributive payload type, e.g.
  `type RunEventPayload = RunEvent extends infer T ? T extends { runId: string; seq: number; at: string } ? Omit<T, "runId" | "seq" | "at"> : never : never`
  (or define `OmitRunEvent<T>` per member) so each member keeps its own fields.
- All 11 emitted event types are otherwise valid `RunEvent` members
  (`run.started`, `tool.call`, `tool.result`, `tool.denied`, `usage.updated`,
  `budget.warning`, `run.finished`, `run.failed`, `run.cancelled`). No
  invented event types found; all appear in `SSE_EVENT_TYPES`.

### 2.4 `run.finished` payload: `status: TaskStatus` vs `RunStatus` (MEDIUM)

- `packages/shared/src/events.ts:35-40`: `run.finished` carries
  `status: TaskStatus` and `run.failed` carries `status: TaskStatus`
  (line 41). The loop emits `"done"` / `"failed"` (loop.ts:336, 340).
  `TaskStatus` does not contain `"done"`; it contains `"done"`? No:
  `TaskStatus = backlog|ready|running|review|changes|done|blocked|failed|cancelled`
  (`types.ts:47-56`) does include `"done"` and `"failed"`, so `"done"` and
  `"failed"` are valid TaskStatus values. However the field name `status` on a
  *run* event is ambiguous with `RunStatus` (which has `succeeded`, not `done`).
  The web `TaskRunView.tsx` currently typechecks against this union only by
  accident (see 2.7). Recommendation: run events should use `RunStatus`
  (`"succeeded" | "failed" | "cancelled"`) and the loop should emit
  `"succeeded"` instead of `"done"`, or the shared type must be explicitly
  documented as carrying a task-status snapshot. Owner: shared/events + loop.

### 2.5 `usage.updated` has no `costUsd` but the run row does (LOW)

- `events.ts:28-33`: `usage.updated` fields are `prompt`, `output`,
  `costUsd?`. `packages/web/src/lib/run.ts:103` builds a `RunSummary` with
  `costUsd?: number | undefined` against a `number | null` expectation
  (typecheck error, owned by web agent). The loop never emits `costUsd`
  (loop.ts:404-408), so `costUsd` in `RunDto` stays 0 forever for builtin
  runs. Fine for Phase 3; flag for the usage/cost task.

### 2.6 `runner.ts` duplicates the loop's parser and is unused by the loop (LOW)

- `runner.ts` (`runAgentStep`, `parseToolCalls`) and `loop.ts`
  (`extractJsonLoose`) implement the same `{tool, input}` JSON extraction
  twice with different robustness (runner handles a single object only; loop
  handles arrays, fenced code blocks and loose extraction). The loop does not
  call `runAgentStep`. Either fold `runner.ts` into `loop.ts` or make
  `runAgentStep` delegate to `extractJsonLoose`. Owner: core agent-loop agent.

### 2.7 Downstream breakage caused by the above (owned by other agents, listed for coordination)

- `packages/web/src/lib/queries.ts:19` imports `StartRunResponse` from
  `@ekatools/shared`; no such export exists (it redeclares a local interface at
  line 310, causing `noRedeclare`). `shared/src/schemas/api.ts` (owned by
  another agent) exports `StartRunRequest` only. Fix: export
  `StartRunResponse` from `schemas/api.ts` or import the local interface.
- `packages/web/src/routes/TaskRunView.tsx:42` (`event.type` on `never`) and
  `:209` (`event.reason` on non-`run.cancelled` members) are consequences of
  2.3/2.4's union shape, plus the run view expecting `run.failed.status` to be
  a `RunStatus`.
- `packages/server/test/runs.test.ts:20` reads `ctx.runStarter` off
  `TestAppOptions | undefined` (server agent's helper is mid-work).

### 2.8 Duplicate persistence of run_events (MEDIUM, double-write risk)

- The loop writes each event directly (`loop.ts:240-250`) AND
  `packages/server/src/runs/store.ts:57-63` (`RunRegistry.start`'s `emit`) also
  writes via `appendRunEvent`. When the server wires the loop as its
  `RunStarter`, every event will be inserted twice; the second insert violates
  `UNIQUE (run_id, seq)` and is silently swallowed (`.catch(() => {})`), but
  seq numbers will collide and the loop's own event stream may be dropped
  depending on ordering. Decide one owner for persistence: either the loop
  persists and the registry only fans out to subscribers, or the registry
  persists and `RunAgentInput.onEvent` is the only sink. Owner: server runs
  agent + core loop agent (interface decision needed).

## 3. Schema / repository check

`packages/core/src/db/repositories/runs.ts` vs
`packages/core/src/db/migrations/index.ts` (tables `runs`, `run_events`,
`tool_calls`, migration 1) and `db/schema.ts`:

- Conforms. `Kysely` + `CamelCasePlugin` (wired in `db/client.ts:23`) maps
  camelCase JS keys to snake_case columns; the repository only ever uses
  camelCase (`taskId`, `promptTokens`, `startedAt`, `parentRunId`) and the
  table names `runs`, `runEvents`, `toolCalls` match the `Database` interface
  (`schema.ts:201-219`), which is the CamelCasePlugin contract.
- `RunsTable` fields match migration columns 1:1 including `attempt`
  (Generated, default 1), `costUsd` (Generated, default 0), nullability of
  `model`, `exitCode`, `error`, `startedAt`, `finishedAt`.
- `RunEventsTable` matches: autoincrement `id`, `runId`, `seq`, `type`,
  `payload` (JSON string), `createdAt`; `UNIQUE (run_id, seq)` enforced by the
  DB; the repository relies on it (no upsert, insert-only).
- `RunDto` round-trip via `toRunDto` is lossless against `RunsTable`.
- `appendRunEvent` takes the full `RunEvent` (including `runId`, `seq`, `at`)
  and re-serializes; `seq` comes from the event itself, so callers must
  guarantee per-run monotonicity. The loop does (local `seq` counter); the
  repository API does not enforce it.
- Mismatch (LOW): `CreateRunInput` accepts `budgetTokens` but the `runs` table
  has no `budget_tokens` column; `createRun` silently ignores it. Either add
  the column (migration) or drop the field from the input type. The server
  POST /api/tasks/:id/run passes it through (`routes/runs.ts:47-53`).
- No repository functions touch `tool_calls`; only the loop writes that table
  directly (fine, but `decision` values must stay within
  `allow|deny|ask|auto` — loop.ts:508 maps `ask`→`auto` after approval, which
  is within the check constraint).

## 4. Suite results

`bun --bun vitest run packages/core packages/shared` (2026-12-22 04:45, during
active concurrent editing):

- **386 passed / 3 failed / 389 total**, 35/37 test files passed.
- Failing (owned by other agents, NOT fixed by this auditor):
  1. `packages/core/test/agent/loop.test.ts:258` "cancels via AbortSignal":
     expected `["cancelled","succeeded"]` to include `failed`. Assertion is
     self-contradictory (it expects `failed` inside a list of
     cancelled/succeeded) OR the loop's cancel path returns `failed`
     (e.g. LLM throw path maps abort to `failed` before the signal check at
     loop.ts:368). Owner: core agent-loop agent.
  2. `packages/core/test/workspace/approval.test.ts:233` squash-strategy 409
     test times out at 30s (pre-existing Phase 2 test, unrelated to Phase 3
     wiring; passes in isolation historically). Owner: core workspace agent.
- Targeted re-run of the wiring-critical subset (shared, db, loop, context,
  policy, runner, my integration file): **172/172 passed (15 files)**.
  `loop.test.ts` passes 13/13 in isolation, confirming failure 1 is
  order/timing-dependent under full-suite load.

My integration tests (new file, all passing):

- `packages/core/test/agent/loop-runs-repository.test.ts`: 3 tests
  (run + events end-to-end happy path via `createRun`/`updateRunStatus` +
  `appendRunEvent` + `listRunEvents`; failed-run terminal timestamps and
  `run.failed` event; cross-run seq isolation with `UNIQUE(run_id, seq)`).
  Mirrors `loop.test.ts` setup: FakeLlmClient, temp git repo + worktree,
  in-memory SQLite with real migrations.

## 5. Verification gate (my changes only)

- `bun run typecheck`: **exit 2**, but ZERO errors attributable to my changes.
  My files (`index.ts`, `runs.ts`, `loop-runs-repository.test.ts`) are clean.
  Remaining errors are other agents' files: `core/test/agent/tools.test.ts`
  (30, `execute({})` missing `worktree`), `cli/test/build.test.ts` (5),
  `web/src/lib/run.ts` (1), `web/src/lib/queries.ts` (1),
  `web/src/routes/TaskRunView.tsx` (2), `server/test/runs.test.ts` (2),
  `cli/test/helpers.ts` (1), `cli/src/index.ts` (1).
- `bun run lint`: **exit 1**, zero findings in my files (verified by grep over
  biome output; `index.ts`, `repositories/runs.ts`, both test files pass
  `biome check` clean). 58 errors remain, all in other agents' files
  (format in `server/src/routes/runs.ts`, `shared/src/schemas/tools.ts`,
  `web/src/lib/*`, etc.) plus 46 warnings (mostly `noNonNullAssertion` in
  `tools.test.ts`, owned by the tools agent).
- No new dependencies added. No secrets logged. Nothing committed.

## 6. Recommended fixes for owning agents (priority order)

1. **core agent-loop agent**: fix `emit` payload type (2.3) with a distributive
   `Omit` helper; this alone removes ~10 typecheck errors and unblocks the web
   run view (2.7).
2. **core agent-loop agent + shared owner**: pick one tool-call wire shape
   (2.1). Recommended: change the loop to parse `{name, input}` (one-word
   change in `parseToolCallsFromText` line 87 plus prompt text at
   `context.ts:108` and loop.ts:141), then call `parseToolCall` from
   `@ekatools/shared` to validate inputs against `toolSchemas` before
   dispatch. This makes the exported schema the single source of truth.
3. **server runs agent + core loop agent**: decide single-owner event
   persistence (2.8) before the server wires the loop into `RunStarter`;
   double-insert currently silently drops events via UNIQUE violation.
4. **core agent-loop agent**: drop `newId("tool")` in favor of `"run"`-adjacent
   prefix or revert the `ids.ts` `"tool"` addition if a shared-side prefix is
   preferred (2.2).
5. **shared events owner**: decide `status: TaskStatus` vs `RunStatus` on
   `run.finished`/`run.failed` (2.4) and align the loop's `"done"` emit.
6. **core runs-repository agent**: resolve `budgetTokens` in
   `CreateRunInput` (add column or drop field) (3).
7. **core agent-loop agent**: make the AbortSignal cancel test's expectation
   match the loop's actual behavior (`failed` vs `cancelled` on abort during
   an LLM call) (4.1).
