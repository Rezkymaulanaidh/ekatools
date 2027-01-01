# Roadmap

This mirrors Section 25 of `plan.md`. Version `0.8.0` (released as prerelease) delivers the verification-flow release: verification profiles with post-run checks and bounded auto-repair, definition-of-done and acceptance-criteria evidence, task locks/WIP limits with a merge queue, monorepo affected-package awareness, planning traceability/variants/imports/ADRs, richer diff review with saved inline comments, GitHub issue/PR helpers, git safety tools, and checkpoints. Version `0.7.0` (released as prerelease) delivers the reliability and trust release: backed-up SQLite migrations with `eka db migrate`, OS keychain provider secrets with `.env.local` fallback, `eka doctor` database/permissions checks with safe `--fix`, a local redacted `eka diagnostics` bundle, `eka upgrade` check/install via `install.sh`, documented contracts with snapshot tests, and cross-OS CI with a native macOS binary smoke test plus WSL documentation. Version `0.6.0` (released as prerelease) repaired MCP setup with an installer for OpenCode, Claude Code, Codex, and Cursor, added opt-in private-LAN studio access with read-only Settings status, and delivered module-map export with truncation warnings, monorepo multi-app previews, and a user-level plugin API for adapters and deploy providers. Version `0.5.0` (released as prerelease) added a visual `DESIGN.md` preview, guided custom planning chat with an editable prompt, canonical Markdown and long-form PRDs with compact board digests, and an `eka mcp` stdio server for harnesses. Version `0.4.4` (released as prerelease) adds project organization, optional `DESIGN.md`, live browser-tab vision for chat, failed task rerun, expanded read-only chat tools, a collapsible sidebar, and a command palette. Version `0.4.3` (released as prerelease) refreshed the web studio, added enlarged/fullscreen AI chat, and fixed same-millisecond chat ordering. Version `0.4.2` (released as prerelease) adds custom Anthropic-protocol providers, editable built-in provider endpoints/models, project archive/delete/backup/recovery, chat session/message archive/delete/export/import, local-only analytics, Light/Dark theme, a disabled `Custom UI (soon)` item, and three project templates. Version `0.4.1` (released as prerelease) is a security hardening release for agent policy, path boundaries, secret redaction, preview proxy isolation, and preview authorization. Version `0.4.0` (released as prerelease) adds continuous mode with a durable queue, pause/resume/stop, recovery, and guarded auto-approval, plus an opt-in Docker sandbox option for task commands and adapters. Version `0.3.1` (released as prerelease) adds the web AI agent chat, versioned project templates/presets, and multi-project workspace. Version `0.3.0` added GitHub pull request creation from task approval, opt-in desktop notifications, and real-provider rollback/deploy hardening. Version `0.2.x` added the web control panel (provider keys, custom providers, models, budget, safety policy, preview, deploy, live file persistence), installer/update script, embedded web UI in release binaries, and base-branch preview. The `0.1.x` line delivered the MVP loop: planning, built-in and external agents, review, preview, deploy, and hardening.

## After MVP

| Version | Focus |
|---|---|
| 0.2 | Web control panel, installer/update script, embedded web UI in release binaries, base-branch preview (shipped) |
| 0.3 | PR creation, desktop notifications, real-provider rollback and deploy hardening (shipped) |
| 0.3.1 | Web AI agent chat, project templates/presets, multi-project workspace/switcher (shipped) |
| 0.4 | Continuous mode (durable queue, pause/resume/stop, recovery, guarded auto-approval) and opt-in Docker sandbox (shipped) |
| 0.4.1 | Security hardening for agent, preview, export, deploy, and chat boundaries (shipped) |
| 0.4.2 | Provider protocol/endpoint controls, project/chat lifecycle and backups, local-only analytics, Light/Dark theme, three new templates (shipped) |
| 0.4.3 | Web studio refresh, enlarged/fullscreen AI chat, deterministic chat ordering (shipped) |
| 0.4.4 | Project groups/tags, DESIGN.md guide, live browser-tab screen, failed task rerun, expanded chat tools, sidebar/palette (shipped) |
| 0.5.0 | Visual DESIGN preview, guided custom planning chat, Markdown/long-form PRD digests, `eka mcp` stdio server (shipped prerelease) |
| 0.6.0 | MCP setup repair/installer, private-LAN studio access, module-map export/truncation, monorepo multi-app preview, user-level plugin API for adapters and deploy providers (shipped prerelease) |
| 0.7.0 | Reliability, migration safety, keychain, contract freeze prep, clean-machine doctor, diagnostics, upgrade, cross-OS CI (shipped prerelease) |
| 0.8.0 | Verification loop, parallel execution, monorepo awareness, richer review, GitHub workflow, git safety, checkpoints (shipped prerelease) |
| 0.9.0 | Ecosystem, automation, CLI chat, agent controls, deploy upgrades, onboarding, UI/UX/mobile/accessibility/i18n/cost/performance (planned) |
| 1.0.0 | Stable API/CLI/schema contract, migration guarantees, full manual matrix, security review, localization (`ekatools-id`) |

