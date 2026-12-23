# Roadmap

This mirrors Section 25 of `plan.md`. Version `0.2.0` adds the web control panel: a beginner-friendly settings UI for provider keys, custom providers, models, budget, safety policy, preview, deploy, and live file persistence. The `0.1.x` line delivered the MVP loop: planning, built-in and external agents, review, preview, deploy, and hardening.

## After MVP

| Version | Focus |
|---|---|
| 0.2 | Web control panel: beginner-friendly settings UI, provider keys, custom providers, live project-file persistence (shipped) |
| 0.3 | Rollback hardening (real providers), PR creation, notifications, project templates, multi-project support |
| 0.4 | Continuous mode (build the queue), Docker sandbox option |
| 0.5 | Module-map visualization, monorepo multi-app preview, plugin API for adapters and deploy providers |
| 1.0 | Stable API, migration guarantees, localization (`ekatools-id`) |

## Current maintenance

- Keep `docs/` and the CLI command registry in sync (CI verifies documentation commands).
- Retention: compact old run events and prune old logs automatically on server start.
- Security: keep the threat model in `docs/security.md` current with adapter and server changes.

Items on this page are intentions, not commitments. Priorities can change based on user reports.
