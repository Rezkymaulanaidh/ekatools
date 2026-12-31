# CLI reference

Every `eka` command, with flags, exit codes, and JSON output. The command list is generated from the CLI source and verified in CI by `scripts/verify-docs.ts`.

Global flags, accepted by every command:

| Flag | Effect |
|---|---|
| `--json` | Output compact JSON for automation (one JSON document per line for streams) |
| `-v`, `--version` | Print the ekatools version |
| `-h`, `--help` | Command help |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Command or validation error (unknown command, missing task, run failed) |
| `2` | Internal error |
| `3` | Cancelled by the user (deploy/env confirmation declined, key entry cancelled) |
| `4` | Policy denial (`POLICY_SECRET_DETECTED`, `POLICY_DENIED`) |

Errors print `error: <message>` plus a `remediation:` line when available. With `--json`, errors are `{"error":{"code":"...","message":"...","remediation":"..."}}` on stderr.

## eka init

Initialize an ekatools project in the current directory.

```text
eka init [path] [--name <name>] [--idea <text>] [--output-language <lang>] [--template <id>]
```

| Flag | Meaning |
|---|---|
| `[path]` | Project directory (default: current directory) |
| `--name <name>` | Project name (default: directory name) |
| `--idea <text>` | Product idea to plan |
| `--output-language <lang>` | `en`, `id`, or `auto` |
| `--template <id>` | Optional versioned preset: `next-saas`, `hono-api`, `vite-spa`, or `astro-site` |

Human output: project name, project ID, output language, detected framework, package manager, test runner, git state, gitignore update. JSON: `{project, config, detection, gitignoreUpdated, template}`. Templates are validated before writing; scaffold files never overwrite existing files, and seeded stack/tasks artifacts and task rows belong only to the new project. Fails with `CONFLICT_ALREADY_EXISTS` when the directory is already initialized, and `VALIDATION_ERROR` for an unknown template.

## eka projects

Manage projects registered in the current workspace's `.ekatools/state.db`.

```text
eka projects list
eka projects add <path> [--name <name>] [--idea <text>] [--output-language <lang>] [--template <id>]
eka projects remove <id> --yes
```

| Command | Meaning |
|---|---|
| `list` | List workspace projects (human table or JSON `{projects}`) |
| `add <path>` | Register a project folder relative to the workspace root, scaffold/init its local state, optionally from a template |
| `remove <id> --yes` | Remove a project from the workspace registry; confirmation is required, and project files plus local state are never deleted |

`add` JSON returns the init result (`{project, config, detection, gitignoreUpdated, template}`). `remove` JSON returns `{removed: true, projectId, rootPath}`. Without `--yes`, `remove` exits `1` with `CONFIRMATION_REQUIRED`. Duplicate paths fail with `CONFLICT_ALREADY_EXISTS`.

## eka doctor

Check runtime, project, database, permissions, plugins, providers, and agent CLIs.

```text
eka doctor [--fix]
```

| Flag | Meaning |
|---|---|
| `--fix` | Apply safe local fixes: migrate a pending project database with a pre-migration backup, tighten `.ekatools/.env.local` to `0600`, and add the managed `.ekatools/` `.gitignore` block for initialized Git projects. Never installs tools or initializes a missing project. |

Prints one line per check with status (`✓`, `!`, `✗`) and a remediation when failing. Checks: Bun >= 1.5, Git >= 2.30, project initialization, SQLite database schema (up to date, pending migrations, missing, or `DATABASE_INCOMPATIBLE` for newer databases), `.ekatools/.env.local` permissions (`0600` expected), loaded user plugins (load/config errors fail the `plugins` check with remediation), each model provider key (including OS keychain-backed keys), Ollama reachability, agent CLIs detected through the active plugin registry (`opencode`, `claude`, `cursor-agent`, `aider`, plus plugin adapters), deploy tokens. Exits `1` when any check fails (warnings do not fail). `--fix` reports applied fixes in human output and in JSON; without `--fix` nothing is modified. JSON: `{ok, version, checks: [{id, label, status, detail, remediation?}], fixes?: string[]}` (`fixes` is present when `--fix` is used).

## eka diagnostics

Write a redacted local diagnostics bundle for bug reports.

```text
eka diagnostics [--out <file>] [--include-logs] [--json]
```

| Flag | Meaning |
|---|---|
| `--out <file>` | Write the bundle to this path instead of `.ekatools/diagnostics-<timestamp>.json` |
| `--include-logs` | Include redacted tails of project `.log` files (up to 20 recent files, 8 KiB each) |
| `--json` | Print a machine-readable summary instead of human text |

The bundle file is written with mode `0600` and contains `{generatedAt, toolVersion, platform, node, project?, database?, doctor, logs?}`. It runs the same checks as `eka doctor` (without `--fix`), summarizes project detection and database schema state, and never includes raw `.env` contents or environment variables. Known secret values, token patterns, key-like assignments, URL credentials, and the absolute home directory path are redacted on a best-effort basis; review the file before sharing. JSON output for the command itself is `{path, bytes, generatedAt, toolVersion}`.

## eka upgrade

Check for or install the latest ekatools release.

```text
eka upgrade [--check] [--channel <channel>] [--dry-run]
```

| Flag | Meaning |
|---|---|
| `--check` | Compare the installed version with the latest GitHub release without installing anything |
| `--channel <channel>` | `pre-release` (default) or `release` (aliases follow `install.sh`); falls back to `EKA_CHANNEL` |
| `--dry-run` | Print the official `install.sh` command without executing it |

