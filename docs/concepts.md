# Concepts

ekatools is a local-first build studio. This page explains the objects you work with and how they relate. The loop:

```text
idea → plan → build → review → preview → deploy → repeat
```

## Projects

A project is a directory with a `.ekatools/` state folder. `eka init` creates:

```text
.ekatools/
├── project.json     # project config: id, name, base branch, model, policy, budget, continuous, sandbox
├── state.db         # SQLite: projects, artifacts, tasks, runs, events, deployments
├── .env.local       # provider keys and session token (mode 0600, gitignored)
├── worktrees/       # one git worktree per active task
└── runs/<runId>/    # run logs
```

The SQLite database contains `projects`, `artifacts`, `artifact_versions`, `tasks`,
`task_dependencies`, `runs`, `run_events`, `tool_calls`, `file_changes`,
`approvals`, `previews`, `deployments`, `env_vars`, `agent_profiles`,
`audit_events`, `settings`, `chat_sessions`, `chat_messages` (with `usage_json`),
`chat_tool_calls` (with `risk_warning`), `analytics_events`,
`verification_runs`, `verification_evidence`, `task_checks`, `review_comments`,
`task_locks`, `merge_queue`, `checkpoints`, `plan_variants`, and `adrs`.

All state is local. Nothing is sent anywhere except the model requests you configure (BYOK).


## Workspace, multiple projects, and templates

The directory where the studio server starts is the workspace root. Its
`.ekatools/state.db` is the workspace registry plus the root project's state.
`POST /api/projects` with a relative `path` registers a nested project in the
same workspace database, while the nested project also gets its own
`.ekatools/project.json` and local `.ekatools/state.db` so standalone CLI
commands work from that folder. The web header project switcher moves between
registered projects, and **Remove from workspace** in the project overview
removes only the registry/state rows after confirmation; project files and local
state are left intact. `eka projects add` / `remove --yes` provide the same
registry operations from the CLI.

Projects can also be archived, which hides them from the active list while
keeping files, chats, and database rows intact; **Archived projects** offers
**Restore**. Local backups are `tar.gz` archives under
`<workspace>/.ekatools/backups/` with an `.ekatools-backup-manifest.json`
manifest. Backups exclude `.git`, `node_modules`, `dist`, `.env.local`,
worktrees, previews, backups, and export output. Restore rejects absolute,
traversal, and link entries in the archive, requires a new or empty target
inside the workspace, refuses already-registered project ids, and registers the
restored project in the active list.

Project templates are versioned presets with seven ids: `next-saas`,
`hono-api`, `vite-spa`, `astro-site`, `fullstack-vite-hono`,
`fullstack-next-sqlite`, and `bun-cli`. Selecting one during `eka init` or
project creation validates the id before writing files, scaffolds minimal local
files, and seeds schema-valid stack and task preset artifacts/tasks for the new
project only. Scaffolding never overwrites existing files.

Local-only analytics are optional and enabled by default. Events are stored in
the workspace SQLite `analytics_events` table, can be viewed in Settings as
totals, a daily chart, and event-type breakdown, exported locally as JSON or
CSV, cleared, or disabled completely. Only whitelisted event types and bounded
scalar payloads are recorded (no prompts, paths, keys, or file contents), and
nothing is uploaded.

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

Runs are durable queue entries: each records `queueSource` (`manual` or `continuous`) and, when cancelled, `cancelReason` (`user` or `continuous_stop`). `POST /api/tasks/:id/run` can return the run as `queued` when the global concurrency cap is full; queued runs keep the task `ready` until dispatched. Cancelling a queued run persists a terminal `run.cancelled` event without signalling a process.

Runs stop deterministically: step limit (default 40, hard cap 100), token budget (default 200k per run), per-command timeout (300s), or a repeated-identical-tool-call detector. If the server restarts with a run still marked `running`, boot reconciliation marks it `interrupted` and its task `failed`; it is never retried silently.

Opt-in desktop notifications (`notifications.desktop` in project config, off by default) send a best-effort local notification when a run finishes and awaits review, fails, or is cancelled. They use `notify-send` on Linux and `osascript` on macOS; unsupported systems or missing binaries are skipped silently.

## Verification and parallel execution

