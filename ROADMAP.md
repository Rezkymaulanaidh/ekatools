# Roadmap

This mirrors Section 25 of `plan.md`. Version `0.6.0` (release preparation; not yet tagged or published) repairs MCP setup with an installer for OpenCode, Claude Code, Codex, and Cursor, adds opt-in private-LAN studio access with read-only Settings status, and delivers module-map export with truncation warnings, monorepo multi-app previews, and a user-level plugin API for adapters and deploy providers. Version `0.5.0` (released as prerelease) added a visual `DESIGN.md` preview, guided custom planning chat with an editable prompt, canonical Markdown and long-form PRDs with compact board digests, and an `eka mcp` stdio server for harnesses. Version `0.4.4` (released as prerelease) adds project organization, optional `DESIGN.md`, live browser-tab vision for chat, failed task rerun, expanded read-only chat tools, a collapsible sidebar, and a command palette. Version `0.4.3` (released as prerelease) refreshed the web studio, added enlarged/fullscreen AI chat, and fixed same-millisecond chat ordering. Version `0.4.2` (released as prerelease) adds custom Anthropic-protocol providers, editable built-in provider endpoints/models, project archive/delete/backup/recovery, chat session/message archive/delete/export/import, local-only analytics, Light/Dark theme, a disabled `Custom UI (soon)` item, and three project templates. Version `0.4.1` (released as prerelease) is a security hardening release for agent policy, path boundaries, secret redaction, preview proxy isolation, and preview authorization. Version `0.4.0` (released as prerelease) adds continuous mode with a durable queue, pause/resume/stop, recovery, and guarded auto-approval, plus an opt-in Docker sandbox option for task commands and adapters. Version `0.3.1` (released as prerelease) adds the web AI agent chat, versioned project templates/presets, and multi-project workspace. Version `0.3.0` added GitHub pull request creation from task approval, opt-in desktop notifications, and real-provider rollback/deploy hardening. Version `0.2.x` added the web control panel (provider keys, custom providers, models, budget, safety policy, preview, deploy, live file persistence), installer/update script, embedded web UI in release binaries, and base-branch preview. The `0.1.x` line delivered the MVP loop: planning, built-in and external agents, review, preview, deploy, and hardening.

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
| 0.6.0 | MCP setup repair/installer, private-LAN studio access, module-map export/truncation, monorepo multi-app preview, user-level plugin API for adapters and deploy providers (release preparation; not published) |
| 1.0 | Stable API, migration guarantees, localization (`ekatools-id`) |

## Current maintenance

- Keep `docs/` and the CLI command registry in sync (CI verifies documentation commands).
- Retention: compact old run events and prune old logs automatically on server start.
- Security: keep the threat model in `docs/security.md` current with adapter and server changes.

Items on this page are intentions, not commitments. Priorities can change based on user reports.
