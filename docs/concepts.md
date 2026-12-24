# Concepts

ekatools is a local-first build studio. This page explains the objects you work with and how they relate. The loop:

```text
idea → plan → build → review → preview → deploy → repeat
```

## Projects

A project is a directory with a `.ekatools/` state folder. `eka init` creates:

```text
.ekatools/
├── project.json     # project config: id, name, base branch, model, policy, budget
├── state.db         # SQLite: projects, artifacts, tasks, runs, events, deployments
├── .env.local       # provider keys and session token (mode 0600, gitignored)
├── worktrees/       # one git worktree per active task
└── runs/<runId>/    # run logs
```

All state is local. Nothing is sent anywhere except the model requests you configure (BYOK).

## Artifacts and versions

Planning produces three artifacts, each versioned:

- **PRD** — problem, users, jobs, scope, non-goals, and acceptance criteria. Requirements have stable IDs (`R-01`, ...).
- **Stack** — the recommended stack with rationale, alternatives, and rejected options.
- **Tasks** — the dependency-ordered task graph.

Every edit or regeneration creates a new version; old versions are kept and readable. Editing an artifact marks dependent tasks stale so you can regenerate them deliberately. Read artifacts with `eka export --format json`, the API (`GET /api/artifacts/:id`), or the studio.

## Tasks and dependencies

Tasks are the unit of execution. Each task has:

- an ID (`T-01`, `T-02`, ...), title, description, and testable acceptance criteria
- `dependsOn` — tasks that must finish first; the graph is acyclic by construction
- `requirementIds` — links back to PRD requirements
- `filesHint` — suggested files to touch
- priority (1–3) and an estimated number of agent runs

`eka board` shows the board with statuses (`backlog`, `ready`, `blocked`, `running`, `review`, `changes`, `done`, `failed`, `cancelled`) and what blocks each task. `eka runs [taskId]` lists the runs that touched it.

## Worktrees and branches

Before an agent touches code, ekatools creates an isolated git worktree inside `.ekatools/worktrees/<taskId>` on a local branch `eka/<taskId>-<slug>`, based on the recorded base commit. The main checkout is never modified while the agent works, multiple tasks can run in parallel, and nothing is pushed anywhere unless you explicitly create a GitHub pull request during approval.

After approval the approved hunks are applied to the target branch (squash by default, or `merge`, `rebase`, `patch-only`), the worktree is removed, and the branch is deleted or kept per your flags. When you create a pull request during full approval, the task branch is pushed to `origin` and an open GitHub PR is created or reused before the local merge. `eka task clean` removes leftovers from completed tasks; `eka task recover <taskId>` re-attaches a worktree whose run was interrupted.

## Runs

A run is one execution of a task by an agent (built-in loop or an external adapter). A run records the agent, model, status (`queued`, `running`, `succeeded`, `failed`, `cancelled`, `interrupted`), token usage, cost estimate, step count, and exit code. Every tool call, command output chunk, and status change is a persisted event, so `eka logs <runId>` replays history and `GET /api/runs/:id/events` streams it live with resume support.

Runs stop deterministically: step limit (default 40, hard cap 100), token budget (default 200k per run), per-command timeout (300s), or a repeated-identical-tool-call detector.

Opt-in desktop notifications (`notifications.desktop` in project config, off by default) send a best-effort local notification when a run finishes and awaits review, fails, or is cancelled. They use `notify-send` on Linux and `osascript` on macOS; unsupported systems or missing binaries are skipped silently.

## Policy

The policy layer decides which tools and shell commands an agent may run. It is configured per project under `policy` in `.ekatools/project.json`:

- `mode`: `strict` (allowlist only), `standard` (default: deny patterns win, then allowlist, then allow), or `permissive`
- `deny`: patterns that are always denied (built-ins also cover `sudo`, `rm -rf /`, force push, `curl | sh`, and printing secret env vars)
- `allow`: commands that may run without confirmation
- `requireConfirmation`: commands that pause for you

Denials are visible in the event stream (`tool.denied`) and in `eka logs`. Path traversal outside the worktree is denied for file tools. Secret values are redacted from outputs before storage. See [docs/security.md](security.md) for the threat model and the limits of adapter isolation.

## Diff review and approval

After a run, the task is in `review`. `eka review <taskId>` computes the diff against the recorded base commit (not the moving branch tip, so review stays stable) and shows per-file hunks. Approval options:

- `--approve` everything, or `--decisions` for a JSON array of `{path, hunks}` choices
- `--request-changes "note"` feeds the note back to the same worktree for another iteration
- `--reject` cancels the task and cleans up the worktree and branch

Approval is atomic: either the approved patch applies and commits, or nothing changes. Every state change is written to the audit trail (`eka audit <taskId>`).

Full approval can also open a GitHub pull request with `eka review <taskId> --approve --create-pr`, the review-screen checkbox, or `POST /api/tasks/:id/approve` / `POST /api/tasks/:id/pull-request`. This requires a GitHub `origin` remote, committed task changes, an authenticated `gh` CLI, and full approval (partial `--decisions` and `patch-only` are rejected). The branch is pushed and an existing open PR is reused when present; PR metadata is stored in project settings and `pull_request.created` is written to the audit trail. The PR is created before the local merge, so a failed PR leaves the task unmerged.

## Preview

`eka preview start --task <taskId>` runs the task worktree's dev server (framework detection picks the command; you can pin one in project config) on a free loopback port and proxies it at `http://127.0.0.1:4321/preview/<previewId>`. The preview serves the unmerged code, so you can test exactly what the diff contains before approving. Dependencies are installed only when you pass `--install`. Previews stop on request, on idle timeout (default 60 minutes), or when the ekatools process exits.

`eka preview start --base` (or the **Base branch** toggle in the live preview screen) starts the detected dev server from the current project checkout — usually `main`/`master` — without a task worktree. This is useful for checking the base app before starting task work, and uses the same proxy, log, idle-timeout, and explicit `--install` rules.

## Deploy

`eka deploy --provider <provider>` runs a preflight (token present and valid, CLI available, branch and commit SHA, build command, output directory, required env vars, dirty-tree warning), shows the target, and asks for confirmation. `--yes` skips the prompt in CI but still prints the target. Build logs stream to the terminal and are stored under `.ekatools/deployments/`. Rollback calls the provider restore API and records a new deployment row with `rollback_of`, keeping the original history. Deployment history and rollback are covered in [docs/deploy.md](deploy.md).

## Exports

`eka export --format markdown` writes the plan as human-readable Markdown (`docs/plan/` by default); `--format json` writes a schema-valid JSON bundle. `--dry-run` reports files without writing them. Exports are scanned for known secret values before being written.