`--check` only reads GitHub release metadata and never modifies the binary. Output: `{current, latest, updateAvailable, newerInstalled, channel, installCommand}`. Without `--check`, the command performs the same check and then delegates to the official `install.sh` on the selected channel; it refuses to run from a source checkout and never downgrades an installed version that is newer than the channel's latest release. `--dry-run` works from source and returns `{...check, dryRun: true, updated: false}` without running the installer. A real run returns `{current, latest, updateAvailable, newerInstalled, channel, installCommand, dryRun: false, updated, installerOutput?}`; `updated` is `false` when already up to date. The official installer still enforces checksum verification and the downgrade guard. `EKA_REPOSITORY` overrides the default `Rezkymaulanaidh/ekatools` repository.

## eka queue

List, enqueue, or process approved task merges for parallel execution.

```text
eka queue [taskId] [--run] [--strategy <strategy>] [--json]
```

With no arguments the merge queue is listed. Passing `taskId` enqueues an active review task (default strategy `squash`). `--run` processes queued merges in order; a failed item records its error and leaves the target branch unchanged. The command reports queued, running, merged, failed, and cancelled items. Task locks are acquired around scheduler and manual runs, with WIP and per-project concurrency limits read from the `execution` block of `.ekatools/project.json`.

## eka verify

Detect and run the project verification profile for a task, persist evidence, and evaluate the definition of done.

```text
eka verify <taskId> [--list] [--json]
```

| Flag | Meaning |
|---|---|
| `--list` | Show the resolved verification commands without running them |

The profile comes from `verification.commands` in `.ekatools/project.json`; when empty, commands are detected from `package.json` scripts, `tsconfig.json`, and the detected test runner. When `monorepo.enabled` is true, detected commands are resolved per affected workspace package (each runs in its package directory), using the task's changed files and `filesHint`; set `monorepo.affectedOnly: false` to run every package. Each command runs in the task worktree (or project root) with its configured timeout, and evidence is recorded in the project database. Acceptance criteria become `task_checks`; matching automated checks are linked and marked passed. The definition-of-done check verifies required check kinds, changed-file limits, and coverage delta against the previous verification run, and reports unmet reasons. JSON output is `{commands, run, evidence, checks, definitionOfDone}`. The command exits `1` after printing results when the verification run fails.

## eka packages

Detect monorepo workspace packages, their dependency graph, and affected packages or tests.

```text
eka packages [--task <taskId>] [--changed <files>] [--json]
```

| Flag | Meaning |
|---|---|
| `--task <taskId>` | Evaluate affected packages from the task worktree changes and `filesHint` |
| `--changed <files>` | Comma-separated changed files to evaluate |

Detection uses explicit `monorepo.packages` in `.ekatools/project.json`, then `package.json` workspaces or `pnpm-workspace.yaml`, then a bounded scan of `apps/*`, `packages/*`, and `workspaces/*`. Package roles are `app` (under `apps/` or with `dev`/`start`/`preview` scripts), `package` (under `packages/` or `libs/`), or `workspace`. Dependencies are resolved from `dependencies`, `devDependencies`, `peerDependencies`, and `optionalDependencies`; affected packages propagate through reverse workspace dependencies, and root build/config changes (such as `package.json` or lockfiles) affect every package. JSON output: `{rootPath, detected, source, packages, changedFiles, affected, affectedTests}` where `affectedTests` lists affected packages that define a `test` script. When `monorepo.enabled` is on, `eka verify`, post-run verification, and the agent prompt context use the same graph: prompts include a scoped monorepo context, and packages without a `monorepo.affectedOnly` match are skipped.

## eka plan

Generate PRD, stack, and tasks for the project.

```text
eka plan [--model <provider/model>] [--regenerate] [--idea <text>]
```

| Flag | Meaning |
|---|---|
| `--model <provider/model>` | Override the planner model, e.g. `openai/gpt-4.1` |
| `--regenerate` | Regenerate existing artifacts instead of stopping when the plan is complete |
| `--idea <text>` | Override the stored project idea |

Model resolution order: `--model`, then `config.model.planner` in `.ekatools/project.json`, then `EKA_MODEL`, then the first configured provider with a default model. Without any key or model, exits `1` with `AUTH_NO_MODEL_CONFIGURED`. Human output: artifact versions, task count, model, usage summary. JSON: `{projectId, model, artifacts: {prd, stack, tasks}, tasks, topologicalOrder, staleTaskIds, usage, generated}`.

### eka plan edit

Edit a stored artifact in `$EDITOR`.

```text
eka plan edit <artifact>
```

`<artifact>` is `prd`, `stack` or `tasks`. The artifact is written to a temporary JSON file, opened with `$EDITOR` (or `$VISUAL`), validated against its schema, and saved as a new version; dependents are marked stale. JSON: `{artifact, staleTaskIds}`.

### eka plan traceability

Show the requirement-to-task traceability matrix for the current plan.

```bash
eka plan traceability
```

Matches each PRD requirement (legacy JSON or Markdown PRD) to tasks whose `requirementIds` include it. JSON: `{projectId, requirements: [{requirementId, statement, priority, taskIds, covered}], tasks: [{id, title, status, requirementIds, risk, complexity}], uncoveredRequirements, tasksWithoutRequirements, coveredRequirements, totalRequirements}`.

### eka plan diff

Compare two saved versions of the PRD artifact.

```bash
eka plan diff --from 1 --to 2
```

| Flag | Meaning |
|---|---|
| `--from <version>` | Older PRD version (defaults to the previous version) |
| `--to <version>` | Newer PRD version (defaults to the current version) |

JSON: `{artifactId, fromVersion, toVersion, from: {version, source, createdAt}, to: {version, source, createdAt}, added, removed, changed, lineChanges: {added, removed}}`.

### eka plan variants

Save snapshots of the complete plan and switch between them.