Projects can configure or auto-detect lint/typecheck/test/build commands in the `verification` block. Running a task can execute those checks in the task worktree, persist evidence in `verification_runs` / `verification_evidence`, sync acceptance criteria into `task_checks`, and evaluate `definitionOfDone` (required checks, changed-file limits, coverage delta). Post-run verification can feed failures back to the agent for bounded repair attempts (`verification.autoRepairAttempts`, max 5). `eka verify <taskId>` runs the profile on demand and prints the result.

Execution controls live in the `execution` block: `maxWipTasks`, `maxConcurrentTasks`, lock TTL, and `mergeQueue`. Runs acquire `task_locks` around active work, conflict warnings surface likely branch collisions, and approved merges can wait in `merge_queue` and be processed in order with `eka queue --run` (or the API/queue helper). Monorepo projects can enable `monorepo` to detect workspace packages, compute affected packages/tests, scope agent context, and run verification per affected package (`eka packages`).

## Continuous mode

Continuous mode is an opt-in, persistent server-side scheduler in the running studio (`eka open`). A project has `continuous.enabled` and `continuous.autoApprove` (both default `false`) in `.ekatools/project.json`, plus a paused flag in SQLite. The scheduler promotes ready tasks, queues eligible ready tasks, and dispatches the oldest queued runs while active runs are below `maxConcurrentRuns` (default `2`, configurable with `EKA_MAX_CONCURRENT_RUNS` from `1` to `16`). Manual runs share the same global queue and concurrency cap.

- **Start / pause / resume / stop** are available from the web header and board, the API (`/api/projects/:id/continuous/...`), and `eka continuous status|start|pause|resume|stop`. Pause stops new automatic work while active runs continue and queued continuous runs wait. Stop disables continuous mode and cancels queued continuous runs with reason `continuous_stop`; active runs and manual queued runs are unaffected.
- **Recovery.** Server boot reconciles `running` runs to `interrupted` and their tasks to `failed`, while queued runs survive. A task is auto-enqueued only when it has no prior run or only prior continuous queued runs cancelled by Stop; explicit retries use the normal run action.
- **Guarded auto-approval.** When enabled and `continuous.autoApprove` is true, a task in `review` can be auto-approved once per successful run only if every changed path fits the allowlist (`docs/**`, `*.md`, test fixture directories) and none match hard exclusions such as `package.json`, lockfiles, CI configs, or `.env*`; it uses the normal full squash approval path. Skipped or failed checks leave the task in `review`.

See [docs/continuous.md](continuous.md) for full scheduling, queue, audit, and security semantics.

## Policy

The policy layer decides which tools and shell commands an agent may run. It is configured per project under `policy` in `.ekatools/project.json`:

- `mode`: `strict` (allowlist only), `standard` (default: deny patterns win, then allowlist, then allow), or `permissive`
- `deny`: patterns that are always denied (built-ins also cover `sudo`, `rm -rf /`, force push, `curl | sh`, and printing secret env vars)
- `allow`: commands that may run without confirmation
- `requireConfirmation`: commands that pause for you

Denials are visible in the event stream (`tool.denied`) and in `eka logs`. Path traversal outside the worktree is denied for file tools. Secret values are redacted from outputs before storage. The built-in deny floor (such as `sudo`, destructive `rm -rf`, force push, and `curl | sh`) cannot be overridden by project policy. See [docs/security.md](security.md) for the threat model and the limits of adapter isolation.

## Docker sandbox

Projects can opt into `sandbox.mode: "docker"` with a locally available `image`, optional `network` (`none` by default, or `bridge`), and an `envAllowlist` of host environment variable names. Built-in `run_command` tool calls and external adapter processes then run in ephemeral Docker containers with the task worktree writable, a read-only container root, dropped capabilities, no Docker socket, and no host environment except explicitly allowlisted names. Host file tools, the agent loop, model API calls, previews, deploys, web chat, and the studio server stay on the host. Docker mode never pulls an image automatically; missing Docker/daemon/image fails clearly with `SANDBOX_UNAVAILABLE`. See [docs/sandbox.md](sandbox.md) for requirements, flags, cleanup, and threat-model limitations.

## Web AI agent chat