## Pre-1.0 plan

Manual, live-provider, real-LAN-phone, real-Docker, real-harness, and clean-install testing is deliberately deferred to the `1.0` release gate. All new work below must stay local-first, BYOK, and backward-compatible with `schemaVersion: 1` project configs unless the 1.0 contract explicitly says otherwise.

### 0.7 — Reliability and trust

- **Migration safety**: automatic SQLite backup before migration, `eka db migrate --dry-run`, clear incompatible/newer-database errors, and migration tests from every historical schema.
- **Secrets**: OS keychain integration for provider keys and deploy tokens (Keychain/libsecret/Windows Credential Manager) with current `.env.local` fallback; key rotation, multiple keys per provider (personal/work), and audit.
- **Contract freeze prep**: define stable CLI commands/JSON envelopes, API error envelope, project config schema, plugin API v1, and deprecation policy; add contract snapshot tests.
- **Clean-machine doctor**: test on a machine with no Bun/Git/provider/agent, add actionable remediation and optional `doctor --fix` for safe local fixes.
- **Cross-OS CI**: smoke binaries on macOS; document/test Windows via WSL; verify embedded web UI and installer on supported platforms.
- **Upgrade/rollback**: self-update path (`eka upgrade` or installer channel), release notes/version UI, downgrade guard, and backup/restore verification.
- **Diagnostics**: opt-in diagnostics bundle (no telemetry) with redacted logs/config summary for bug reports.
- **Docs cleanup**: keep release status, private-LAN wording, and limitations current in README/ROADMAP/security/troubleshooting.

### 0.8 — Verification loop and faster flow

- **Task verification profiles**: detect or configure lint/typecheck/test/build commands; run them after every task; feed failures back to the agent for bounded auto-repair before review; show pass/fail evidence on the board and review screen.
- **Definition of done**: per-project checks, coverage delta, changed-file limits, and required checks in approval rules.
- **Acceptance criteria checks**: generate measurable acceptance criteria and map each to an automated check or manual verification item.
- **Parallel task execution**: run independent tasks concurrently across worktrees with configurable concurrency, task locks/WIP limits, lock detection, conflict warnings, and safe merge ordering; include a merge queue for approved tasks.
- **Merge conflict assistant**: explain conflicting files and offer guided resolution or safe abort.
- **Monorepo awareness**: package/app detection, affected-package graph, scoped prompts/context, package-level test and preview selection, per-package task dependencies, and monotonic affected-test selection.
- **Planning upgrades**: requirement traceability matrix (`R-xx → task → check → diff`), PRD version diff/compare, multiple plan variants to compare and pick from, import README/issues/Markdown docs into planning, task split/merge/dependency editing from the board, ADR generation, and lightweight risk/complexity tags (no false time estimates).
- **Review upgrades**: split/unified diff toggle, syntax highlighting, inline saved review comments, file search/filter, stale-diff detection, hunk-level compare, and word wrap.
- **GitHub workflow**: import issues into planning, update PR descriptions/status from tasks, sync PR checks/review comments, optional auto-PR for approved work, and template GitHub Actions integration.
- **Git safety tools**: task branch cleanup, revert task, commit history view, compare branch/run diffs, rerun a task with a different model and compare outcomes, and recovery guidance for conflicts.
- **Checkpoints**: snapshot/restore before approval or after a failed run.

