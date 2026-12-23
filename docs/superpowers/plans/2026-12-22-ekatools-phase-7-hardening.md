# Phase 7 — Hardening and Beta 0.1.0 (2026-12-22)

Source of truth: `plan.md` §23 (Testing & Quality), §24 (Documentation & Community), §25 Phase 7, §26 DoD. Branch: `main` at `5404447`.

## Scope (plan.md §25 Phase 7)

- Visualizations: task graph, module map, progress charts.
- Performance budgets and fixes.
- Security test suite and threat-model review.
- Docs complete, quickstart tested on a clean machine.
- Migrations from `0.0.x` dev builds.
- Beta release `0.1.0`.

**Exit:** Manual release checklist passes; all P0 acceptance criteria in Section 8 are demonstrated; three external users complete the quickstart unaided (tracked in `docs/release-checklist.md`).

## Tasks

### Task 1 — Visualizations (core + api + cli + web)
- Core: `packages/core/src/planning/module-map.ts` — repo scan (respecting ignore list: node_modules, dist, .ekatools, git) producing module nodes + import edges via regex import extraction; `moduleMapMermaid(nodes, edges)`; `progressSummary(tasks)` — counts by status, percent done, blocked/ready lists (§13.3/§15).
- Server: `GET /api/projects/:id/graph` → `{ tasks: { mermaid, progress }, modules: { mermaid, nodeCount, edgeCount } }` with `?kind=task|module|both` filter (F-16 "large graphs remain readable with filtering").
- CLI: `eka graph [--format mermaid|json] [--kind task|module|both]` — reads project `.ekatools/state.db` + worktree scan (F-16 example `eka graph tasks --format mermaid`).
- Web: `packages/web/src/routes/InsightsView.tsx` at `/p/:projectId/insights` — tabbed Mermaid diagrams (task graph with per-status nodes, module map), progress chart (bar + percent). Link from Layout/project nav.
- Tests: `packages/core/test/planning/module-map.test.ts`, `packages/core/test/planning/progress.test.ts`, `packages/server/test/graph.test.ts`, `packages/cli/test/graph.test.ts`, `packages/web/test/insights.test.ts` (pure helpers: mermaid escaping, progress math, tab helpers).

### Task 2 — Performance budgets + fixes
- `scripts/bench.ts`: benchmarks per §23.5 — CLI cold start `eka --version` (budget <150ms), server boot to `/api/health` (<800ms), event throughput 500 events/s, memory idle <120MB; JSON output + exit 1 when a budget is exceeded. Separate browser budgets (task list render, diff render) documented as covered by Playwright E2E later (deviation noted).
- Fixes for any exceeded budget; re-run bench to verify.
- Add `bun run bench` script in root package.json + CI bench job.
- Tests: `scripts/bench.test.ts` (budget evaluation pure helpers).

### Task 3 — Security test suite + threat model
- `packages/core/test/security/*.test.ts` covering §23.3 table: path traversal (`../../etc/passwd`) denied + logged, symlink escape denied, `rm -rf /`/`sudo`/`curl | sh` denied, secret in command output redacted before storage, secret in exported file export blocked, prompt injection in repo file treated as data with warning.
- `packages/server/test/security.test.ts`: CSRF without token → 403, non-loopback origin refused, preview path without token → 401, malicious `package.json` script → preview requires confirmation + command shown.
- `docs/security.md`: threat model, policy, secret handling, limitations (plain about adapter isolation).
- Tests are the suite itself.

### Task 4 — Docs complete
- Write `docs/quickstart.md`, `docs/concepts.md`, `docs/cli.md`, `docs/api.md`, `docs/agents.md`, `docs/deploy.md`, `docs/security.md` (Task 3), `docs/license-faq.md`, `docs/troubleshooting.md`.
- `scripts/verify-docs.ts` — extracts fenced bash commands with `eka` and runs safe ones against a temp fixture; docs commands are tested in CI (§24.2).
- Rewrite `README.md` (what it is, 60-second demo, install, first project, license).
- Tests: `scripts/verify-docs.test.ts` (extraction logic).

### Task 5 — Migrations from 0.0.x + release
- `packages/core/test/db/legacy-migration.test.ts`: DB at schema version 0.0.x/1 migrates to latest with data preserved; new DB gets every table; `deployments.rollback_of` column exists (§21.5 rollback records new row — add migration if missing).
- `docs/release-checklist.md`: §23.6 checklist with evidence per item; §26 DoD P0 acceptance table (F-01..F-29) with command/test proving each; "three external users" marked pending.
- `CHANGELOG.md` 0.1.0 entry; bump versions if not 0.1.0; release notes section in CHANGELOG (§24.4: demo gif reference, changelog plain language, migration notes, known limitations).
- Add `.github/workflows/release.yml` building binaries + checksums (§23.4).

## Constraints

- NO new dependencies. TypeScript strict + `noUncheckedIndexedAccess`. Biome clean. TDD. Never log secrets. Arg arrays for spawn.
- File ownership: Task 1 core planning + server routes/graph.ts + cli graph cmd + web InsightsView; Task 2 scripts/bench.ts + package.json bench script; Task 3 security tests + docs/security.md; Task 4 docs/* + scripts/verify-docs.ts + README; Task 5 legacy migration test + release checklist + CHANGELOG + workflows/release.yml.
- Controller: final gates + commit + push; then audit the whole repo with codebase-memory MCP + relevant skills (no sub-agents in the audit phase).