```bash
eka plan variants
eka plan variant-save baseline --label Base --summary "First plan"
eka plan variant-compare baseline tagged
eka plan variant-pick baseline
```

| Flag | Meaning |
|---|---|
| `--label <label>` | (variant-save) short label for the variant |
| `--summary <summary>` | (variant-save) summary shown in variant listings |

`variant-save` snapshots the current PRD, stack and tasks. `variant-compare` reports requirement and task differences (`{left, right, requirements, tasks: {added, removed, changed, leftCount, rightCount}}`). `variant-pick` applies a variant as the current plan (saving new artifact versions and replacing task rows) and marks it `selected` while archiving the previously selected variant. JSON: `variants` list is `{variants}`; save is `{variant}`; pick is `{variant, artifacts, tasks, staleTaskIds}`.

### eka plan import

Import a plan artifact from Markdown or JSON.

```bash
eka plan import plan.md --kind prd
```

| Flag | Meaning |
|---|---|
| `--kind <kind>` | `auto` (default), `prd`, `stack`, or `tasks` |

Markdown input is stored as a Markdown PRD (`kind` must be `auto` or `prd`). JSON input is validated against the selected artifact schema; `auto` detects PRD, stack and tasks by shape, and a bare task array is accepted for `tasks`. Importing a PRD or stack marks all tasks stale; importing tasks validates the task graph against PRD requirement ids and replaces the project tasks. JSON: `{kind, artifact, tasks, staleTaskIds}`.

### eka plan split

Split a planning task into smaller tasks.

```bash
eka plan split T-02 --titles "Status API,Status UI"
eka plan split T-02 --pieces '[{"title":"Status API","risk":"medium"},{"title":"Status UI"}]'
```

| Flag | Meaning |
|---|---|
| `--titles <titles>` | Comma-separated titles for the new tasks (ids auto-allocated) |
| `--pieces <json>` | JSON array of task piece objects (each needs `title`; optional `id`, `description`, `dependsOn`, `requirementIds`, `acceptance`, `filesHint`, `priority`, `estimateRuns`, `risk`, `complexity`) |

The source task is replaced by the pieces; tasks depending on it depend on every piece. JSON: `{artifact, tasks, staleTaskIds, newTaskIds}`.

### eka plan merge

Merge planning tasks into one.

```bash
eka plan merge T-03,T-04 --title "Status tracking"
```

| Flag | Meaning |
|---|---|
| `--id <id>` | Id for the merged task (defaults to the next free `T-xx`; one of the source ids may be reused) |
| `--title <title>` | Title for the merged task |
| `--description <description>` | Description for the merged task |

Dependencies, requirements, acceptance criteria and files are unioned; dependencies on the source tasks are redirected to the merged task; risk and complexity keep the highest tag, priority keeps the lowest, and estimates sum. JSON: `{artifact, tasks, staleTaskIds, mergedTaskId, removedTaskIds}`.

### eka plan depends

Edit a task's dependencies.

```bash
eka plan depends T-02 --add T-01
```

| Flag | Meaning |
|---|---|
| `--add <ids>` | Comma-separated dependency ids to add |
| `--remove <ids>` | Comma-separated dependency ids to remove |
| `--set <ids>` | Comma-separated dependency ids to replace the current set |

At least one flag is required. The edited graph is validated (no cycles, unknown tasks, or self-dependencies). JSON: `{artifact, tasks, staleTaskIds}`.

### eka plan tag

Set or clear risk and complexity tags on a task.

```bash
eka plan tag T-01 --risk high --complexity medium
eka plan tag T-01 --risk none
```

| Flag | Meaning |
|---|---|
| `--risk <level>` | `low`, `medium`, `high`, or `none` to clear |
| `--complexity <level>` | `low`, `medium`, `high`, or `none` to clear |

At least one flag is required. JSON: `{artifact, tasks, staleTaskIds, task}`.

### eka plan adr

Generate architecture decision records from the stack rationale or a single decision.

```bash
eka plan adr
eka plan adr --decision "Use SQLite" --title "Local database" --status accepted
```

| Flag | Meaning |
|---|---|
| `--title <title>` | ADR title |
| `--decision <text>` | Record a single explicit decision instead of deriving from stack rationale |
| `--context <text>` | ADR context (defaults to the first PRD requirement statement) |
| `--consequences <text>` | ADR consequences (defaults to stack risks) |
| `--task <taskId>` | Link the ADR to a task |
| `--status <status>` | `proposed` (default), `accepted`, `rejected`, or `superseded` |

JSON: `{adrs}`. List saved ADRs with `eka plan adrs` (JSON `{adrs}`) and update status with:

```bash
eka plan adr-status adr_123 --status accepted
```

`adr-status` requires `--status <status>`; JSON: `{adr}`.

## eka export

Export the plan as Markdown docs or a JSON bundle.

```text
eka export [--format <format>] [--out <dir>] [--dry-run]
```

| Flag | Meaning |
|---|---|
| `--format <format>` | `markdown` (default) or `json` |
| `--out <dir>` | Output directory, relative to the project root |
| `--dry-run` | Report files without writing them |

JSON: `{format, files: [{path, bytes}], dryRun}`. Exits `1` with `VALIDATION_ERROR` for an unknown format.

## eka config

Manage project config and provider keys.

```text
eka config get [dotPath]
eka config list [dotPath]
eka config set <dotPath> <value>
eka config set-key <provider> [key]
eka config remove-key <provider>
eka config list-keys
```

