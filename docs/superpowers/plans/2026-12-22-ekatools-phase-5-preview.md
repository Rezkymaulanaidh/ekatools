# Phase 5 — Live Preview (2026-12-22)

Source of truth: `plan.md` §20 (Live Preview), F-18/F-19/F-20/F-21, §25 Phase 5 scope. Branch: `main` at `9ea8dc3`.

## Scope (plan.md §25 Phase 5)

- Framework detection and command resolution.
- Port allocation, spawn, readiness, supervision, cleanup.
- Reverse proxy with WebSocket and path rewriting.
- Embedded preview UI, device presets, console panel.
- Preview from task worktree.
- Resource limits.

**Exit criterion:** a Vite fixture previews with working HMR inside the UI; a crashed server is reported with logs; stopping leaves no orphan process.

## Spec summary (plan.md §20)

- Detection: package.json `dev`/`start` scripts, framework defaults (Vite, Next, Astro, SvelteKit, Remix, Hono/Bun, static HTML). Stored per project, not re-inferred.
- Lifecycle: resolve command → allocate port (framework default, scan upward) → spawn (own process group) → readiness (poll 127.0.0.1:port every 500ms + log-line match, timeout 60s) → ready → supervise (restart on crash up to 3x) → stop on request or idle timeout (60 min).
- Logs: `.ekatools/previews/<taskId>/dev.log`, rotation at 5 MB.
- Stop: SIGTERM to group, 5s, SIGKILL. Orphan cleanup on boot; a preview never outlives ekatools.
- Proxy: `/preview/<previewId>/` prefix strip, WebSocket upgrade forwarded, cookies scoped, session token required, 127.0.0.1 only, X-Frame-Options/CSP frame-ancestors rewritten for embedding.
- Preview before approval: runs from the task worktree; dependency install is explicit (`eka preview install`).
- Limits: 1 preview per worktree, max 3 concurrent, memory warn 1.5 GB / stop 3 GB, no `.env.local` read unless opted in, preview output never sent to model providers.
- Errors: crash (exit code, signal, last 100 lines), build error parsing, port conflict with PID, blank-page console panel (injected console capture).

## Tasks

### Task 1 — Detection + preview manager (core)
- `packages/core/src/preview/detect.ts`: framework detection from package.json + fallbacks (per §20.1 table); returns command, framework id, default port.
- `packages/core/src/preview/manager.ts`: `PreviewManager` class — port allocation (scan from default), spawn (detached process group), readiness polling + log match (60s timeout), supervision (restart up to 3x on crash), stop (SIGTERM→5s→SIGKILL), idle timeout (60 min), log capture with 5 MB rotation, orphan cleanup on boot, limits (1 per worktree, max 3 concurrent, memory watch 1.5 GB warn / 3 GB stop).
- State in DB (reuse/extend schema if needed; check `previews` table existence first — migration only if missing).
- Tests: `packages/core/test/preview/detect.test.ts` (fixtures with package.json variants), `packages/core/test/preview/manager.test.ts` (stub server scripts: instant-exit crash, ready-after-delay, never-ready timeout, SIGTERM stop, orphan cleanup).

### Task 2 — Reverse proxy (server)
- `packages/server/src/preview/proxy.ts`: path prefix `/preview/<previewId>/` strip, WebSocket upgrade forwarding, cookie scoping, session-token auth (query param or cookie), header rewrite (X-Frame-Options / CSP frame-ancestors), 127.0.0.1 bind only.
- Register in `app.ts`. Tests in `packages/server/test/preview-proxy.test.ts`: prefix strip, auth required, WebSocket upgrade (with a stub WS server), header rewrite.

### Task 3 — Preview API + CLI (server + cli)
- Server routes (`packages/server/src/routes/previews.ts`): `POST /api/tasks/:id/preview/start` body `{command?, installFirst?}`, `POST /api/previews/:id/stop`, `GET /api/previews?taskId=`, `GET /api/previews/:id` (status, port, url, uptime), `GET /api/previews/:id/log` (plain text, last N lines), `GET /api/previews/:id/events` (SSE status changes).
- CLI: `eka preview start --task <id> [--install]`, `eka preview stop <previewId>`, `eka preview list`, `eka preview log <previewId> [--follow]`.
- Tests: routes with stub PreviewManager; CLI with stubbed fetch.

### Task 4 — Embedded preview UI (web)
- `packages/web/src/routes/TaskPreviewView.tsx` at `/p/:projectId/tasks/:taskId/preview`: iframe pointing at the proxy URL, device presets (mobile/tablet/desktop width toggles), status banner (starting/ready/crashed with logs), restart/stop buttons, open-in-new-tab.
- Console panel: injected-script capture of `console.error` + unhandled rejections from the iframe (postMessage to parent), grouped by file, clear button; blank-page prompt.
- Base/task-branch toggle wiring (per §20.4) — preview from worktree is the task branch; base preview reuses the same manager with a different worktree ref (base checkout) if feasible, else document the deviation.
- Pure helpers + tests in `packages/web/test/preview.test.ts` (device presets, log grouping, status coloring).

### Task 5 — Integration + exit-criterion demo (controller-owned with 1 sub-agent)
- Wire everything: worktree preview path (install deps explicit), resource limits enforcement, crash error surfacing (exit code, signal, last 100 lines), port conflict error with PID.
- Build a Vite fixture under `test-fixtures/vite-app/` (minimal Vite + HMR) and a demo script `scripts/demo-preview.sh` or a test that starts a preview against the fixture, asserts HMR ws upgrade + readiness + stop leaves no orphan.
- Tests: `packages/core/test/preview/fixture.test.ts` — end-to-end with the fixture.

## Constraints

- NO new dependencies (WebSocket forwarding via Bun's native server APIs; no `ws` package). TypeScript strict + `noUncheckedIndexedAccess`. Biome clean. TDD. Never log secrets. Arg arrays for spawn. 127.0.0.1 only.
- File ownership: Task 1 owns `core/src/preview/`, Task 2 owns `server/src/preview/`, Task 3 owns `server/src/routes/previews.ts` + cli preview commands + shared api schema additions, Task 4 owns web preview files, Task 5 owns `test-fixtures/` + `scripts/` + the fixture test. Controller owns commits and final verification.
