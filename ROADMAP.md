# Roadmap

This mirrors Section 25 of `plan.md`. Version `0.1.0` is the MVP beta: planning, built-in and external agents, review, preview, deploy, and hardening are implemented.

## After MVP

| Version | Focus |
|---|---|
| 0.2 | Rollback hardening (real providers), PR creation, notifications, project templates, multi-project support |
| 0.3 | Continuous mode (build the queue), Docker sandbox option |
| 0.4 | Module-map visualization, monorepo multi-app preview |
| 0.5 | Plugin API for adapters and deploy providers |
| 1.0 | Stable API, migration guarantees, localization (`ekatools-id`) |

## Current maintenance

- Keep `docs/` and the CLI command registry in sync (CI verifies documentation commands).
- Retention: compact old run events and prune old logs automatically on server start.
- Security: keep the threat model in `docs/security.md` current with adapter and server changes.

Items on this page are intentions, not commitments. Priorities can change based on user reports.