- `get [dotPath]` prints the merged project config or a nested value (e.g. `model.planner`, `budget.tokensPerRun`). `list [dotPath]` is an alias.
- `set <dotPath> <value>` sets a value (parsed as JSON when possible) and validates the merged config; invalid values exit `1` with `VALIDATION_ERROR`. This includes `continuous.enabled`, `continuous.autoApprove`, `sandbox.mode`, `sandbox.image`, `sandbox.network`, and the `sandbox.envAllowlist` array (for example `eka config set continuous.autoApprove true` or `eka config set sandbox.mode docker`).
- `set-key <provider> [key]` stores a provider key in the OS keychain when one is available (macOS `security`, Linux `secret-tool`) and writes only an `EKA_KEYCHAIN:<provider>` reference to `.ekatools/.env.local` (mode `0600`). If the keychain is unavailable or the write fails, it falls back to storing the key in `.ekatools/.env.local` (mode `0600`). The key argument is optional: when omitted, the CLI reads `EKA_KEY` from the environment, or prompts (hidden input) in a TTY, or reads the first line of stdin. JSON: `{provider, masked, storage}` where `storage` is `keychain` or `env`, plus `fallbackReason` when it fell back.
- `remove-key <provider>` deletes the stored key, including the keychain secret referenced by `.ekatools/.env.local`. JSON: `{provider, removed}`.
- `list-keys` shows each provider's status and masked key. JSON: array of `{provider, envKey, configured, source, masked}`; `source` may be `env`, `project`, `user`, `keychain`, or `missing`.

Supported providers: `openai`, `anthropic`, `google`, `openrouter`, `groq`, `mistral`, `ollama`. Unknown providers exit `1` with `VALIDATION_ERROR`.

## eka open

Start the local studio server and open it in a browser.

```text
eka open [--port <port>] [--host <host|lan>] [--no-open]
```

| Flag | Meaning |
|---|---|
| `--port <port>` | Port to listen on (default `4321`) |
| `--host <host\|lan>` | Bind address: `localhost`/loopback (default `127.0.0.1`), a private LAN IPv4/IPv6 address, or `lan` to auto-detect a private address; `EKATOOLS_HOST` is used when the flag is omitted |
| `--no-open` | Print the URL without launching a browser |

Binds `127.0.0.1` by default. Private-LAN binding is explicit opt-in via `--host`/`EKATOOLS_HOST`, accepts only loopback/private addresses, and is intended for trusted Wi-Fi/hotspot devices (for example a phone). There is no public-internet binding, TLS, or supported port forwarding/tunnel. Bearer token, CSRF (`X-EKA-CSRF` + `eka_csrf` cookie, `SameSite=Strict`), and exact Host/Origin allowlisting remain enforced in private mode; Settings shows read-only web-access status and restart instructions. Writes the session token to `.ekatools/.env.local` so other `eka` commands use the running daemon. The process stays in the foreground; Ctrl-C stops it. The foreground server also runs the persistent continuous scheduler; set `EKA_MAX_CONCURRENT_RUNS` to an integer from `1` to `16` to bound concurrent runs (default `2`; invalid values fall back to `2`). JSON (with `--json`): `{url, urls: [{url, kind: "local"|"private"}], host, mode: "loopback"|"private", port, token}`.

## eka github

Import GitHub issues, generate pull request descriptions, and inspect sync definitions.

```text
eka github issue <reference> [--repo <owner/repo>]
eka github pr-body <taskId> [--title <title>] [--draft]
eka github sync-definitions [--task <taskId>]
```

| Command / flag | Meaning |
|---|---|
| `issue <reference>` | Import an issue as a task using `gh`; accepts `owner/repo#123`, an issue URL, or a number with `--repo` / `github.repository` |
| `--repo <owner/repo>` | Override the configured GitHub repository for issue import |
| `pr-body <taskId>` | Build a pull request definition from the task |
| `--title <title>` | Override the pull request title |
| `--draft` | Mark the pull request definition as draft |
| `sync-definitions` | Show repository, auto-PR, issue-import, checks, and review-comment sync definitions |
| `--task <taskId>` | Include a generated pull request definition for a task |

`issue` requires the GitHub CLI (`gh`) on `PATH` and respects `github.issueImport` (enabled by default); it creates a task with title `#<number> <title>`, a description containing the issue body, source URL, and labels, an acceptance criterion, and an audit event `github.issue_imported`. JSON: `{issue, task}`. Failures return `GITHUB_GH_MISSING`, `GITHUB_CLI_FAILED`, or `VALIDATION_ERROR`.

`pr-body` outputs `{taskId, title, body, draft}`; the generated body includes task description, `Requirements: ...`, `- [ ]` acceptance checklist items, and a `Created with ekatools.` footer. `sync-definitions` outputs `{repository, autoPullRequest, issueImport, checks: {enabled, provider, context}, reviews: {enabled, provider, source}, pullRequest}` where `checks` and `reviews` reflect `github.syncChecks` and `github.syncReviewComments`, and `pullRequest` is non-null when a task is supplied. When `github.autoPullRequest` is true, full approvals create the pull request automatically unless `createPullRequest: false` is passed; partial approvals and `patch-only` remain disallowed.

## eka checkpoint

Create, list, and restore git checkpoints.

```text
eka checkpoint create [--label <label>] [--task <taskId>] [--run <runId>] [--ref <ref>]
eka checkpoint list [--task <taskId>]
eka checkpoint restore <checkpointId> [--confirm] [--force]
```

| Command / flag | Meaning |
|---|---|
| `create` | Record a git checkpoint (`chp_...`) for the project root or a task worktree |
| `--label <label>` | Human-readable label (default: `manual checkpoint`) |
| `--task <taskId>` | Capture the task worktree when present, otherwise the project root |
| `--run <runId>` | Associate the checkpoint with a run |
| `--ref <ref>` | Git ref to resolve (default: `HEAD`) |
| `list` | List saved checkpoints, newest first |
| `--task <taskId>` | Filter checkpoints by task |
| `restore <checkpointId>` | Destructively reset the checkpoint location with `git reset --hard` |
| `--confirm` | Required confirmation for restore (otherwise `CONFIRMATION_REQUIRED`) |
| `--force` | Allow restore over uncommitted changes (otherwise `CONFLICT_WORKTREE_DIRTY`) |

