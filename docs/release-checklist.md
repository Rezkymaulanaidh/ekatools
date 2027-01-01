# Release checklist (0.8.0 prerelease, 0.7.0 prerelease, 0.6.0 prerelease, 0.5.0 prerelease, and 0.4.x/0.3.1 history)

Evidence for plan.md §23.6 (manual release checklist) and §26 (Definition of
Done). Every row either names the command, test file, or doc link that proves
it, or is marked **PENDING** with the reason. Re-run the listed commands from
the repo root before tagging any release.

**Status (2027-01-01 UTC):** `0.8.0` is a **pre-release** published on
2027-01-01 at
https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.8.0 by release
workflow run `53061506323` (9 assets; tag `v0.8.0` points to `e093869`). It is
the verification-flow release: verification profiles with post-run checks and
bounded auto-repair, definition-of-done and acceptance evidence, task
locks/WIP limits and a merge queue, monorepo affected-package awareness,
planning traceability/variants/imports/ADRs, richer diff review with saved
inline comments, GitHub issue/PR helpers, git safety tools, and checkpoints.
Version manifests/constants are `0.8.0`; the full local automated gate and
binary smoke passed on 2027-01-01 (evidence below), the release workflow
verify job plus all four platform builds and publication passed, and main CI
run `53061359283` at `e093869` passed all jobs, including the native `macOS
smoke` job. Manual browser/live-provider/real-machine checks remain deferred
to `v1.0`.

## 0.8.0 (prerelease) — automated gates

| Check | Evidence | Status |
|---|---|---|
| Version consistency | root `package.json` + `packages/*/package.json` + `packages/shared/src/constants.ts` | PASS (2027-01-01): all seven declarations are `0.8.0` |
| Lint (Biome) | `bun run lint` | PASS (2027-01-01, 0.8.0): 545 files checked, 0 errors, 37 warnings, 2 infos (known schema-version info and existing non-null warnings) |
| Typecheck (strict, `noUncheckedIndexedAccess`) | `bun run typecheck` | PASS (2027-01-01, 0.8.0): `tsc --noEmit` exit 0 (53.24s) |
| Test suite | `bun run test`; `bun run test:e2e` | PASS (2027-01-01, 0.8.0): 214 files passed / 1 skipped (215 total), 1710 tests passed / 2 skipped (1712 total), 238.90s (240.75s wall); `test:e2e` 1 file / 1 test (13.51s). Coverage: statements 87.77%, branches 74.38%, functions 89.72%, lines 90.53%. Default run needs no Docker, network, or live providers |
| Web production build | `bun run build:web` | PASS (2027-01-01, 0.8.0): Vite built 1627 modules in 41.41s; `dist/assets/index-WIaKYtYz.js` (937.93 kB, gzip 290.43 kB) and `dist/assets/index-C-zbB6mA.css` (43.09 kB, gzip 8.62 kB); known chunk-size warnings only |
| Docs commands | `bun scripts/verify-docs.ts` | PASS (2027-01-01, 0.8.0): 73 eka commands in 18 files |
| Binary build + smoke | `bun run build:web`; `bun run build:binary`; `bash scripts/smoke-binary.sh ./dist/eka` | PASS (2027-01-01, 0.8.0): built `dist/eka` 161.00 MB; binary reports `Binary version: 0.8.0`, serves embedded web UI at `/` with asset `/assets/index-WIaKYtYz.js` |
| Release binaries | `.github/workflows/release.yml` (tag push `v0.8.0`) | PASS (2027-01-01, 0.8.0 prerelease): `v0.8.0` prerelease published by run `53061506323` with 9 assets; verify job passed (tag match, lint, typecheck, full tests, e2e, docs), all four platform builds and Linux x64 smoke test passed, tag `v0.8.0` points to `e093869`; https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.8.0 |
| macOS CI smoke | `.github/workflows/ci.yml` `macos-smoke` job (`macos-latest`, build + `scripts/smoke-binary.sh ./dist/eka`) | PASS (2027-01-01, 0.8.0): main CI run `53061359283` at `e093869` passed all jobs; `macOS smoke` built web + native binary and smoke-tested it in 26s |
| Verification-flow and regression suites | targeted suites included in the full test suite: `verification`, `post-run-verification`, `workspace/execution`, `monorepo`, `planning/upgrades`, `review`, `review-comments`, `github`, `git-safety`, `task-rerun`, `project-config`, `contracts`, CLI `verify`/`queue`/`packages`/`plan-upgrades`/`review-upgrades`/`git-safety`/`github`, web `review`, plus `migrations`/`legacy-migration`/`db-migrate`/`doctor` | PASS (2027-01-01, 0.8.0): included in the 1710 passed tests, including migration 13 schema/config compatibility and updated legacy fixtures |
| AI Scan re-run | GitHub Security → Code scanning → AI Scan → Start scan | **PENDING** — not run for 0.8.0 |
| Manual/live checks | real provider verification/auto-repair run, live GitHub `gh` calls, real browser review walkthrough, real Docker, real-machine checks | **PENDING** — manual tests deferred to `v1.0`; unit/integration coverage passed |

**Status (2026-12-31 UTC):** `0.7.0` is a **pre-release** published on
2026-12-31 at
https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.7.0 by release
workflow run `52876301675` (9 assets; tag `v0.7.0` points to `dd08039`). It is
the reliability and trust release: backed-up SQLite migrations and `eka db
migrate`, OS keychain provider secrets with `.env.local` fallback, `eka
doctor` database/permissions checks and safe `--fix`, local redacted `eka
diagnostics`, `eka upgrade` via `install.sh`, documented contracts with
snapshot tests, a native macOS CI smoke job, and `docs/wsl.md`. Version
manifests/constants are `0.7.0`; the full local automated gate and binary
smoke passed, the release workflow verify job plus all four platform builds
and publication passed, and the main CI run `52876295972` including the
native `macOS smoke` job passed. Manual browser/live-provider/real-machine
checks remain deferred to `v1.0`.

## 0.7.0 (prerelease) — automated gates

| Check | Evidence | Status |
|---|---|---|
| Version consistency | root `package.json` + `packages/*/package.json` + `packages/shared/src/constants.ts` | PASS (2026-12-31): all seven declarations are `0.7.0` |
| Lint (Biome) | `bun run lint` | PASS (2026-12-31, 0.7.0): 508 files checked, 0 errors, 36 warnings, 2 infos |
| Typecheck (strict, `noUncheckedIndexedAccess`) | `bun run typecheck` | PASS (2026-12-31, 0.7.0): `tsc --noEmit` exit 0 |
| Test suite | `bun run test`; `bun run test:e2e` | PASS (2026-12-31, 0.7.0): 197 files passed / 1 skipped (198 total), 1627 tests passed / 2 skipped (1629 total), 210.83s; `test:e2e` 1 file / 1 test (7.61s). Coverage: statements 88.25%, branches 75.46%, functions 89.01%, lines 90.88%. Default run needs no Docker, network, or live providers |
| Web production build | `bun run build:web` | PASS (2026-12-31, 0.7.0): Vite built 1627 modules in 28.77s; `dist/assets/index-NSVxUuck.js` (927.41 kB, gzip 287.68 kB) and `dist/assets/index-Dw4V24aC.css` (42.64 kB, gzip 8.53 kB); known chunk-size warnings only |
| Docs commands | `bun scripts/verify-docs.ts` | PASS (2026-12-31, 0.7.0): 57 eka commands in 18 files |
| Binary build + smoke | `bun run build:web`; `bun run build:binary`; `bash scripts/smoke-binary.sh ./dist/eka` | PASS (2026-12-31, 0.7.0): built `dist/eka` 160.81 MB; binary reports `Binary version: 0.7.0`, serves embedded web UI at `/` with asset `/assets/index-NSVxUuck.js` |
| Release binaries | `.github/workflows/release.yml` (tag push `v0.7.0`) | PASS (2026-12-31, 0.7.0 prerelease): `v0.7.0` prerelease published by run `52876301675` with 9 assets; verify job passed (tag match, lint, typecheck, full tests, e2e, docs), all four platform builds and Linux x64 smoke test passed, tag `v0.7.0` points to `dd08039`; https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.7.0 |
| macOS CI smoke | `.github/workflows/ci.yml` `macos-smoke` job (`macos-latest`, build + `scripts/smoke-binary.sh ./dist/eka`) | PASS (2026-12-31, 0.7.0): main CI run `52876295972` job `macOS smoke` succeeded (native build + smoke script); not executed locally |
| Keychain/migration/doctor/diagnostics/upgrade tests | targeted suites included in the full test suite: `legacy-migration`, `db-migrate`, keychain/secrets, `doctor`, `diagnostics`, `upgrade`, `contracts` | PASS (2026-12-31, 0.7.0): included in the 1627 passed tests and contract snapshot tests |
| AI Scan re-run | GitHub Security → Code scanning → AI Scan → Start scan | **PENDING** — not run for 0.7.0 |
| Manual/live checks | real keychain, real clean machine, live provider, real Docker, live install/upgrade, WSL and macOS manual run | **PENDING** — manual tests deferred to `v1.0` |

