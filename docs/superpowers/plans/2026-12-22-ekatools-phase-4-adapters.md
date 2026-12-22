# Phase 4 — External Agent Adapters (2026-12-22)

Source of truth: `plan.md` §18.3 (external agent adapters), §18.4 (agent selection UX), §18.5 (normalized event schema), §25 Phase 4 scope. Branch: `main` at `6d94f82`.

## Scope (plan.md §25 Phase 4)

- Adapter interface, detection, version probing.
- OpenCode and Claude Code adapters with event normalization.
- Cancellation and process-group handling.
- Adapter UI: availability, version, isolation warning.
- Stub-binary test suite.

**Exit criterion:** the same fixture task succeeds through both adapters; cancel stops the process within 2 seconds; a missing binary produces an actionable error.

## Spec summary (plan.md §18.3)

| Adapter | Binary | Invocation | Output |
|---|---|---|---|
| `opencode` | `opencode` | `opencode run "<prompt>"` in worktree | plain text stream, structured events when available |
| `claude-code` | `claude` | `claude -p "<prompt>" --output-format stream-json --verbose` | JSON lines |
| `cursor` | `cursor-agent` | `cursor-agent -p "<prompt>" --output-format stream-json` | JSON lines |
| `aider` | `aider` | `aider --message "<prompt>" --yes --no-auto-commits` | text stream |

Contract:

- cwd = task worktree, never the main checkout.
- Env filtered: model keys removed unless the adapter needs them; `EKA_*` injected for tracing.
- stdin closed; process must not wait for input.
- stdout and stderr read concurrently (no pipe deadlocks).
- Cancel: SIGTERM to the process group, then SIGKILL after 5 seconds (plan §18.3; exit criterion requires the process to stop within 2 seconds of cancel — implement SIGTERM immediately, escalate to SIGKILL at 5s; the run status must flip to `cancelled` as soon as SIGTERM is sent).
- Success: exit 0 + non-empty diff; exit 0 + no diff = `no_changes`.
- Adapter does not commit; orchestrator commits after exit.
- Native output preserved in `runs/<id>/agent.log`.
- Missing binary → actionable error (`ADAPTER_NOT_FOUND` with install hint).
- Unsupported version → `unsupported_version` with detected version.
- UI shows isolation warning before the first adapter run and requires acknowledgment.

## Tasks

### Task 1 — Adapter interface + detection (core)
- `packages/core/src/adapters/types.ts`: `AgentAdapter` interface: `id`, `binary`, `detect()` → `{ available, version, flags }`, `run(input)` → normalized events + exit.
- `packages/core/src/adapters/detect.ts`: binary lookup (PATH probe via `Bun.which`), version probing (`--version`), flag verification, `ADAPTER_NOT_FOUND` / `unsupported_version` errors.
- Tests with a stub binary (shell script fixture) in `packages/core/test/adapters/detect.test.ts`.

### Task 2 — OpenCode + Claude Code adapters (core)
- `packages/core/src/adapters/opencode.ts`, `claude-code.ts`: spawn with arg arrays (never shell-interpolate), stdin closed, stdout/stderr concurrent reads, normalize to RunEvent (`agent.message`, `command.output`, `run.finished`/`run.failed`).
- Process-group spawn (detached), cancel = SIGTERM → SIGKILL after 5s.
- `agent.log` capture under the run's log dir.
- Tests with stub binaries emitting canned output; cancel test asserts process death < 2s.

### Task 3 — Orchestrator integration (core + server)
- `packages/core/src/adapters/runner.ts`: run adapter for a task (worktree from `startTaskWorktree`), persist run + events through the existing runs repository, commit on success (exit 0 + diff), `no_changes` handling, budget hooks.
- Wire `agent` field: `builtin` (default) or adapter id; per-task override stored on the run row.
- Tests: fixture repo + stub adapter binary end-to-end (success, no_changes, cancel, missing binary).

### Task 4 — API + CLI surfaces (server + cli)
- Server: expose adapter availability (`GET /api/adapters` → id, available, version, install hint), accept `agent` in `POST /api/tasks/:id/run` (already in schema), isolation acknowledgment flag (`POST /api/projects/:id/adapter-ack` or project config field).
- CLI: `eka adapters` (list with availability/version), `eka build --agent opencode` passes through, `eka doctor` extended with adapter checks.
- Tests: routes with stub RunStarter; CLI with stubbed fetch.

### Task 5 — Web UI (web)
- Agent selection in the run dialog (available adapters with version, unavailable greyed with install hint).
- Isolation warning modal before first adapter run (ack stored per project).
- Run view already renders normalized events (Phase 3) — verify adapter events render.
- Tests: pure helpers (selection filtering, warning visibility).

## Constraints

- NO new dependencies. Bun only (`Bun.spawn`, arg arrays). TypeScript strict + `noUncheckedIndexedAccess`. Biome clean. TDD. Never log secrets.
- Do not touch files outside your task scope; controller owns commits and final verification.

## Verification gate (per task)

`bun --bun vitest run <touched packages>` green, `bun run typecheck` exit 0, `bun run lint` 0 errors. Controller re-runs the full gate + build before committing.