`create` JSON: the checkpoint record `{id, projectId, taskId, runId, label, kind, ref, metadata, createdAt}`, where `metadata` is a JSON string with branch, head SHA, task status, branch, worktree path, and dirty flag. `list` JSON: `{checkpoints}`. `restore` JSON: `{checkpoint, taskId, location, headSha}`; both create and restore record audit events (`checkpoint.created`, `checkpoint.restored`).

## eka workspace

Inspect and prepare the git workspace for task worktrees.

```text
eka workspace prepare [--base <ref>]
```

| Flag | Meaning |
|---|---|
| `--base <ref>` | Explicit base ref to diff and branch from |

Resolves the base branch, ensures `.ekatools/` directories, and prints workspace info. JSON: the workspace info record (root path, base branch, base SHA, dirty flag).

## eka task

Start, clean and recover task worktrees.

```text
eka task start <taskId> [--base <ref>]
eka task clean
eka task clean-branches
eka task recover <taskId>
eka task revert <taskId> [--confirm]
eka task history <taskId>
eka task compare <taskId> [--base <ref>]
```

| Command / flag | Meaning |
|---|---|
| `start <taskId>` | Create an isolated worktree and branch for the task |
| `--base <ref>` | (start/compare) Explicit base ref |
| `clean` | Remove worktrees and branches of completed tasks (never forced) |
| `clean-branches` | Delete merged `eka/*` branches of `done` tasks; skip active, unmerged, or checked-out branches |
| `recover <taskId>` | Re-attach a missing worktree using the task branch |
| `revert <taskId>` | Revert the latest approved merge commit on the target branch and reopen the task as stale |
| `--confirm` | (revert) Required confirmation for the history-rewriting revert |
| `history <taskId>` | Show task runs, approvals, commits, and audit events |
| `compare <taskId>` | Compare the task branch with its base: commits ahead/behind, changed files, additions/deletions |

`start` JSON: `{task, worktree, warnings}`. `clean` JSON: `{cleaned: [...], skipped: [{taskId, reason}]}`. `recover` JSON: `{taskId, recovered, worktreePath}`. `clean-branches` JSON: `{deleted: [...], skipped: [{taskId, branch, reason}]}`. `revert` requires `--confirm` (otherwise `CONFIRMATION_REQUIRED`), a clean target checkout on the approved base branch, and an approval with a merge commit; it runs `git revert` (using `--mainline 1` for merge commits), marks the task `backlog` and `stale`, and returns `{task, revertedCommit, revertCommit, branch}`. `history` JSON: `{task, runs, approvals, audit, commits}`. `compare` JSON: `{taskId, branch, base, ahead, behind, commits, changedFiles, additions, deletions}`. Unknown task IDs exit `1` with `NOT_FOUND`.

## eka board

Show the task board with statuses, dependencies and progress.

```text
eka board
```

Human output groups tasks by status and names blockers and branches. JSON: the board record (`projectId`, `progress`, `counts`, `tasks`).

## eka build

Start an agent run for a task and stream its events.

```text
eka build [taskId] [--agent <id>] [--model <model>] [--budget <n>] [--follow]
eka build --all [--yes] [--agent <id>] [--model <model>] [--budget <n>]
```

| Flag | Meaning |
|---|---|
| `--agent <id>` | Agent adapter id (default from project config) |
| `--model <model>` | Model id, e.g. `openai/gpt-4.1` |
| `--budget <n>` | Token budget for the run |
| `--follow` | Stream run events until the run finishes (default in a TTY) |
| `--all` | Run all ready tasks sequentially (requires `--yes` or interactive confirmation) |
| `--yes` | Skip the `--all` confirmation prompt |

Without a task id, `build` selects the next ready task. `eka build --all --yes` remains a foreground, sequential helper for the current terminal; continuous mode is the durable background scheduler exposed by `eka open`, the web UI, and `eka continuous`.

The run exit code becomes the command exit code (0 on success, 1 on failure or cancellation). Events print one per line; with `--json` each event is a JSON line matching the `RunEvent` schema. When no daemon is running and no in-process runner is available, exits `1` with `DAEMON_NOT_RUNNING` and a remediation to start `eka open`.

After a successful run, verification runs automatically when `verification.enabled` and `verification.autoRun` are true and commands are configured or detected. A failed check starts up to `verification.autoRepairAttempts` bounded repair runs in the same worktree, feeding the failing checks and DoD reasons back to the agent. Each verification attempt persists evidence in the project database, exposed through `eka verify`, the task board, and `eka review`; audit events `verification.post_run` and `verification.repair_failed` record the outcome.

## eka runs

List runs, optionally filtered by task.

```text
eka runs [taskId]
eka runs compare <taskId>
```

Human output is a table (id, task, agent, status, steps, tokens, finished at). JSON: `{runs: [...]}` with the full run records, including `queueSource` (`manual` or `continuous`) and `cancelReason` (`user`, `continuous_stop`, or `null`).

`runs compare <taskId>` groups a task's runs by model and reports cost, speed, and reliability. JSON: `{taskId, runs: [{id, model, status, attempt, parentRunId, costUsd, steps, durationMs}], models: [{model, runs, succeeded, failed, interrupted, successRate, totalCostUsd, averageCostUsd, totalSteps, fastestDurationMs, averageDurationMs}], winners: {fastestModel, cheapestModel, mostReliableModel}}`. Model-swap reruns are available through `POST /api/tasks/:id/rerun` with an optional `{model}` body; the override does not change the task's previous agent.

