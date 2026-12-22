# Phase 6 — Deploy Engine (2026-12-22)

Source of truth: `plan.md` §21 (Deploy Engine), F-22/F-23/F-24, §25 Phase 6 scope. Branch: `main` at `974252f`.

## Scope (plan.md §25 Phase 6)

- Vercel adapter end-to-end, then Netlify.
- Preflight validation, confirmation screen, streaming logs.
- Env var storage, encryption, masking, redaction.
- Deployment records and history.
- Cloudflare Pages adapter.

**Exit criterion:** a fixture app deploys to each provider from the UI and CLI; a failed build leaves no deployment and keeps logs; no secret appears in stored logs.

## Spec summary (plan.md §21)

- Providers (§21.1): Vercel `vercel deploy --prod --yes --token $VERCEL_TOKEN`; Netlify `netlify deploy --prod --dir <out> --site <id>`; Cloudflare `wrangler pages deploy <out> --project-name <name>`. Shell out to the official CLI when installed; HTTP API only for status queries. Do not reimplement build pipelines.
- Preflight (§21.2): token present and valid; target branch + commit SHA shown; build command and output dir detected (overridable); required env vars exist; warn on dirty tree / unapproved task branches. One confirmation screen.
- Build and upload (§21.3): build in project root (or configured subdir), stream logs to UI + `.ekatools/deployments/<id>.log`; on build failure nothing is uploaded, log kept, deployment `failed`; store provider deployment id for status polling and rollback.
- Env vars (§21.4): encrypted at rest with a key derived from a machine-local secret (`~/.config/ekatools/key`); injected into the deploy process env, never written plaintext; masked in logs, redaction pass on every line before storage; scoped by provider and environment; `.env.example` generated from the key list.
- Records and rollback (§21.5): `deployments` rows (already in migration 1) capture provider, branch, SHA, url, status, log path; timeline in UI; rollback via provider API promoting a prior deployment, recorded with `rollback_of`. ekatools never deletes a deployment.
- Failure modes (§21.6): invalid token, missing env var, build failure, upload failure, domain conflict, 15 min timeout.
- Safety (§21.7): explicit confirmation every time (`--yes` for CI prints the target first); production deploys labeled and never triggered by an agent; tokens never passed to agent child processes; deploy logs scanned for secrets before writing.

## Tasks

### Task 1 — Secrets + env var store (core)
- `packages/core/src/deploy/secrets.ts`: machine key load/create at `~/.config/ekatools/key` (32 random bytes hex, mode 0600), AES-256-GCM encrypt/decrypt (`node:crypto`), `maskValue(value)`, `redactDeployLog(text, secrets: string[])`.
- `packages/core/src/deploy/env-store.ts`: CRUD over `env_vars` (set/list/get/delete, scope by provider + environment), values encrypted via secrets.ts, `generateEnvExample(projectId)`.
- Repository `packages/core/src/db/repositories/deployments.ts` if missing (check `repositories/` first).
- Tests: `packages/core/test/deploy/secrets.test.ts`, `env-store.test.ts` (round-trip, key file perms, mask, redact, scope filtering, delete removes from next lookup).

### Task 2 — Provider adapters + process engine (core)
- `packages/core/src/deploy/providers.ts`: provider specs (id, label, cli binary, version args, build command detection, output dir defaults, token env key, required extra config e.g. netlify site id / cloudflare account id), `detectProviderCli`, token presence/validation (CLI `whoami`-style or HTTP API when token + fetchImpl injected).
- `packages/core/src/deploy/engine.ts`: `DeployEngine` with injectable `spawn`/`fetchImpl`/clock/logHome:
  - preflight(input) → `PreflightResult` (token status, branch, sha, build command, output dir, missing env keys, dirty tree warning, provider cli availability).
  - deploy(input, emit) → runs build (spawn, stream lines through redaction into log file + emit), on failure status `failed` with log path and NO upload; on success runs the provider CLI upload command (arg arrays only), parses URL from output, records `ready` + url + provider id, timeout 15 min → `cancelled`.
  - status(deploymentId) via provider HTTP API when fetchImpl provided, else stored row.
  - rollback(deploymentId) (P1) via provider API, inserts a new row.
- Tests: `packages/core/test/deploy/engine.test.ts` with stub CLI shell scripts (success prints URL, build failure exits 1, upload failure exits 1, timeout with injected short timeout), assert: failed build leaves status failed + log exists + no URL, secret redacted from stored log, arg arrays, dirty tree warning, missing env key listed.