The floating web chat panel keeps project-scoped or workspace-scoped sessions
in the same database. A project session has `project_id` set; workspace sessions
use `NULL`. Each user message starts an assistant turn that streams thinking
and text deltas, then executes sequential tool calls through a broker. The six
tools are `read_file`, `list_dir`, `search_files`, `write_file`, `edit_file`,
and `run_command`. Every tool call is recorded in `chat_tool_calls` with its
validated, immutable input, scope (`inside_project` or `outside_project`), risk
warning, decision, and status, and waits for an explicit per-call approval.
There is no approve-all or remembered approval. `run_command` goes through the
project policy, including the non-overridable built-in deny floor. Tool output
and command output are secret-redacted, capped, and command execution is
cancellable. On restart, interrupted streaming messages and turns are recovered
so stale or already-decided tool-call decisions return
`CONFLICT_CHAT_TOOL_CALL`. Project-scoped tool activity also writes project
audit events; workspace sessions keep their tool-call rows without a project
audit target.

Chat is **not a sandbox**: approved tools and commands run on the server
machine with the server user's permissions. See [docs/chat.md](chat.md) for the
full chat guide and limitations.

## Diff review and approval

After a run, the task is in `review`. `eka review <taskId>` computes the diff against the recorded base commit (not the moving branch tip, so review stays stable) and shows per-file hunks. Approval options:

- `--approve` everything, or `--decisions` for a JSON array of `{path, hunks}` choices
- `--request-changes "note"` feeds the note back to the same worktree for another iteration
- `--reject` cancels the task and cleans up the worktree and branch

Approval is atomic: either the approved patch applies and commits, or nothing changes. Every state change is written to the audit trail (`eka audit <taskId>`).

Review diffs can be rendered unified or split, filtered by path/glob, wrapped to a column width, compared hunk-by-hunk across two task diffs, and annotated with saved inline comments (`review_comments`) that are marked stale when their file/hunk/line disappears from the current diff. The CLI exposes these through `eka review` flags and the web `TaskReviewView` surface.

Tasks can also be snapshotted with `checkpoints`, reverted (`eka task revert --confirm`), inspected for history/branch comparison, and compared across model-swap reruns (`eka runs compare`). `eka plan` upgrades add `plan_variants`, ADRs (`adrs`), traceability, PRD version diff, and task graph edits. `eka github` adds issue import, generated PR bodies, sync definitions, and optional `github.autoPullRequest` on full approval.

Full approval can also open a GitHub pull request with `eka review <taskId> --approve --create-pr`, the review-screen checkbox, or `POST /api/tasks/:id/approve` / `POST /api/tasks/:id/pull-request`. This requires a GitHub `origin` remote, committed task changes, an authenticated `gh` CLI, and full approval (partial `--decisions` and `patch-only` are rejected). The branch is pushed and an existing open PR is reused when present; PR metadata is stored in project settings and `pull_request.created` is written to the audit trail. The PR is created before the local merge, so a failed PR leaves the task unmerged.

## Preview

`eka preview start --task <taskId>` runs the task worktree's dev server (framework detection picks the command; you can pin one in project config) on a free loopback port and proxies it at `http://127.0.0.1:4321/preview/<previewId>`. The preview serves the unmerged code, so you can test exactly what the diff contains before approving. Dependencies are installed only when you pass `--install`. Previews stop on request, on idle timeout (default 60 minutes), or when the ekatools process exits.

`eka preview start --base` (or the **Base branch** toggle in the live preview screen) starts the detected dev server from the current project checkout — usually `main`/`master` — without a task worktree. This is useful for checking the base app before starting task work, and uses the same proxy, log, idle-timeout, and explicit `--install` rules.

## Deploy

`eka deploy --provider <provider>` runs a preflight (token present and valid, CLI available, branch and commit SHA, build command, output directory, required env vars, dirty-tree warning), shows the target, and asks for confirmation. `--yes` skips the prompt in CI but still prints the target. Build logs stream to the terminal and are stored under `.ekatools/deployments/`. Rollback calls the provider restore API and records a new deployment row with `rollback_of`, keeping the original history. Deployment history and rollback are covered in [docs/deploy.md](deploy.md).

## Exports

`eka export --format markdown` writes the plan as human-readable Markdown (`docs/plan/` by default); `--format json` writes a schema-valid JSON bundle. `--dry-run` reports files without writing them. Exports are scanned for known secret values before being written.