## eka mcp

Run a stdio Model Context Protocol server so external AI harnesses can inspect projects and, unless read-only, trigger guarded actions.

```text
eka mcp [--workspace <path>] [--project <id|path>] [--read-only]
```

| Flag | Meaning |
|---|---|
| `--workspace <path>` | Workspace root containing `.ekatools/state.db` (default: current directory) |
| `--project <id\|path>` | Project ID from the workspace registry or a project directory (default: workspace project, or the only registered project) |
| `--read-only` | Expose and allow inspect tools only; block action tools |

The server speaks newline-delimited JSON-RPC 2.0 over stdin/stdout. Stdout carries only MCP messages; diagnostics go to stderr. Inspect tools are `list_projects`, `get_project`, `read_artifact`, `get_plan_digest`, `list_tasks`, `get_task`, `get_run`, and `get_run_events`. Action tools are `generate_plan`, `run_task`, `rerun_task`, and `cancel_run`. Tool failures return MCP `isError: true` content; protocol failures use JSON-RPC error responses. `--read-only` omits action tools from `tools/list` and rejects direct calls with `READ_ONLY_MODE`.

### eka mcp install

Write ekatools MCP configuration for external harnesses without clobbering unrelated settings.

```text
eka mcp install [--harness opencode|claude|codex|cursor|all]
                [--scope global|project]
                [--dry-run] [--name ekatools] [--workspace <path>]
                [--project <id|path>] [--read-only] [--eka <path>]
```

| Flag | Meaning |
|---|---|
| `--harness <name>` | Target harness: `opencode`, `claude`, `codex`, `cursor`, or `all` (default: `opencode`) |
| `--scope <scope>` | `global` user config (default) or `project` config inside the workspace |
| `--dry-run` | Print target paths, actions, and snippets without writing files |
| `--name <name>` | MCP server name (default: `ekatools`) |
| `--workspace <path>` | Workspace root recorded as an absolute path in the command (default: current directory) |
| `--project <id\|path>` | Optional project forwarded to the MCP server |
| `--read-only` | Forward read-only mode to the MCP server |
| `--eka <path>` | Override the executable path used in the generated command |

Global targets are `~/.config/opencode/opencode.json` (or `XDG_CONFIG_HOME`), `~/.claude.json`, `~/.codex/config.toml`, and `~/.cursor/mcp.json`. Project targets are `./opencode.json`, `./.mcp.json`, `./.codex/config.toml`, and `./.cursor/mcp.json`. Updates create a timestamped `<path>.bak.<timestamp>` backup and use atomic replacement; unchanged configs are not rewritten; dry-run performs no writes. OpenCode uses the installed `opencode mcp add` CLI when available to preserve JSONC; otherwise it merges the V2 `mcp.servers` structure and refuses to overwrite an existing JSONC-only file. `--json` outputs `{installs: [{harness, scope, path, status, command, backupPath?}]}`.

## eka continuous

Inspect and control continuous execution for the current project through the running studio daemon.

```text
eka continuous status
eka continuous start
eka continuous pause
eka continuous resume
eka continuous stop
```

| Command | Meaning |
|---|---|
| `status` | Show scheduler state, flags, and active/queued/ready ids/counts without changing anything |
| `start` | Enable continuous mode, clear paused, preflight Docker if configured, and trigger a scheduler tick |
| `pause` | Pause new automatic continuous dispatch; active runs keep running and queued continuous runs wait |
| `resume` | Enable continuous mode, clear paused, and trigger a tick |
| `stop` | Disable continuous mode and cancel queued continuous runs (`continuous_stop`); active and manual queued runs are not cancelled |

These commands resolve the current project from `.ekatools/project.json` and require the daemon (`EKA_DAEMON_URL` + `EKA_SESSION_TOKEN`, normally written by `eka open`); without it they exit `1` with `DAEMON_NOT_RUNNING`. Human output prints state, project id, enabled/paused/auto-approve flags, and active/queued/ready counts. `--json` prints `{status}` where `status` is `ContinuousStatusDto` (`projectId`, `state`, `enabled`, `paused`, `autoApprove`, `maxConcurrentRuns`, `activeRunIds`, `queuedRunIds`, `readyTaskIds`). `start` on a Docker-sandboxed project can fail with `SANDBOX_UNAVAILABLE` (422 in the API) when Docker or the local image is unavailable. See [docs/continuous.md](continuous.md) for scheduler, queue, recovery, and auto-approval semantics.

## eka logs

Print or stream the persisted events for a run.

```text
eka logs <taskOrRunId> [--follow]
```

| Flag | Meaning |
|---|---|
| `--follow` | Keep streaming until the run finishes |