**Status (2026-12-31 UTC):** `0.6.0` is a **pre-release** published on
2026-12-31 at
https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.6.0 by release
workflow run `52867763844` (9 assets; tag `v0.6.0` points to `fb2c07a`). The
release commit is rebased onto `origin/main` at `b4a4f6a` (dependabot patch
group PR #13) and the full gate was rerun after `bun install --frozen-lockfile`.
It repairs MCP setup with a safe installer for OpenCode, Claude Code, Codex, and
Cursor; adds opt-in private-LAN studio access with read-only Settings status;
and delivers module-map export/truncation warnings, monorepo multi-app
previews, and a user-level plugin API for adapters and deploy providers.
Version manifests/constants are bumped to `0.6.0`, documentation is updated,
and the full local automated verification gate plus local smoke checks passed
on 2026-12-31 after the rebase (evidence below). The release workflow verify
job plus all four platform builds and publication passed. Manual
browser/live-provider/real-LAN-phone checks remain deferred to `v1.0`.

## 0.6.0 (prerelease) — automated gates

| Check | Evidence | Status |
|---|---|---|
| Version consistency | root `package.json` + `packages/*/package.json` + `packages/shared/src/constants.ts` | PASS (2026-12-31): all seven declarations are `0.6.0` |
| Lint (Biome) | `bun run lint` | PASS (2026-12-31, 0.6.0): 497 files checked, 0 errors, 36 warnings, 2 infos |
| Typecheck (strict, `noUncheckedIndexedAccess`) | `bun run typecheck` | PASS (2026-12-31, 0.6.0): `tsc --noEmit` exit 0 |
| Test suite | `bun run test`; `bun run test:e2e` | PASS (2026-12-31, 0.6.0): 190 files passed / 1 skipped (191 total), 1564 tests passed / 2 skipped (1566 total), 163.93s; `test:e2e` 1 file / 1 test (5.52s). Coverage: statements 88.99%, branches 75.91%, functions 89.96%, lines 91.52%. Default run needs no Docker, network, or live providers |
| Web production build | `bun run build:web` | PASS (2026-12-31, 0.6.0): Vite v6.4.6 built 1627 modules in 28.89s; `dist/assets/index-B2qaEVog.js` (927.13 kB, gzip 287.58 kB) and `dist/assets/index-Dw4V24aC.css` (42.64 kB, gzip 8.53 kB); known Rollup/chunk-size warnings only |
| CLI E2E | `bun run test:e2e` | PASS (2026-12-31, 0.6.0): 1 file / 1 test (5.52s) |
| Docs commands | `bun scripts/verify-docs.ts` | PASS (2026-12-31, 0.6.0): 49 eka commands in 16 files |
| Release binaries | `.github/workflows/release.yml` (tag push `v0.6.0`) | PASS (2026-12-31, 0.6.0 prerelease): `v0.6.0` prerelease published by run `52867763844` with 9 assets; verify job passed (tag match, lint, typecheck, full tests, e2e, docs), all four platform builds and Linux x64 smoke test passed, tag `v0.6.0` points to `fb2c07a`; https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.6.0 |
| Installer script | `scripts/install.test.ts` included in full test suite | PASS at test level (2026-12-31, 0.6.0): included in the full suite run; live install of 0.6.0 not run (manual checks deferred to `v1.0`) |
| AI Scan re-run | GitHub Security → Code scanning → AI Scan → Start scan | **PENDING** — not run for 0.6.0; GitHub AI Scan monthly quota may still apply |

## 0.6.0 — local smoke and manual/live checks

| Check | Evidence | Status |
|---|---|---|
| MCP installer dry-run + real install + stdio handshake | Temp-HOME smoke on 2026-12-30 | PASS (2026-12-30): `--dry-run --harness all` wrote no config files; real OpenCode global install wrote V2 `mcp.servers.ekatools` with target `--workspace`/`--project`/`--read-only`; project-scope `--harness all` from a differing cwd wrote only `opencode.json`, `.mcp.json`, `.codex/config.toml`, `.cursor/mcp.json` inside the target workspace; stdio `initialize` reported version `0.6.0`, read-only `tools/list` exposed `list_projects` and omitted `run_task`, stderr was empty. No real tokens were logged |
| LAN security unit/matrix checks | `bun --bun vitest run packages/shared/test/host.test.ts packages/server/test/network.test.ts packages/cli/test/open-host.test.ts packages/web/test/network-ui.test.ts` | PASS (2026-12-30, 0.6.0): 4 files / 29 tests passed; also included in the full suite |
| Plugin compiled-binary smoke | `/tmp/opencode/eka-plugin-smoke` built via `bun run build:binary -- --outfile ...` (2026-12-30) | PASS (2026-12-30): external `.mjs` plugin via `EKA_CONFIG_DIR` + `plugins.json`; `plugins validate --json` valid, `plugins list --json` listed it, `doctor --json` reported `plugins` check ok (`Loaded 1 plugin(s): binary-plugin@3.0.0 (deploy:binary-deploy)`) |
| Manual MCP harness smoke (real OpenCode/Claude Code/Codex/Cursor) | Manual run with each installed harness | **PENDING** — manual tests deferred per user; local stdio handshake passed |
| Real phone on same Wi-Fi/hotspot (private LAN) | Manual run with `eka open --host lan` | **PENDING** — manual tests deferred per user; unit/matrix tests passed |
| Manual browser walkthrough of Web access status, module-map export/truncation, monorepo preview selector, plugin UI surfaces | Manual run in desktop browser | **PENDING** — manual tests deferred per user |
| Live provider planning/task/deploy/rollback and Docker sandbox | Manual run with provider keys / `EKA_DOCKER_TESTS=1` | **PENDING** — manual tests deferred per user |

**Status (2026-12-30 UTC):** `0.5.0` is a **pre-release** published on
2026-12-30 at
https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.5.0 by release
workflow run `52760471997` (9 assets; tag `v0.5.0` points to `3dea6aa`). It
delivers a visual `DESIGN.md` token preview, guided custom planning chat and
editable prompt draft, canonical Markdown and adaptive long-form PRDs with
compact Plan/Board digests, and the `eka mcp` stdio server for external
harnesses. Version manifests/constants are bumped, documentation is updated,
the full local automated verification gate passed on 2026-12-30, and the
release workflow verify job plus all four platform builds passed (evidence
below). Cursor auto mode is deferred to a later release. Manual
browser/live-provider/MCP-client checks remain deferred to `v1.0`.

## 0.5.0 — automated gates

| Check | Evidence | Status |
|---|---|---|
| Version consistency | root `package.json` + `packages/*/package.json` + `packages/shared/src/constants.ts` | PASS (2026-12-30): all seven declarations are `0.5.0` |
| Lint (Biome) | `bun run lint` | PASS (2026-12-30, 0.5.0): 465 files checked, 0 errors, 35 warnings, 1 info |
| Typecheck (strict, `noUncheckedIndexedAccess`) | `bun run typecheck` | PASS (2026-12-30, 0.5.0): `tsc --noEmit` exit 0 |
| Test suite | `bun run test`; `bun run test:e2e` | PASS (2026-12-30, 0.5.0): 176 files passed / 1 skipped (177 total), 1450 tests passed / 2 skipped (1452 total), 139.74s; `test:e2e` 1 file / 1 test (6.50s). Coverage: lines 91.39%, statements 89.02%, functions 89.54%, branches 75.56%. Default run needs no Docker, network, or live providers |
| Web production build | `bun run build:web` | PASS (2026-12-30, 0.5.0): Vite v6.4.6 built 1621 modules in 30.24s; `dist/assets/index-CsQaFJJM.js` (915.75 kB, gzip 284.48 kB) and `dist/assets/index-C_UuBPvx.css` (42.43 kB, gzip 8.49 kB); known Rollup annotation/chunk-size warnings only |
| CLI E2E | `bun run test:e2e` | PASS (2026-12-30, 0.5.0): 1 file / 1 test (6.50s) |
| Docs commands | `bun scripts/verify-docs.ts` | PASS (2026-12-30, 0.5.0): 43 eka commands in 15 files |
| Release binaries | `.github/workflows/release.yml` (tag push `v0.5.0`) | PASS (2026-12-30, 0.5.0 prerelease): `v0.5.0` prerelease published by run `52760471997` with 9 assets; verify job passed (tag match, lint, typecheck, full tests, e2e, docs), all four platform builds and Linux x64 smoke test passed, tag `v0.5.0` points to `3dea6aa`; https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.5.0 |
| Installer script | `scripts/install.test.ts` included in full test suite | PASS at test level (2026-12-30, 0.5.0): included in the full suite run; live install of 0.5.0 deferred to `v1.0` |
| AI Scan re-run | GitHub Security → Code scanning → AI Scan → Start scan | **PENDING** — GitHub AI Scan monthly quota; retry from Security UI next month |

## 0.5.0 — manual and live-provider checks

| Check | Evidence | Status |
|---|---|---|
| Manual browser walkthrough of visual `DESIGN.md` preview, guided planning chat/draft prompt, Plan/Board PRD digest, full PRD viewer/editor, and Markdown export | Manual run in desktop browser | **PENDING** — manual browser smoke deferred to `v1.0` |
| Live provider planning (auto and guided custom prompt, including long-form) and task run smoke | Manual run with provider keys | **PENDING** — manual live-provider smoke deferred to `v1.0` |
| MCP client harness smoke (Cursor/Claude Code/Codex/OpenCode handshake, inspect calls, read-only denial) | Manual run with an MCP client | **PENDING** — manual harness smoke deferred to `v1.0` |

**Status (2026-12-30 UTC):** `0.4.4` release preparation is complete with
project categories/tags, optional `DESIGN.md`, live browser-tab screen, failed
task rerun, expanded read-only chat tools, collapsible sidebar, command palette,
and UI improvements. Version manifests/constants are bumped, documentation is
updated, and the full local automated verification gate passed on 2026-12-29
(evidence below). It was published as a **prerelease** on 2026-12-30 at
https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.4.4 by release
workflow run `52663952240` (9 assets; tag `v0.4.4` points to `fd9d559`). Manual
browser/live-provider checks remain deferred to `v1.0`.

## 0.4.4 (prerelease) — automated gates

| Check | Evidence | Status |
|---|---|---|
| Version consistency | root `package.json` + `packages/*/package.json` + `packages/shared/src/constants.ts` | PASS (2026-12-29): all seven declarations are `0.4.4`; no `0.4.3` declarations remain |
| Lint (Biome) | `bun run lint` | PASS (2026-12-29, 0.4.4): 445 files checked, 0 errors, 17 pre-existing warnings, 1 pre-existing info |
| Typecheck (strict, `noUncheckedIndexedAccess`) | `bun run typecheck` | PASS (2026-12-29, 0.4.4): `tsc --noEmit` exit 0 |
| Test suite | `bun run test`; `bun run test:e2e` | PASS (2026-12-29, 0.4.4): 168 files passed / 1 skipped (169 total), 1414 tests passed / 2 skipped (1416 total); `test:e2e` 1 file / 1 test (19.27s). Coverage: lines 91.16%, statements 88.81%, functions 89.21%, branches 75.40%. Default run needs no Docker, network, or live providers |
| Web production build | `bun run build:web` | PASS (2026-12-29, 0.4.4): Vite v6.4.6 built 1616 modules in 1m 32s; `dist/assets/index-06M4Bw3j.js` (898.72 kB, gzip 279.46 kB) and `dist/assets/index-DxjZjcV4.css` (41.96 kB, gzip 8.39 kB); known Rollup annotation/chunk-size warnings only |
| CLI E2E | `bun run test:e2e` | PASS (2026-12-29, 0.4.4): 1 file / 1 test (19.27s) |
| Docs commands | `bun scripts/verify-docs.ts` | PASS (2026-12-29, 0.4.4): 43 eka commands in 15 files |
| Release binaries | `.github/workflows/release.yml` (tag push `v0.4.4`) | PASS (2026-12-30, 0.4.4 prerelease): `v0.4.4` prerelease published by run `52663952240` with 9 assets; verify job passed (tag match, lint, typecheck, full tests, e2e, docs), all four platform builds and Linux x64 smoke test passed, tag `v0.4.4` points to `fd9d559`; https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.4.4 |
| Installer script | `scripts/install.test.ts` included in full test suite | PASS at test level (2026-12-29, 0.4.4): included in the full suite run; live install of 0.4.4 deferred to `v1.0` |
| AI Scan re-run | GitHub Security → Code scanning → AI Scan → Start scan | **PENDING** — GitHub AI Scan monthly quota; retry from Security UI next month |

## 0.4.4 (prerelease) — manual and live-provider checks

| Check | Evidence | Status |
|---|---|---|
| Manual browser walkthrough of categories/tags, DESIGN.md, sidebar, command palette search/navigation, failed rerun UI, and reduced-motion behavior | Manual run in desktop browser | **PENDING** — manual browser smoke deferred to `v1.0` |
| Live screen with a real browser tab and vision-capable live provider (permission, local preview, frame upload, Stop/cleanup, vision override, provider error handling) | Manual run with provider keys and browser tab capture | **PENDING** — manual live-provider smoke deferred to `v1.0` |
| Live provider build + live deploy/rollback + real-project upgrade | Manual run with provider keys | **PENDING** — manual smoke deferred to `v1.0` |
| Real-Docker sandbox run | Optional `EKA_DOCKER_TESTS=1` integration test | **PENDING** — manual smoke deferred to `v1.0` |
| Live `install.sh` on Linux/macOS and real-machine binary upgrade | Manual run | **PENDING** — release assets published; live install not run; deferred to `v1.0` |

**Status (2026-12-28 UTC):** `0.4.3` is a UI improvements prerelease focused
on the refreshed web studio, enlarged and fullscreen AI chat panels, and
deterministic same-millisecond chat/tool-call ordering. It was published as a
**prerelease** on 2026-12-28 at
https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.4.3 by release
workflow run `52305634058` (9 assets; tag `v0.4.3` points to `efc4af4`). Release
notes contain the full Added/Changed/Fixed notes. Manual browser, live-provider,
and real-Docker checks remain deferred to `v1.0`; a fresh on-demand AI Scan
remains **PENDING** while the GitHub AI Scan monthly quota is reached.

## 0.4.3 (prerelease) — automated gates

| Check | Evidence | Status |
|---|---|---|
| Verify job | `.github/workflows/release.yml` run `52305634058` | PASS (2026-12-28, 0.4.3): tag matches `package.json`; `bun run lint`, `bun run typecheck`, full test suite, `bun run test:e2e`, and `bun scripts/verify-docs.ts` all passed |
| Build (web + all platform binaries) | `.github/workflows/release.yml` run `52305634058` | PASS (2026-12-28, 0.4.3): web build, Linux x64/arm64 and macOS arm64/x64 builds, Linux x64 binary smoke test, and checksum generation passed |
| Version consistency | root `package.json` + `packages/*/package.json` + `packages/shared/src/constants.ts` | PASS (2026-12-28): all `0.4.3` |
| Release binaries | `.github/workflows/release.yml` (tag push `v0.4.3`) | PASS (2026-12-28, 0.4.3 prerelease): `v0.4.3` prerelease published by run `52305634058` with 9 assets; tag `v0.4.3` at `efc4af4`; https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.4.3 |
| Embedded web UI | Linux x64 binary smoke step in run `52305634058` | PASS (2026-12-28, 0.4.3): standalone binary starts, serves the embedded web studio, and responds on the smoke-test route |
| Installer script | `scripts/install.test.ts` included in the full test suite | PASS at test level; live install of 0.4.3 **PENDING** (manual smoke deferred to `v1.0`) |
| AI Scan re-run | GitHub Security → Code scanning → AI Scan → Start scan | **PENDING**: GitHub AI Scan monthly quota reached; retry manually from the Security UI next month |

## 0.4.3 (prerelease) — manual and live-provider checks

| Check | Evidence | Status |
|---|---|---|
| Real-Docker sandbox run | Optional `EKA_DOCKER_TESTS=1` integration test | **PENDING** (manual smoke deferred at user request; deferred to `v1.0`) |
| Live provider build + live deploy/rollback + real-project upgrade | Manual run with provider keys | **PENDING** (manual smoke deferred at user request; deferred to `v1.0`) |
| Manual browser walkthrough, Light/Dark contrast, project restore, analytics dashboard/export, macOS install, and live `install.sh` | Manual run | **PENDING** (manual smoke deferred at user request; deferred to `v1.0`) |

**Status (2026-12-28 UTC):** `0.4.2` implements Anthropic-protocol custom
providers, editable built-in provider endpoints/models, project
archive/restore/delete/backup/recovery, chat session/message archive/delete and
JSON export/import, local-only analytics with local JSON/CSV export, a persisted
Light/Dark theme, a disabled `Custom UI (soon)` navigation item, and three new
project templates. All local automated gates pass. It was published as a
**prerelease** on 2026-12-28 at
https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.4.2 by release
workflow run `52225013363` (9 assets; tag `v0.4.2` points to `57b2d87`).
Release notes were updated with full Added/Changed/Fixed notes. Manual browser,
live-provider, and real-Docker checks were deferred at the user's request; a
fresh on-demand AI Scan remains **PENDING** because the GitHub AI Scan quota
was reached; retry from the Security UI after the monthly limit resets.

## 0.4.2 (prerelease) — automated gates

| Check | Evidence | Status |
|---|---|---|
| Lint (Biome) | `bun run lint` | PASS (2026-12-28, 0.4.2): 394 files checked, 0 errors, 17 pre-existing warnings |
| Typecheck (strict, `noUncheckedIndexedAccess`) | `bun run typecheck` | PASS (2026-12-28, 0.4.2) |
| Test suite | `bun --bun vitest run --coverage`; `bun run test:e2e` | PASS (2026-12-28, 0.4.2): 140 files passed / 1 skipped (141 total), 1275 tests passed / 2 skipped; `test:e2e` 1 file / 1 test. Coverage: lines 90.73%, statements 88.32%, functions 88.50%, branches 74.11%. Default run needs no Docker, network, or live providers |
| Build (web + binary) | `bun run build` | PASS (2026-12-28, 0.4.2): local `dist/eka` 160.45 MB with embedded web UI (`Binary version: 0.4.2`, asset `/assets/index-apdZrkNR.js`, stylesheet `/assets/index-DfwboDUR.css`) |
| Performance budgets | `bun run bench` | PASS (2026-12-28, 0.4.2): CLI cold start 130.9 ms <= 150 ms, server healthy 214.5 ms <= 800 ms, event throughput 939 events/s >= 500, idle RSS 73 MB <= 120 MB (advisory) |
| Installer script | `bash -n install.sh scripts/smoke-binary.sh`; `scripts/install.test.ts` in full suite | PASS for shell syntax and offline installer tests; live install of 0.4.2 **PENDING** (manual smoke deferred at user request; deferred to `v1.0`) |
| Embedded web UI | `bash scripts/smoke-binary.sh ./dist/eka` | PASS (2026-12-28, 0.4.2): local standalone binary reports `0.4.2` and serves `/` plus `/assets/index-apdZrkNR.js` from embedded `packages/web/dist` |
| Docs commands | `bun scripts/verify-docs.ts` | PASS (2026-12-28, 0.4.2): 43 commands in 15 files |
| Version consistency | root `package.json` + `packages/*/package.json` + `packages/shared/src/constants.ts` | PASS (2026-12-28): all `0.4.2` |
| Provider protocol and endpoint overrides | `bun --bun vitest run packages/core/test/config/custom-providers.test.ts packages/core/test/llm/providers.test.ts packages/server/test/providers.test.ts packages/web/test/settings.test.ts` (included in full run) | PASS at test level: custom `anthropic` protocol persistence/routing to `/messages`, built-in base URL/default-model overrides in `providers.json`, env base URL priority, reset/effective URL probes, provider UI helpers |
| Project archive, delete, and backup/recovery | `bun --bun vitest run packages/core/test/projects/backups.test.ts packages/server/test/projects.test.ts packages/web/test/projects.test.ts` (included in full run) | PASS at test level: archive visibility/restore, registry-only delete preserving files, tar.gz exclusions/manifest, unsafe tar entry rejection, non-empty/registered target rejection, backup restore/UI helpers |
| Chat lifecycle and export/import | `bun --bun vitest run packages/core/test/chat packages/server/test/chat.test.ts packages/shared/test/chat.test.ts packages/web/test/chat.test.ts` (included in full run) | PASS at test level: archive/restore, two-click delete helpers, message delete, active-turn `CONFLICT_CHAT_TURN_ACTIVE`, JSON export/import id remapping and state normalization, migrations v7/v8 |
| Local-only analytics | `bun --bun vitest run packages/core/test/analytics packages/server/test/analytics.test.ts packages/shared/test/analytics.test.ts packages/web/test/analytics.test.ts` (included in full run) | PASS at test level: default-on setting, kill switch, whitelisted schemas, bounded payloads, overview aggregates, local JSON/CSV export with attachment headers, clear events, migration v9, dashboard helpers |
| Templates, theme, and migrations | `bun --bun vitest run packages/shared/test/templates.test.ts packages/core/test/projects/templates.test.ts packages/web/test/theme.test.ts packages/core/test/db` (included in full run) | PASS at test level: 7 template ids including 3 new scaffolds/stack/tasks/detection with no paid-service keywords; theme persistence/toggle/SSR-safe application; v1/v5→v9 migrations and rollback |
| Release binaries | `.github/workflows/release.yml` (tag push `v0.4.2`) | PASS (2026-12-28, 0.4.2 prerelease): `v0.4.2` prerelease published by run `52225013363` with 9 assets; verify and all four platform build jobs succeeded; tag `v0.4.2` at `57b2d87`; https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.4.2 |
| AI Scan re-run | GitHub Security → Code scanning → AI Scan → Start scan | **PENDING**: GitHub AI Scan monthly quota reached; retry manually from the Security UI next month |

## 0.4.2 (prerelease) — manual and live-provider checks

| Check | Evidence | Status |
|---|---|---|
| Real-Docker sandbox run | Optional `EKA_DOCKER_TESTS=1` integration test | **PENDING** (manual smoke deferred at user request; deferred to `v1.0`) |
| Live provider build + live deploy/rollback + real-project upgrade | Manual run with provider keys | **PENDING** (manual smoke deferred at user request; deferred to `v1.0`) |
| Manual browser walkthrough, Light/Dark contrast, project restore, analytics dashboard/export, macOS install, and live `install.sh` | Manual run | **PENDING** (manual smoke deferred at user request; deferred to `v1.0`) |

**Status (2026-12-27 UTC):** `0.4.1` is a security hardening prerelease
addressing all 17 `ai-scan/*` code-scanning findings reported against `0.4.0`.
It was published as a **prerelease** on 2026-12-27 at
https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.4.1 by release
workflow run `52189786583` (9 assets; tag `v0.4.1` points to `fc84a79`).
Automated gates pass. Real-Docker, real-provider, and manual browser/install
checks remain **PENDING** and are deferred until `v1.0` per project decision. A
fresh on-demand AI Scan remains **PENDING** because the AI Scan UI/API has no
trigger endpoint; the open alerts stay tied to the previous main-branch scan
until the scan is started from the GitHub Security UI.

## 0.4.1 (prerelease) — automated gates

| Check | Evidence | Status |
|---|---|---|
| Lint (Biome) | `bun run lint` | PASS (2026-12-28, 0.4.1 prerelease): 379 files checked, 0 errors, 18 pre-existing warnings |
| Typecheck (strict, `noUncheckedIndexedAccess`) | `bun run typecheck` | PASS (2026-12-28, 0.4.1 prerelease) |
| Test suite | `bun --bun vitest run --coverage`; `bun run test:e2e` | PASS (2026-12-28, 0.4.1 prerelease): 134 files passed / 1 skipped (135 total), 1239 tests passed / 2 skipped; `test:e2e` 1 file / 1 test. Coverage: lines 90.50%, statements 88.07%, functions 88.02%, branches 73.95%. Default run needs no Docker, network, or live providers |
| Build (web + binary) | `bun run build` | PASS (2026-12-28, 0.4.1 prerelease): local `dist/eka` 160.35 MB with embedded web UI (`Binary version: 0.4.1`, asset `/assets/index-Qjqs2fM7.js`, stylesheet `/assets/index-B0JP0HXx.css`) |
| Performance budgets | `bun run bench` | PASS (2026-12-28, 0.4.1 prerelease): CLI cold start 129.8 ms <= 150 ms, server healthy 88.7 ms <= 800 ms, event throughput 832 events/s >= 500, idle RSS 74 MB <= 120 MB (advisory) |
| Installer script | `bash -n install.sh scripts/smoke-binary.sh`; `scripts/install.test.ts` in full suite | PASS for shell syntax and offline installer tests; live install of 0.4.1 **PENDING** (deferred to `v1.0`) |
| Embedded web UI | `./dist/eka --version`; `bash scripts/smoke-binary.sh ./dist/eka` | PASS (2026-12-28, 0.4.1 prerelease): local standalone binary reports `0.4.1` and serves `/` plus `/assets/index-Qjqs2fM7.js` from embedded `packages/web/dist` |
| Release binaries | `.github/workflows/release.yml` (tag push `v0.4.1`) | PASS (2026-12-27 UTC, 0.4.1 prerelease): `v0.4.1` prerelease published by run `52189786583` with 9 assets; all verify and cross-platform build jobs succeeded; tag `v0.4.1` at `fc84a79`; https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.4.1 |
| Docs commands | `bun scripts/verify-docs.ts` | PASS (2026-12-28, 0.4.1 prerelease): 43 commands in 15 files |
| Version consistency | root `package.json` + `packages/*/package.json` + `packages/shared/src/constants.ts` | PASS (2026-12-28): all `0.4.1` |
| Security regression coverage (17 `ai-scan/*` findings) | `bun --bun vitest run packages/core/test/security packages/core/test/agent packages/core/test/chat packages/core/test/export packages/core/test/deploy packages/core/test/preview packages/server/test/security.test.ts packages/server/test/preview-proxy.test.ts packages/web/test/preview.test.ts` (included in full run) | PASS at test level (2026-12-28, 0.4.1 prerelease): quoted-command policy bypass + anchored allowlist, dangling-symlink/realpath jails, bounded command output, quoted test filter, loop/chat/export/deploy/preview secret redaction, preview command/lifecycle authorization, proxy credential stripping, iframe sandbox, and SSE heartbeat close handling |
| AI Scan re-run | GitHub Security → Code scanning → AI Scan → Start scan | **PENDING**: AI Scan has no REST/CLI trigger and runs only via the GitHub UI; alerts remain open against the old main scan until manually triggered |

## 0.4.1 (prerelease) — manual and live-provider checks

| Check | Evidence | Status |
|---|---|---|
| Real-Docker sandbox run | Optional `EKA_DOCKER_TESTS=1` integration test | **PENDING** (deferred to `v1.0`) |
| Live provider build + live deploy/rollback + real-project upgrade | Manual run with provider keys | **PENDING** (deferred to `v1.0`) |
| Manual browser walkthrough, macOS install, and live `install.sh` | Manual run | **PENDING** (deferred to `v1.0`) |

**Status (2026-12-27):** `0.4.0` was published as a **prerelease** on
2026-12-27 at https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.4.0
by release workflow run `52078369749` (9 assets; tag `v0.4.0` points to
`fdfb121`). Automated gates pass. Real-Docker, real-provider, and manual
browser/install checks remain **PENDING** below; per project decision,
manual/live-provider evidence is skipped for `0.4.0` and deferred until `v1.0`.
The historical `0.3.1` evidence that follows is preserved verbatim.

## 0.4.0 (prerelease) — automated gates

| Check | Evidence | Status |
|---|---|---|
| Lint (Biome) | `bun run lint` | PASS (2026-12-27, 0.4.0 prerelease; 0 errors, 20 warnings) |
| Typecheck (strict, `noUncheckedIndexedAccess`) | `bun run typecheck` | PASS (2026-12-27, 0.4.0 prerelease) |
| Test suite | `bun --bun vitest run --coverage`; `bun run test:e2e` | PASS (2026-12-27, 0.4.0 prerelease): 134 files passed / 1 skipped (135 total), 1220 tests passed / 2 skipped; `test:e2e` 1 file / 1 test. Coverage: lines 90.30%, statements 87.84%, functions 87.86%, branches 73.75%. Default run needs no Docker, network, or live providers; optional Docker integration is gated by `EKA_DOCKER_TESTS=1` and was not run |
| Build (web + binary) | `bun run build` | PASS (2026-12-27, 0.4.0 prerelease): local `dist/eka` 160.34 MB with embedded web UI (`Binary version: 0.4.0`, asset `/assets/index-DIFUlkSN.js`) |
| Performance budgets | `bun run bench` | PASS (2026-12-27, 0.4.0 prerelease): CLI cold start 131.9 ms <= 150 ms, server healthy 152.2 ms <= 800 ms, event throughput 1248 events/s >= 500, idle RSS 71 MB <= 120 MB (advisory) |
| Installer script | `bash -n install.sh scripts/smoke-binary.sh`; `bun --bun vitest run scripts/install.test.ts` | PASS (2026-12-27, 0.4.0 prerelease): shell syntax OK and offline installer tests pass in the full suite; live install of 0.4.0: **PENDING** (release is published; live install not run) |
| Embedded web UI | `bash scripts/smoke-binary.sh ./dist/eka` | PASS (2026-12-27, 0.4.0 prerelease): local standalone binary reports `0.4.0` and serves `/` plus `/assets/index-DIFUlkSN.js` from embedded `packages/web/dist` |
| Release binaries | `.github/workflows/release.yml` (tag push `v*` or manual) | PASS (2026-12-27, 0.4.0 prerelease): `v0.4.0` prerelease published by run `52078369749` with 9 assets; tag `v0.4.0` at `fdfb121`; https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.4.0 |
| Docs commands | `bun scripts/verify-docs.ts` | PASS (2026-12-27, 0.4.0 prerelease): 43 commands in 15 files |
| Version consistency | root `package.json` + `packages/*/package.json` + `packages/shared/src/constants.ts` | PASS (2026-12-27): all `0.4.0` |
| Continuous queue, scheduler, recovery, and auto-approval | `bun --bun vitest run packages/core/test/workspace/auto-approve.test.ts packages/server/test/continuous-scheduler.test.ts packages/server/test/continuous-api.test.ts packages/cli/test/continuous.test.ts` (included in the full run) | PASS at test level (2026-12-27, 0.4.0 prerelease): durable queued runs, pause/resume/stop, boot reconciliation, guarded auto-approval allowlist/exclusions, queued cancellation and SSE, API/CLI controls |
| Docker sandbox without a daemon | `bun --bun vitest run packages/core/test/sandbox packages/core/test/adapters/sandbox.test.ts` (included in the full run; fakes only) | PASS at test level (2026-12-27, 0.4.0 prerelease): command runner, tool routing, adapter process execution, mount/env/network/security args, no auto-pull, `SANDBOX_UNAVAILABLE`, cleanup; real Docker **PENDING** |

## 0.4.0 (prerelease) — manual and live-provider checks

| Check | Evidence | Status |
|---|---|---|
| Real-Docker sandbox run, read-only root, worktree write, abort cleanup, and boot orphan sweep | Optional test `EKA_DOCKER_TESTS=1 bun --bun vitest run packages/core/test/sandbox/docker.integration.test.ts`; manual `docker run` inspection | **PENDING** (Docker daemon/image not exercised in this automated run; fake-runner tests pass) |
| Continuous mode end to end in the web UI against a real running daemon (`start`/`pause`/`resume`/`stop`, queued run cancel, settings save, SSE reconnect) | `packages/web/test`, `packages/server/test/continuous-*.test.ts`; manual browser run | **PENDING** (automated only; no manual browser pass) |
| Continuous run with a live provider and guarded auto-approval on a real repository diff | `packages/core/test/workspace/auto-approve.test.ts`; live provider run | **PENDING** (needs real provider keys and a live model) |
| Upgrade an existing 0.3.1 project to 0.4.0 (migration 6, queued/reconciled runs) on a real project | `packages/core/test/db/legacy-migration.test.ts`; real project upgrade | PASS at test level; real-project upgrade **PENDING** |
| Live install of the built 0.4.0 binary via `install.sh` on Linux/macOS | `scripts/smoke-binary.sh`; `scripts/install.test.ts`; live install | **PENDING** (release assets published; live install not run; deferred to v1.0) |

**Status (2026-12-25):** `0.3.1` was published as a **prerelease** on
2026-12-25 at https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.3.1
by release workflow run `51774058656` (9 assets; tag `v0.3.1` points to
`d6660d7`, a docs-only delta from the run head `acbec60`). Live `install.sh`,
live-provider, and manual real-machine approval checks remain **PENDING**; per
project decision, manual/live-provider evidence is skipped for `0.3.1` and
deferred to a later milestone. The roadmap proceeds through `0.4` (continuous
mode, Docker sandbox option), `0.5` (module-map visualization, monorepo
multi-app preview, plugin API), and then `1.0` (stable API, migration
guarantees, localization). Rows explicitly marked `0.3.0` below preserve dated
historical evidence from that release.

## Automated gates

| Check | Evidence | Status |
|---|---|---|
| Lint (Biome) | `bun run lint` | PASS (2026-12-25, 0.3.1; 0 errors, 9 pre-existing warnings) |
| Typecheck (strict, `noUncheckedIndexedAccess`) | `bun run typecheck` | PASS (2026-12-25, 0.3.1) |
| Test suite | `bun run test`; `bun run test:e2e` | PASS (2026-12-25, 0.3.1): 120 files / 1111 tests including the CLI E2E file; `test:e2e` 1 file / 1 test. Coverage: lines 90.28%, statements 87.95%, functions 89.07%, branches 73.10% |
| Build (web + binary) | `bun run build`; `.github/workflows/release.yml` | PASS (2026-12-25, 0.3.1): local `dist/eka` 160.28 MB with embedded web UI (`Binary version: 0.3.1`). 0.3.1 release workflow PASS: run `51774058656` succeeded for all four platform builds and published the release. Historical 0.3.0: `dist/eka` 159.88 MB, workflow run `51687631411` succeeded for all four platform builds |
| Performance budgets | `bun run bench` | PASS (2026-12-25, 0.3.1): CLI cold start 126.0 ms <= 150 ms, server healthy 186.0 ms <= 800 ms, event throughput 1247 events/s >= 500, idle RSS 72 MB <= 120 MB (advisory). Historical 0.3.0: CLI 124.7 ms, server 71.5 ms, 1258 events/s, idle RSS 73 MB |
| Installer script | `bash -n install.sh scripts/smoke-binary.sh`; `bun --bun vitest run scripts/install.test.ts` | PASS (2026-12-25, 0.3.1): shell syntax OK and 6 offline installer tests pass in the full suite; live pre-release install for 0.3.1 via `install.sh`: **PENDING** (not run; release is published and automated installer tests pass). Historical 0.3.0: live install also **PENDING** (release asset verified directly) |
| Embedded web UI | `bash scripts/smoke-binary.sh ./dist/eka` | PASS (2026-12-25, 0.3.1): local standalone binary reports `0.3.1` and serves `/` plus `/assets/index-Dg-kg8eH.js` from embedded `packages/web/dist`. Historical 0.3.0: downloaded `v0.3.0` `eka-linux-x64` release asset (checksum matched `SHA256SUMS`) reported `0.3.0` and served `/assets/index-B1k6tqUi.js` |
| Release binaries | `.github/workflows/release.yml` (tag push `v*` or manual) | PASS (2026-12-25, 0.3.1): `v0.3.1` prerelease published by run `51774058656` with 9 assets; tag `v0.3.1` at `d6660d7`; https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.3.1. Historical 0.3.0 (2026-12-25): `v0.3.0` prerelease published by run `51687631411` with 9 assets (tag `2b12e02`); https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.3.0 |
| Docs commands | `bun scripts/verify-docs.ts` | PASS (2026-12-25, 0.3.1): 35 commands in 13 files |
| Version consistency | root `package.json` + `packages/*/package.json` + `packages/shared/src/constants.ts` | PASS (2026-12-25): all `0.3.1` |
| Chat schemas and panel reducer | `bun --bun vitest run packages/shared/test/chat.test.ts packages/web/test/chat.test.ts` | PASS (2026-12-25, 0.3.1; included in the 120-file / 1111-test full run): schema limits/strictness, panel position/viewport clamping, scope separation, tool target formatting, and SSE event reducer/snapshot handling |
| Chat persistence and recovery | `bun --bun vitest run packages/core/test/chat/repository.test.ts` | PASS (2026-12-25, 0.3.1; full run): sessions/messages/tool calls including `usage_json` and `risk_warning`, interrupted-turn recovery, and migration 5 |
| Chat streaming loop, broker, and policy | `bun --bun vitest run packages/core/test/chat/runner.test.ts packages/core/test/chat/tool-broker.test.ts packages/core/test/llm/chat-stream.test.ts` | PASS (2026-12-25, 0.3.1; full run): streaming steps, sequential tools, immutable arguments, approval/denial, hard-deny floor, bounded context/output, redaction, and cancellation |
| Chat API, SSE, auth, and scope | `bun --bun vitest run packages/server/test/chat.test.ts` | PASS (2026-12-25, 0.3.1; full run): session/message/tool-call/cancel/events routes, config errors, project vs workspace isolation, CSRF/auth, and stale decision conflicts |
| Templates and presets | `bun --bun vitest run packages/shared/test/templates.test.ts packages/core/test/projects/templates.test.ts packages/server/test/projects.test.ts packages/cli/test/init.test.ts` | PASS (2026-12-25, 0.3.1; full run): four template IDs, schema-valid presets, safe scaffolding without overwrite, validation before writes, and init/API forwarding |
| Multi-project workspace | `bun --bun vitest run packages/core/test/projects/workspace.test.ts packages/server/test/multi-project.test.ts packages/cli/test/projects.test.ts packages/web/test/projects.test.ts` | PASS (2026-12-25, 0.3.1; full run): registry add/list/remove, isolated project state, project-root resolution, switcher/removal confirmation, and safe registry-only removal |

## §23.6 Manual release checklist

| # | Step | Evidence | Status |
|---|---|---|---|
| 1 | Fresh install on macOS and Linux from the built binary | `release.yml` artifacts; `install.sh`; `scripts/install.test.ts`; `scripts/smoke-binary.sh` | **PENDING** for 0.3.1 (release assets published; live `install.sh`/macOS install not run). Historical 0.3.0 (2026-12-25): downloaded Linux x64 release asset matched `SHA256SUMS`, reported `0.3.0`, and served the embedded UI via `smoke-binary.sh`; live `install.sh` and macOS install not run. Earlier Linux x64 `install.sh` evidence exists for v0.2.0 (2026-12-24). |
| 2 | `eka init` → `eka plan` with two providers | `packages/core/test/planning/service.test.ts` (fake LLM, schema-valid artifacts); real-provider run | **PENDING** (needs real provider keys) |
| 3 | Build a task with the built-in loop; approve partially | `bun --bun vitest run packages/core/test/agent packages/core/test/workspace/approval.test.ts` (partial hunk approval: "applies only selected hunks with adjusted line numbers") | PASS (test-level) |
| 4 | Build a task with at least one external adapter | `bun --bun vitest run packages/core/test/adapters` (stub binaries, normalized events, cancel within 2s); real `opencode`/`claude` run | **PENDING** (stub binaries only) |
| 5 | Preview a task branch; confirm HMR | `bun --bun vitest run packages/core/test/preview/fixture.test.ts` (Vite 6.4.6 fixture: ready, serves 200, upgrades HMR websocket, no orphan); `packages/server/test/preview-proxy.test.ts` | PASS (test-level, 2026-12-23) |
| 6 | Deploy to a staging project on each provider | `bun --bun vitest run packages/core/test/deploy` (stub CLIs for all three providers); real deploy | **PENDING** (stub CLIs only; no provider accounts in CI; rollback tests use injected provider responses) |
| 7 | Verify no secret appears in logs, DB, or exports | `bun --bun vitest run packages/core/test/deploy/secrets.test.ts packages/core/test/export/secret-scan.test.ts packages/core/test/security` | PASS |
| 8 | Run `eka doctor` on a machine with nothing installed | `bun packages/cli/src/index.ts doctor` (checks bun, git, project, provider keys, agent CLIs, deploy tokens; every failing check carries a remediation); empty-machine run | **PENDING** (needs a clean machine) |
| 9 | Upgrade from the previous version with an existing project; migrations apply | `bun --bun vitest run packages/core/test/db/legacy-migration.test.ts` (0.0.x dev DB → latest, data preserved) | PASS (test-level); on a real 0.0.x project: **PENDING** |
| 10 | Uninstall leaves user projects untouched | State lives entirely under `.ekatools/` in each project (`docs/concepts.md`); global writes are limited to `~/.local/bin/eka` (binary), `~/.config/ekatools/.env` (optional keys), `~/.config/ekatools/providers.json` (custom providers), and `~/.config/ekatools/key` (local env encryption). Verified by design review; binary uninstall test | **PASS (design review)**; real uninstall run: **PENDING** |
| 11 | Create a GitHub pull request from a full approval | `bun --bun vitest run packages/core/test/workspace/pull-request.test.ts packages/server/test/workspace.test.ts` (fake `gh` and local bare remote) | PASS (test-level, 2026-12-25); live GitHub run: **PENDING** (needs a GitHub repository and authenticated `gh`) |
| 12 | Receive desktop notifications for run finish, failure, and cancellation | `bun --bun vitest run packages/core/test/notifications/desktop.test.ts packages/server/test/notifications.test.ts` (injected notification runner) | PASS (test-level, 2026-12-25); real desktop delivery: **PENDING** (headless CI has no notification daemon) |
| 13 | Web chat manual browser run with a real provider (streaming, thinking/activity, per-call approval, deny, cancel, reconnect) | `packages/server/test/chat.test.ts`; `packages/web/test/chat.test.ts` (automated only) | **PENDING** for 0.3.1 (no real-provider browser run on a real machine) |
| 14 | Manual real-machine approval of templates and multi-project workspace switcher/removal | `packages/{core,server,cli,web}/test` coverage (automated only) | **PENDING** for 0.3.1 (no manual real-machine approval run) |

## §26 DoD — P0 acceptance (F-01..F-29)

P0 features only. "Not demonstrated" is honest: the behavior exists but no
test or recording proves it yet.

| Feature | P0 acceptance (plan.md §8) | Proving command / test | Status |
|---|---|---|---|
| F-01 Project initialization | `eka init` works in an empty dir and a dirty repo without touching tracked files; detection report lists package manager, framework, test runner | `bun --bun vitest run packages/core/test/projects` | PASS |
| F-02 PRD generation | Output validates against schema; every requirement has an ID + acceptance; regeneration keeps old version | `bun --bun vitest run packages/core/test/planning/service.test.ts packages/shared/test/schemas.test.ts` | PASS |
| F-03 Stack recommendation | Every choice has a rationale and an alternative; versions named; environment contradictions flagged | `bun --bun vitest run packages/shared/test/schemas.test.ts packages/core/test/export/markdown.test.ts` (schema requires ≥1 rationale + ≥1 alternative; rendering) | PARTIAL: schema + rendering PASS; "contradictions with detected environment are flagged" NOT DEMONSTRATED |
| F-04 Task breakdown | Graph acyclic; every requirement maps to a task; testable acceptance; size heuristic | `bun --bun vitest run packages/core/test/planning/graph.test.ts` | PASS (graph); "no task larger than one run" heuristic NOT DEMONSTRATED |
| F-05 Artifact editing/versioning | Edits survive restart; stale dependents flagged; revert is one action | `bun --bun vitest run packages/server/test/artifacts.test.ts`; revert action in `packages/web/src/routes/PlanView.tsx` (manual) | PASS (server), revert manual |
| F-06 Artifact export | Markdown round-trips structured fields; JSON matches the public schema | `bun --bun vitest run packages/core/test/export` | PASS |
| F-07 Workspace/git preparation | Dirty tree allowed but warned; no tracked file modified; worktree root inside `.ekatools/` | `bun --bun vitest run packages/core/test/workspace/workspace.test.ts` | PASS |
| F-08 Task branch and worktree | Two tasks run in parallel without conflicts; removal leaves main checkout untouched; unique readable branches | `bun --bun vitest run packages/core/test/workspace/workspace.test.ts` | PASS |
| F-09 Built-in agent loop | Deterministic stop at step/budget limits; every tool call logged; failing verification surfaced; cancel stops within 2s | `bun --bun vitest run packages/core/test/agent` | PASS |
| F-10 External agent adapters | Missing binary → actionable error; normalized event shape; cancel SIGTERM→SIGKILL | `bun --bun vitest run packages/core/test/adapters` | PASS |
| F-11 Tool policy | `rm -rf /`, `sudo`, `curl | sh`, force push denied by default; traversal denied; denials logged; policy editable | `bun --bun vitest run packages/core/test/agent/policy.test.ts packages/core/test/security` | PASS |
| F-12 Run logs and event stream | Events survive restart and replay in order; resume from `Last-Event-ID`; output capped | `bun --bun vitest run packages/server/test/runs.test.ts packages/core/test/agent/loop-runs-repository.test.ts` | PASS |
| F-13 Diff review and approval | Rejected hunks never reach target; partial approval coherent or refuses; approval idempotent | `bun --bun vitest run packages/core/test/workspace/approval.test.ts` | PASS |
| F-14 Request changes loop | Notes preserved in run history; worktree reused; iterations bounded and visible | `bun --bun vitest run packages/core/test/workspace/approval.test.ts` ("stores review notes across iterations and keeps the worktree") | PASS (bound: iteration count tracked in DB, UI shows it) |
| F-15 Task board and progress | Status changes without refresh; blocked tasks name blockers; progress counts verified tasks | `bun --bun vitest run packages/core/test/workspace/board.test.ts packages/server/test/board.test.ts`; live refresh in `packages/web/src/routes/BoardView.tsx` (manual) | PASS (core); SSE refresh manual |
| F-16 Task graph visualization | Graph reflects stored dependencies; cycles impossible; large graphs readable with filtering | `bun --bun vitest run packages/core/test/planning/graph.test.ts packages/server/test/graph.test.ts packages/web/test/insights.test.ts` | PASS |
| F-17 Budget and usage tracking | Budget halt enforced mid-run; cost estimates label assumptions; usage per task/project | `bun --bun vitest run packages/core/test/agent/loop.test.ts packages/core/test/llm/usage.test.ts` | PASS |
| F-18 Dev server manager | Port collisions resolved; crash reports last 100 lines; stop kills the process group | `bun --bun vitest run packages/core/test/preview/manager.test.ts` | PASS |
| F-19 Embedded preview proxy | HMR through proxy; assets resolve; loopback only; session token required | `bun --bun vitest run packages/server/test/preview-proxy.test.ts packages/core/test/preview/fixture.test.ts` | PASS |
| F-20 Preview before approval | Preview uses the worktree/base code; dependency install explicit and logged; cleanup removes session | `bun --bun vitest run packages/core/test/preview/fixture.test.ts packages/server/test/previews.test.ts packages/cli/test/preview.test.ts` | PASS (task worktree and base-branch preview) |
| F-21 Runtime error panel | (P1, not required for 0.1.0) | — | N/A |
| F-22 Deploy adapters | Missing/invalid token fails before build; logs stream live; failed deploys keep logs and never report success | `bun --bun vitest run packages/core/test/deploy`; `scripts/demo-deploy.sh` | PASS (Vercel, Netlify; Cloudflare P1 per plan.md §8, works against stub CLIs, less tested) |
| F-23 Environment and secret handling | Values never printed unmasked; logs redact known secrets; deleting a var removes it from the next deploy | `bun --bun vitest run packages/core/test/deploy packages/server/test/providers.test.ts` | PASS |
| F-24 Deployment history and rollback | (P1 per plan.md §8.4, shipped anyway) Rollback explicit and confirmed; action logged with actor and timestamp | `bun --bun vitest run packages/core/test/deploy/rollback.test.ts packages/server/test/deployments.test.ts` (provider restore API endpoints, required target config, new row with `rollback_of`, original never deleted, `deployment.rolled_back` audit) | PASS at test level; real-provider rollback untested (see known limitations) |
| F-25 BYOK key management | Keys never in exported artifacts or logs; invalid keys fail fast; keys removed cleanly | `bun --bun vitest run packages/core/test/config/secrets.test.ts packages/core/test/export/secret-scan.test.ts packages/cli/test/config.test.ts` | PASS |
| F-26 Agent detection and doctor | Every failed check includes a remediation; no check sends source code anywhere | `bun --bun vitest run packages/cli/test/doctor.test.ts`; `bun packages/cli/src/index.ts doctor` | PASS |
| F-27 CLI | Every UI action has a command; `--json` stable and documented; exit codes distinguish user vs system error | `bun --bun vitest run packages/cli`; `docs/cli.md` | PASS |
| F-28 Local API and server | Binds to `127.0.0.1` only; per-session token; CORS restricted; one error shape | `bun --bun vitest run packages/server/test/auth.test.ts packages/server/test/csrf.test.ts packages/server/test/origin.test.ts` | PASS |
| F-29 Notifications | (P1 per plan.md) Opt-in desktop notifications on run finish, failure, and cancellation; safe short message text; best-effort delivery | `bun --bun vitest run packages/core/test/notifications/desktop.test.ts packages/server/test/notifications.test.ts` (Linux `notify-send` / macOS `osascript`, config gate, silent missing-binary fallback) | PASS at test level (2026-12-25); real desktop delivery not tested in headless CI (see known limitations) |

### §26 quality gates

| Check | Evidence | Status |
|---|---|---|
| Coverage floors met (80/70/60) | `bun run test` (coverage thresholds in `vitest.config.ts`: lines/functions/statements 70%, branches 60%) | PASS at 70% floor (2026-12-25, 0.3.1 measured: lines 90.28%, statements 87.95%, functions 89.07%, branches 73.10%); 80% core target: **PENDING** (see below) |
| Security test suite passes | `bun --bun vitest run packages/core/test/security packages/server/test/security.test.ts` | PASS |
| Performance budgets met | `bun run bench` | PASS (all non-advisory budgets) |
| Quickstart completed by three external users without help | — | **PENDING** (no external users yet) |
| LICENSE, README license section, docs/license-faq.md consistent | `LICENSE` (MIT), `README.md` §License, `docs/license-faq.md`, package manifests (`"license": "MIT"`) | PASS (manual review, 2026-12-23) |
| Cloudflare Pages explicitly marked P1 in release notes | `CHANGELOG.md` known limitations; plan.md §8 Cloudflare priority P1 | PASS (CHANGELOG notes Cloudflare less tested than Vercel/Netlify) |

## Known limitations

- **Adapter isolation is not a sandbox.** External CLIs run through adapters
  execute with the user's full privileges; the policy only screens built-in
  loop tool calls (`docs/security.md` §Limitations).
- **Windows native.** Not supported; WSL is the documented path
  (`docs/troubleshooting.md`). Path tools additionally reject Windows-style
  paths by design.
- **Rollback uses provider APIs and is P1.** Vercel, Netlify, and Cloudflare
  Pages rollback call the provider restore API and require the provider token
  plus target config (`VERCEL_PROJECT_ID`, `NETLIFY_SITE_ID`, or
  `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_PROJECT_NAME`). A new deployment row is
  recorded with `rollback_of` (§21.5); ekatools never deletes a deployment.
  Real-provider rollback is untested (tests use injected provider responses).
- **Desktop notifications are opt-in and best-effort.** `notifications.desktop`
  defaults to `false`; delivery uses Linux `notify-send` or macOS `osascript`,
  skips unsupported systems or missing binaries silently, and is not verified
  against a live desktop session in CI.
- **GitHub pull request creation requires local setup.** It needs a GitHub
  `origin` remote, committed task changes, an authenticated `gh` CLI, and full
  approval; partial `--decisions` and `patch-only` are rejected. Tests use a
  fake `gh` and local bare remote, so live GitHub calls are untested.
- **macOS binaries are cross-compiled on Linux.** The release workflow verifies
  the Linux x64 binary with `--version`; macOS artifacts are not smoke-tested on
  macOS runners.
- **Docker sandbox is opt-in and not a full agent sandbox.** Command tools and
  external adapter processes run in containers, but host file tools, the agent
  loop, model calls, previews, deploys, chat, and the server stay on the host.
  Docker daemon access is root-equivalent on the host, images are never pulled
  automatically, and the default network is `none` unless `bridge` is explicitly
  configured (`docs/sandbox.md`).
- **Continuous mode runs inside the single local server.** It is opt-in per
  project, auto-approval is off by default and restricted to the guarded
  allowlist, and only one server process should manage a project's database.
  Interrupted runs are never retried silently (`docs/continuous.md`).

## Coverage note

The 2026-12-25 0.3.1 full run passed all 120 test files / 1111 tests, including
the CLI E2E flow and coverage for web chat, templates/presets, multi-project
workspace, installer/update scripts, pull requests, notifications, rollback,
and the Vite 6.4.6 preview fixture. Separate `bun run test:e2e` (1/1), docs
verification (35 commands in 13 files), lint (0 errors, 9 pre-existing
warnings), typecheck, local build (`dist/eka` 160.28 MB, version `0.3.1`), and
embedded-web smoke test also pass. `0.3.1` is published as a prerelease, so
`install.sh` pre-release resolves to `v0.3.1`; the environment has no stable
release channel, so the `release` channel reports that clearly. Re-run the
automated gates and complete the pending manual/live-provider checks before
promoting a stable release.


The 2026-12-27 0.4.0 prerelease full run passed 134 test files / 1220 tests
(1 file / 2 tests skipped, including the optional real-Docker integration
gate), with coverage lines 90.30%, statements 87.84%, functions 87.86%, and
branches 73.75%. Separate `bun run test:e2e` (1/1), docs verification (43
commands in 15 files), lint (0 errors, 20 warnings), typecheck, local build
(`dist/eka` 160.34 MB, version `0.4.0`), embedded-web smoke test, and benchmark
also pass. `0.4.0` is published as a prerelease (workflow run `52078369749`),
so `install.sh` pre-release resolves to `v0.4.0`; the environment has no stable
release channel, so the `release` channel reports that clearly. Manual,
live-provider, and real-Docker checks remain deferred to `v1.0`.
