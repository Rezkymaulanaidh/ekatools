# Roadmap

This mirrors Section 25 of `plan.md`. Version `0.4.2` (released as prerelease) adds custom Anthropic-protocol providers, editable built-in provider endpoints/models, project archive/delete/backup/recovery, chat session/message archive/delete/export/import, local-only analytics, Light/Dark theme, a disabled `Custom UI (soon)` item, and three project templates. Version `0.4.1` (released as prerelease) is a security hardening release for agent policy, path boundaries, secret redaction, preview proxy isolation, and preview authorization. Version `0.4.0` (released as prerelease) adds continuous mode with a durable queue, pause/resume/stop, recovery, and guarded auto-approval, plus an opt-in Docker sandbox option for task commands and adapters. Version `0.3.1` (released as prerelease) adds the web AI agent chat, versioned project templates/presets, and multi-project workspace. Version `0.3.0` added GitHub pull request creation from task approval, opt-in desktop notifications, and real-provider rollback/deploy hardening. Version `0.2.x` added the web control panel (provider keys, custom providers, models, budget, safety policy, preview, deploy, live file persistence), installer/update script, embedded web UI in release binaries, and base-branch preview. The `0.1.x` line delivered the MVP loop: planning, built-in and external agents, review, preview, deploy, and hardening.

## After MVP

| Version | Focus |
|---|---|
| 0.2 | Web control panel, installer/update script, embedded web UI in release binaries, base-branch preview (shipped) |
| 0.3 | PR creation, desktop notifications, real-provider rollback and deploy hardening (shipped) |
| 0.3.1 | Web AI agent chat, project templates/presets, multi-project workspace/switcher (shipped) |
| 0.4 | Continuous mode (durable queue, pause/resume/stop, recovery, guarded auto-approval) and opt-in Docker sandbox (shipped) |
| 0.4.1 | Security hardening for agent, preview, export, deploy, and chat boundaries (shipped) |
| 0.4.2 | Provider protocol/endpoint controls, project/chat lifecycle and backups, local-only analytics, Light/Dark theme, three new templates (shipped) |
| 0.5 | Module-map visualization, monorepo multi-app preview, plugin API for adapters and deploy providers |
| 1.0 | Stable API, migration guarantees, localization (`ekatools-id`) |

## Current maintenance

- Keep `docs/` and the CLI command registry in sync (CI verifies documentation commands).
- Retention: compact old run events and prune old logs automatically on server start.
- Security: keep the threat model in `docs/security.md` current with adapter and server changes.

Items on this page are intentions, not commitments. Priorities can change based on user reports.