The argument may be a run id or a task id (resolved to the task's latest run). Unknown ids exit `1` with `NOT_FOUND`. With `--json`, each event prints as one JSON line.

## eka review

Show the task diff and approve, reject or request changes.

```text
eka review <taskId> [--approve] [--decisions <json>] [--strategy <strategy>] [--create-pr] [--reject]
eka review <taskId> [--diff-mode <mode>] [--filter <query>] [--wrap <columns>]
eka review <taskId> --request-changes <note> [--interactive] [--no-delete-worktree] [--keep-branch]
eka review <taskId> --comments
eka review <taskId> --comment <body> --file <path> [--hunk <hunkId>] [--line <line>]
eka review <taskId> --resolve-comment <commentId>
eka review <taskId> --delete-comment <commentId>
```

| Flag | Meaning |
|---|---|
| `--approve` | Approve all changes (or the selected hunks via `--decisions`) |
| `--decisions <json>` | JSON array of `{path, hunks}` approval decisions |
| `--strategy <strategy>` | Merge strategy: `squash` (default), `merge`, `rebase`, or `patch-only` |
| `--create-pr` | Open a GitHub pull request from the task branch after full approval (requires committed changes and an authenticated `gh` CLI) |
| `--reject` | Reject the task, cancel it and remove worktree and branch |
| `--request-changes <note>` | Request changes with a review note |
| `--interactive` | Interactively pick hunks (TTY only; falls back to summary) |
| `--no-delete-worktree` | Keep the worktree after approval |
| `--keep-branch` | Keep the task branch after approval |
| `--diff-mode <mode>` | Render the diff as `unified` (default) or `split` |
| `--filter <query>` | Show only diff files matching the query (comma-separated paths, substrings, or `*`/`?` globs) |
| `--wrap <columns>` | Wrap long diff lines at the given column width |
| `--comments` | List saved inline review comments for the task |
| `--comment <body>` | Save an inline comment (requires `--file`, optionally `--hunk` and `--line`) |
| `--file <path>` | File path for a new review comment (relative to the repo) |
| `--hunk <hunkId>` | Hunk id for a new review comment (for example `h_0123456789ab`) |
| `--line <line>` | Line number for a new review comment |
| `--resolve-comment <commentId>` | Mark a review comment resolved |
| `--delete-comment <commentId>` | Delete a review comment |

Without action flags the command prints the diff only. Approve JSON: `{taskId, status, mergeSha, rejected, strategy, branchDeleted, worktreeRemoved, patchPath?, pullRequest?, alreadyApproved?}`. Reject JSON: `{taskId, status, worktreeRemoved, branchDeleted}`. Request-changes JSON: `{taskId, iteration, notes}`. Malformed `--decisions` or an empty `--request-changes` note exit `1` with `VALIDATION_ERROR`.

`--create-pr` pushes the task branch to `origin` and creates (or reuses) an open GitHub pull request through `gh`. It requires full approval (not partial `--decisions` or `patch-only`), a GitHub `origin` remote, committed task changes, and an authenticated `gh` CLI. Human approval output prints `Pull request` or `Existing PR` with `#number url`.

Saved review comments can point at a whole file or a `--hunk`/`--line` inside a diff hunk. List JSON: `{comments: [...]}` where each item is a `ReviewCommentDto` (`id`, `taskId`, `filePath`, `hunkId`, `line`, `body`, `author`, `resolved`, `stale`, timestamps). New comment JSON: `{comment}`; resolve JSON: `{comment}`; delete JSON: `{deleted: true, id}`. Comment list/diff output marks comments `stale` when the diff no longer contains the referenced file, hunk, or line. Comment actions exit `1` with `VALIDATION_ERROR` for empty body, missing `--file`, or an invalid hunk id, and `NOT_FOUND` for an unknown comment.

## eka audit

Show the chronological audit trail for a task.

```text
eka audit <taskId>
```

Human output: one line per event with timestamp, type, and payload. JSON: `{events: [...]}`. Unknown task IDs exit `1` with `NOT_FOUND`.

## eka adapters

List detected external agent adapters and versions.

```text
eka adapters
eka agents
```

`agents` is an alias for `adapters`.

Requires the studio daemon (or `EKA_DAEMON_URL` + `EKA_SESSION_TOKEN`). Human output: a table of ID, binary, version, install hint. JSON: `{adapters: [{id, binary, available, version, installHint}]}`.

## eka plugins

Inspect and validate user-level plugins that contribute agent adapters and deploy providers. See [docs/plugins.md](plugins.md) for the module contract and security warnings.

```text
eka plugins list
eka plugins validate <path>
```

- `plugins list` loads configured plugins from `~/.config/ekatools/plugins.json` (or `$EKA_CONFIG_DIR/plugins.json`) and `EKATOOLS_PLUGIN_PATHS`, then prints each plugin's name, version, path, and contributed adapter/deploy-provider IDs. JSON: `{plugins: [{name, version, path, apiVersion, adapters, deployProviders}]}`.
- `plugins validate <path>` loads and validates one module (absolute, `~/`, or cwd-relative path) without changing configuration and prints `{valid: true, path, name, version, apiVersion, adapters, deployProviders}` in JSON.
- Plugins are executable JavaScript and load only from user-level configuration, never from a project checkout or cwd. Errors: `PLUGIN_CONFIG_INVALID` (bad JSON/config), `PLUGIN_LOAD_FAILED` (missing/import/schema failure), `PLUGIN_CONFLICT` (duplicate ID or built-in collision). `eka doctor` reports the same load state in its `plugins` check.

## eka preview

Start, stop and inspect live previews for task worktrees or the base branch.

```text
eka preview start --task <taskId> [--install] [--app <appId>]
eka preview start --base [--project <projectId>] [--install] [--app <appId>]
eka preview stop <previewId>
eka preview status <previewId>
eka preview list [taskId]
eka preview log <previewId> [--lines <n>] [--follow]
```

| Flag | Meaning |
|---|---|
| `--task <taskId>` | (start) Task whose worktree is previewed; pass this or `--base` |
| `--base` | (start) Preview the current project checkout, typically the base branch (`main`/`master`) |
| `--project <projectId>` | (start, `--base`) Project id; defaults to `.ekatools/project.json` |
| `--install` | (start) Install dependencies before starting |
| `--app <appId>` | (start) Select a preview app when multiple apps are detected |
| `--lines <n>` | (log) Number of trailing lines to show |
| `--follow` | (log) Stream status events as they happen |

`start` waits up to 60 seconds for readiness, then prints the preview URL, framework, and port; a crashed preview exits `1`. `list` JSON: `{previews: [...]}`. `log` JSON: `{previewId, log}`. All preview commands require the studio daemon.

Monorepo projects can declare apps in `preview.apps` (configured apps replace auto-detection) or rely on bounded auto-detection (up to 20 apps, depth 3). The preview API/UI lists apps via `GET /api/projects/:id/preview/apps?taskId=<taskId>` (`{apps}`) and accepts an optional `appId` when starting a preview; sessions and logs are keyed per app. A single app is selected automatically; when multiple apps are detected and no `appId` is supplied, start fails with `409 PREVIEW_APP_REQUIRED` and details `{appIds}`. Choose the app with `eka preview start --app <appId>` or in the preview screen.

## eka deploy

Deploy a project to a built-in or user-level plugin deploy provider (built-ins: Vercel, Netlify, Cloudflare Pages; see [docs/plugins.md](plugins.md) for custom providers).

```text
eka deploy --provider <provider> [--env <environment>] [--yes] [--build-command <command>] [--out-dir <dir>] [--project <id>]
eka deploy list [--project <id>]
eka deploy history [--project <id>]
eka deploy status <deploymentId>
eka deploy log <deploymentId> [--lines <n>] [--follow]
eka deploy cancel <deploymentId>
eka deploy rollback <deploymentId> [--yes]
```

| Flag | Meaning |
|---|---|
| `--provider <provider>` | Deploy provider id, such as built-in `vercel`, `netlify`, or `cloudflare`, or a loaded plugin provider id (required on deploy) |
| `--env <environment>` | Deploy environment (default `production`) |
| `--yes` | Skip the interactive confirmation (CI); the target is still printed |
| `--build-command <command>` | Override the build command (space-separated) |
| `--out-dir <dir>` | Override the build output directory |
| `--project <id>` | Project id (default from `.ekatools/project.json`) |
| `--lines <n>` | (log) Number of trailing lines to show |
| `--follow` | (log) Stream deployment events as they happen |

`deploy history` is an alias for `deploy list`. `deploy` validates the provider against the active registry, runs the preflight, prints the target using the provider label, and asks for confirmation (declining exits `3`); `--yes` skips the prompt. Unknown providers exit `1` with `VALIDATION_ERROR`. A failed deployment exits `1`. `list` JSON: `{deployments: [...]}`. `status`, `cancel`, and `rollback` print the deployment record (JSON: the `DeploymentDto`). `rollback` also requires confirmation unless `--yes` is given. Rollback calls the provider restore API and requires the provider token plus target config (`VERCEL_PROJECT_ID`, `NETLIFY_SITE_ID`, or `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_PROJECT_NAME`); see `docs/deploy.md`.

## eka env

Manage deploy environment variables.

```text
eka env set <KEY> <VALUE> [--provider <provider>] [--scope <environment>]
eka env list [--project <id>]
eka env unset <KEY|id> [--yes] [--project <id>]
```

| Flag | Meaning |
|---|---|
| `--provider <provider>` | Deploy provider the variable applies to |
| `--scope <environment>` | Environment scope: `production`, `preview`, or `development` |
| `--yes` | (unset) Skip the interactive confirmation (CI) |
| `--project <id>` | Project id (default from `.ekatools/project.json`) |

Values are encrypted at rest and only ever displayed masked. `set` JSON: the env var record `{id, key, provider, environment, maskedValue, updatedAt}`. `list` JSON: `{envVars: [...]}`. `unset` matches by key or id, asks for confirmation unless `--yes` is given (declining exits `3`), and JSON-prints `{id, key, deleted: true}`.

## eka graph

Render the task dependency graph and module map as Mermaid.

```text
eka graph [--kind task|module|both] [--format mermaid|json]
eka graph tasks [--format mermaid|json]
```

`graph tasks` renders only the task graph. JSON: `{task?: {mermaid, progress}, module?: {mermaid, nodeCount, edgeCount, truncated}}`. Module scanning is deterministic, rejects symlink escapes, and stops at 400 files; `truncated: true` means the module map covers only the scanned subset (the web UI shows a truncation warning and can copy Mermaid or download SVG/2x PNG).

## eka stats

Show local usage and funnel metrics computed from the project database. Nothing is transmitted.

```text
eka stats
```

Human output lists task totals, plan completeness, run status counts, token usage and cost, run success rate, approvals, rework rate, previews and deployments. JSON: `{projectId, generatedAt, tasks, plan, usage, quality, funnel, approvals, previews, deployments}`.

## eka db

Inspect and maintain the project SQLite database.

```text
eka db migrate [--dry-run]
eka db vacuum
eka db export [--out <file>]
eka db prune
```

| Command | Meaning |
|---|---|
| `migrate` | Apply pending schema migrations; before changing an existing database, create a `VACUUM INTO` backup under `.ekatools/backups/migrations/` (mode `0600`) |
| `vacuum` | Checkpoint the WAL and `VACUUM` the database |
| `export` | Dump every table as JSON (stdout or `--out <file>`) |
| `prune` | Compact run events older than 30 days into `runs.summary` and prune old deployment/preview logs beyond 200 MB |

`migrate --dry-run` performs no writes and reports `{dryRun: true, currentVersion, targetVersion, upToDate, pending: [{version, name}]}`. A real `migrate` reports `{currentVersion, targetVersion, applied, backupPath, upToDate}` where `backupPath` is `null` when no backup was needed. Databases newer than the app supports fail with `DATABASE_INCOMPATIBLE` (HTTP 409) before any write; a failed backup fails with `DATABASE_BACKUP_FAILED`. `vacuum` JSON: `{bytesBefore, bytesAfter, bytesSaved}`. `export --out` JSON: `{out, tables}`. `prune` JSON: `{compactedRuns, deletedEvents, deletedLogFiles, deletedLogBytes}`.