### Task 3 — Deploy API + SSE (server)
- `packages/server/src/routes/deployments.ts`: `POST /api/projects/:id/deployments` body `{provider, environment?, branch?, commitSha?, buildCommand?, outputDir?, confirm: true}` → preflight-then-start (409 CONFIRMATION_REQUIRED without `confirm`), returns deployment dto; `GET /api/deployments?projectId=`, `GET /api/deployments/:id`, `GET /api/deployments/:id/log`, `GET /api/deployments/:id/events` (SSE), `POST /api/deployments/:id/cancel`, `POST /api/deployments/:id/rollback`, plus `GET /api/projects/:id/deploy/preflight?provider=` and env var routes (`GET/PUT/DELETE /api/projects/:id/env-vars`).
- Injectable `DeployEngineLike` in `RouteContext` (same pattern as `PreviewManagerLike`); default is constructed in `packages/server/src/index.ts` calling the real core engine. Registry of active deploys for cancel (AbortSignal), reuse of run-style SSE.
- Shared schemas in `packages/shared/src/schemas/api.ts` (deployment dto, preflight dto, env var dto, requests).
- Tests: `packages/server/test/deployments.test.ts` with stub engine: confirmation required, start 201, list/get/log/SSE, cancel, rollback, env var masking (value never in response), auth/CSRF.

### Task 4 — Deploy CLI (cli)
- `eka deploy --provider <vercel|netlify|cloudflare> [--env production] [--yes] [--json] [--build-cmd] [--out-dir]`: calls preflight, prints the confirmation screen (plan.md §21.2 format) and requires interactive confirmation unless `--yes` (which prints the target first), then starts and follows SSE logs, final line with URL or failure + log path.
- `eka deploy list [--project] [--json]`, `eka deploy status <id>`, `eka deploy log <id> [--follow]`, `eka deploy rollback <id>` (confirmed), `eka deploy cancel <id>`.
- `eka env set <KEY> <VALUE> --provider <p> --scope <env>`, `eka env list`, `eka env unset <KEY>` (masked output only).
- ApiClient methods + tests `packages/cli/test/deploy.test.ts` with stubbed fetchImpl (confirmation screen content, --yes prints target, masked env list, failure prints log path).

### Task 5 — Deploy UI (web)
- `packages/web/src/routes/DeployView.tsx` at `/p/:projectId/deploy`: provider picker, preflight summary card (branch, commit, env, build command → output dir, domain), confirmation checkbox + Deploy button (production labeled), streaming log panel, deployment timeline/history with status badges + live URL link + rollback button (confirm dialog), env vars table (masked values, add/edit/delete).
- `packages/web/src/lib/deploy.ts` pure helpers + `packages/web/test/deploy.test.ts`: `deploymentStatusStyle`, `formatDeployDuration`, `maskEnvValue`, `groupLogLines` (by phase: preflight/build/upload), `parseDeployUrl`.
- Query hooks in `lib/queries.ts`; routing in `app.tsx`; link from project header.

### Task 6 — Fixture app + exit-criterion demo (controller + 1 sub-agent)
- `test-fixtures/deploy-app/`: minimal static/Bun app with a build script and a fake provider CLI (`bin/vercel`, `bin/netlify`, `bin/wrangler` shell scripts that print a URL, or fail when `FAIL_BUILD=1`) so the end-to-end deploy can be demonstrated offline without real tokens.
- `packages/core/test/deploy/fixture.test.ts` (or an integration test in server) that runs preflight → confirm → deploy via the stub CLIs for all three providers, asserts URL recorded, and a failed build case leaves no URL and keeps the log, and no secret appears in the stored log.
- `scripts/demo-deploy.sh`: human demo using the fixture, PASS/FAIL.

## Constraints

- NO new dependencies (encryption via `node:crypto`, SQLite via existing Kysely). TypeScript strict + `noUncheckedIndexedAccess`. Biome clean. TDD. Arg arrays for every spawn, never shell interpolation. 127.0.0.1 only. Never log secrets.
- Agents can never trigger a production deploy: the deploy start route is human-only (no agent tool exposes it).
- File ownership: Task 1 `core/src/deploy/secrets.ts`, `env-store.ts`, `core/src/db/repositories/deployments.ts`; Task 2 `core/src/deploy/providers.ts`, `engine.ts`; Task 3 `server/src/routes/deployments.ts` + shared api schemas + `server/src/index.ts` wiring; Task 4 `cli/src/commands/deploy.ts`, `cli/src/commands/env.ts`, `cli/src/lib/api.ts`; Task 5 web deploy files; Task 6 fixture + demo script. Controller owns `packages/core/src/index.ts` export lines, commits and final verification.
