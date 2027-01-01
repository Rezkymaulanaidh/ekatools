# Architecture

ekatools is a local-first build studio. One long-running local server owns state, the CLI talks to the same code paths directly or through the local HTTP API, and the browser UI is a client of that API. Nothing leaves the machine except model requests and deploy provider calls configured with your own keys.

## Monorepo layout

| Package | Responsibility |
|---|---|
| `packages/shared` | Zod schemas, DTO types, error model, `RunEvent` union |
| `packages/core` | SQLite schema and migrations, repositories, planning, built-in agent loop, adapters, worktrees, previews, deploy engine, export, retention |
| `packages/server` | Hono API on loopback, auth/CSRF/origin guards, SSE streams, preview proxy, run registry and project starter |
| `packages/cli` | `eka` command tree; local database commands and daemon-backed commands |
| `packages/web` | Studio UI served as static assets by the server |
| `e2e` | End-to-end CLI flows run in CI |

## Data flow

```
idea ──> plan (PRD, stack, tasks) ──> task worktree ──> run (agent loop or adapter)
                                                       │
                              persisted RunEvents + artifacts + file changes
                                                       │
              review/approve ──> merge ──> preview ──> deploy ──> audit trail
```

All state lives under `.ekatools/` in the project root:

- `project.json` — project identity and configuration.
- `state.db` — SQLite database (WAL mode) holding projects, artifacts, tasks, runs, events, approvals, previews, deployments, env vars, usage, verification evidence/checks, review comments, locks/merge queue, checkpoints, plan variants, and ADRs.
- `workspace/` — exported Markdown docs and managed blocks.
- `worktrees/` — one git worktree per active task.
- `previews/` and `deployments/` — preview state and deployment logs.
- `.env.local` — local secrets such as the dashboard session token, written with restrictive permissions.

## Execution model

A task always runs in an isolated git worktree on its own branch. The built-in loop and every external adapter produce the same normalized `RunEvent` stream, which is persisted to `run_events` with a per-run sequence number. The server's `RunRegistry` serializes persistence, fans out live events to SSE subscribers, and records the terminal run status and task transition. Runs can be replayed after a restart from persisted events.

The built-in agent goes through a policy layer before every tool call. Path traversal, destructive commands and secret exfiltration are denied by default; tool output is redacted before storage. External agent CLIs are separate processes and are isolated only at the worktree and environment boundary — see [security.md](security.md).

## API and auth

The server binds loopback only (`127.0.0.1` or `localhost`) and rejects external `Origin` headers. Every `/api/*` request requires the session bearer token; mutating requests also require the CSRF cookie/header pair. Responses and errors use a stable envelope (`toErrorResponse`) with request ids.

## Retention and maintenance

`run_events` older than 30 days are compacted into `runs.summary` unless the run is pinned. Log files under `.ekatools/deployments` and `.ekatools/previews` are pruned oldest-first to 200 MB per project. Retention runs on server start and is available manually through `eka db prune`, alongside `eka db vacuum` and `eka db export`.
