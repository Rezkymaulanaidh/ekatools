# Changelog

All notable changes to ekatools are documented here. Versions follow semver;
`0.x` releases may break with notice.

## 0.1.0 — 2026-12-22

First beta release. ekatools turns an idea into a versioned plan, executes
tasks with an agent in isolated git worktrees, and walks you through review,
preview, and deploy. All state lives under `.ekatools/` in your project. No
telemetry, no account, no cloud component.

### Added

- **Planning.** `eka init` creates a project and detects your stack; `eka plan`
  generates a PRD, a stack decision, and a dependency-ordered task list from
  one sentence. Every artifact is versioned, editable, and exportable as
  Markdown or JSON (`eka export`). Works with OpenAI, Anthropic, Google,
  OpenRouter, Groq, Mistral, and a local Ollama.
- **Execution.** Each task gets its own git branch and worktree
  (`eka task start`). The built-in agent loop reads, writes, and runs commands
  under a tool policy with budget and step guards; external agents
  (`opencode`, `claude`, `cursor-agent`, `aider`) run through adapters with the
  same event stream. Every step is logged and replayable (`eka logs`, `eka
  runs`).
- **Review.** `eka review` shows the diff with per-hunk decisions. Approve
  everything, a subset of hunks, request changes, or reject. Approval is
  idempotent and recorded with a merge SHA.
- **Preview.** `eka preview` starts the dev server for a task worktree on a
  free port and proxies it (HTTP and WebSocket) inside the studio, so you can
  click through the change before approving it.
- **Deploy.** `eka deploy` ships the built app to Vercel, Netlify, or
  Cloudflare Pages with preflight checks, streamed logs, and explicit
  confirmation. `eka deploy rollback` restores a previous deployment; ekatools
  never deletes a deployment record.
- **CLI.** `eka` covers the full loop with stable `--json` output and
  documented exit codes (`docs/cli.md`). `eka doctor` checks your runtime,
  project, provider keys, agent CLIs, and deploy tokens with remediation hints.
- **API and web studio.** A loopback-only API (`docs/api.md`) mirrors every
  CLI action, with SSE event streams. The web studio shows the task board,
  run timeline, diff review, previews, and deploy history, plus task-graph and
  module-map diagrams (`eka graph`).

### Security

- The studio server binds to `127.0.0.1` only, requires a per-session token,
  and rejects foreign origins and CSRF-less mutations.
- The built-in agent denies destructive commands (`rm -rf /`, `sudo`,
  `curl | sh`, force pushes) and path escapes by default; every denial is
  logged. Policy is editable per project.
- Secrets are redacted from run logs, events, and exports; exports abort if a
  known secret appears. API keys are stored locally with `0600` permissions and
  shown masked everywhere.
- Deploy tokens are injected into the deploy child process only, never into
  agent runs, and never logged.
- See `docs/security.md` for the threat model and limitations.

### Known limitations

- The compiled binary is ~157 MB (Bun compile baseline), above the 60 MB
  budget. Run from source with Bun if size matters.
- External agent adapters are not a sandbox: they run with your full user
  privileges.
- Previews run from a task worktree only; a base-branch preview toggle is not
  available yet.
- Windows native is not supported; use WSL.
- Rollback is P1: it uses the provider API and has only been tested against
  stub CLIs, not real provider accounts.
- Desktop notifications (F-29) are not implemented.

### Migration notes

- **From a `0.0.x` dev build:** run `eka doctor` first, then start `eka open`
  as usual. The SQLite database migrates automatically on boot; your projects,
  tasks, runs, and approvals are preserved. A schema-version mismatch with a
  newer build is detected and left untouched (no downgrade).
- **From 0.1.0-beta tags:** no action needed; the schema is current.
- Deployment history gains a `rollback_of` column automatically; existing
  rows keep `rollback_of = NULL`.

### Release communication

- Demo: see the "60-second demo" section in `README.md`.
- Full acceptance evidence: `docs/release-checklist.md`.
- License: ekatools Source-Available License v1.0 (Free to Use, Not for Sale).
  See `LICENSE` and `docs/license-faq.md`.