### 0.9 — Ecosystem, automation, and UX

- **MCP expansion**: streamable HTTP/SSE transport, scoped tokens, resources/prompts for PRDs/tasks/diffs, and tools for preview/deploy/review/search/diagnostics.
- **Plugin dev kit**: adapter/deploy-provider templates, test harness, example plugins, plugin config UI (list/validate/enable/disable), capability/permission manifest (file/network/process declarations), and clear security notices; no automatic remote marketplace.
- **Chat upgrades**: terminal chat (`eka chat`/`eka ask`) sharing tool approvals with web chat, slash commands, file/task/run mentions, and project rules/memory file support (`EKA.md`/`AGENTS.md`).
- **Agent controls**: per-task model routing (cheap planner vs strong coder vs reviewer), provider fallback, budget/time caps per run/task/project, hard budget caps and alerts, custom prompt profiles, and optional reviewer-agent pass.
- **Deploy upgrades**: post-deploy health checks, automatic rollback on failed health check, task preview deployments, deployment compare (env/config/diff), deployment tags/versions, self-hosted/Docker provider, and deploy scheduling.
- **Preview upgrades**: screenshot snapshots and visual diff, simultaneous multi-app previews, console/error/network overlay, device presets, and log download.
- **Onboarding and templates**: guided first-run checklist, one-click demo project, custom templates from an existing repo, template gallery with previews, and empty-state next actions.
- **UI/UX polish**: project health/next-best-action dashboard, interactive dependency graph and timeline/Gantt view, keyboard shortcut sheet, global search across projects/tasks/runs/logs/docs/errors, notification/approval inbox, pin/favorite projects and tasks, run timeline with per-step cost/tokens/duration, virtualized logs, better empty/loading/error states and per-page error boundaries, safe dashboard/layout presets for the `Custom UI` slot, theme accents/density/high-contrast, and resizable panels.
- **Mobile/private LAN polish**: PWA install, mobile-optimized diff review and approvals, QR code to open the studio URL, connection status, and session/device management (list/revoke devices, rotate token).
- **Accessibility/localization**: WCAG AA contrast/focus/keyboard/screen-reader pass, reduced-motion coverage, Indonesian and English UI (`ekatools-id`), localized dates/errors, and configurable density/theme accents.
- **Cost and analytics**: per-provider/model/task/step cost breakdown, budget forecast/alerts/hard caps, and exportable reports; keep analytics local-only.
- **Audit and secrets**: audit-log viewer with filters/export; pre-run secrets scan and environment diff.
- **Automation hooks**: project lifecycle scripts/hooks (before/after run, on approval, on deploy), webhooks, scheduled/continuous jobs, and CI automation recipes.
- **Performance**: route-level web code splitting (current JS bundle is ~927 kB), virtualized logs/diffs, incremental module scanning, cached project detection, and SQLite tuning for large projects.
- **Backup/portability**: scheduled local backups, backup verification, restore dry-run, workspace export/import, and full project archive export with restore preview.

### 1.0 — Stable release gate

- Freeze CLI/API/config/plugin contracts with documented compatibility and deprecation policy; snapshot tests for every contract.
- Prove database migrations, backup/restore, and upgrade/downgrade behavior on historical projects.
- Run the complete pending manual matrix: live providers, real MCP harnesses, real phone on private LAN, real Docker, clean installs, and live deploy/rollback.
- Complete security review, threat model update, diagnostics/audit checks, and release checklist with all required rows `PASS`.
- Ship localization and polished onboarding/docs before tagging stable `1.0.0`.

## Post-1.0 candidates

- Team/remote collaboration and multi-user auth (would need a separate security model).
- Cloud sync or hosted workspace (conflicts with local-first defaults; only as an explicit opt-in).
- Hosted plugin marketplace and signed plugin registry.
- Windows native filesystem/process support beyond WSL.
- Additional deploy providers, issue trackers, and language ecosystems.

## Current maintenance

- Keep `docs/` and the CLI command registry in sync (CI verifies documentation commands).
- Retention: compact old run events and prune old logs automatically on server start.
- Security: keep the threat model in `docs/security.md` current with adapter and server changes.

Items on this page are intentions, not commitments. Priorities can change based on user reports.
