# Troubleshooting

Symptoms, causes, fixes. Error codes reference the [API error envelope](api.md#error-codes).

## `eka` command not found

`ekatools` is not installed globally. From the repository root, run commands with `bun packages/cli/src/index.ts <args>`, or add the repo to your path. `eka doctor` verifies the runtime itself.

## `eka doctor` reports warnings or failed checks

`eka doctor` checks the runtime, project files, database schema, permissions
on `.ekatools/.env.local`, plugins, providers, and agent CLIs. Warnings stay
non-fatal (`ok: true`); failed checks make it exit non-zero. To apply only safe
local fixes, run:

```bash
eka doctor --fix
```

`--fix` applies pending database migrations with a pre-migration backup,
tightens `.ekatools/.env.local` to mode `0600`, and adds the managed
`.ekatools/` block to `.gitignore` for an existing git project. It never
initializes a missing project, installs tools, or removes files; JSON output
adds `fixes: [...]` (and human output lists `Applied fixes:`). If a check needs
a newer CLI for an incompatible database, upgrade instead of forcing a fix.

## `eka diagnostics` bundle or redaction questions

Write a local bug-report bundle with:

```bash
eka diagnostics
eka diagnostics --include-logs --out reports/diagnostics.json
```

The bundle contains version, platform, Node/Bun runtime, project summary,
database schema summary, the same checks as `eka doctor` (without `--fix`), and
with `--include-logs` redacted tails of up to 20 recent `.log` files under
`.ekatools` (8 KiB each). The file is written with mode `0600`; the default
path is `.ekatools/diagnostics-<timestamp>.json`. No environment variables or
raw `.env` contents are included, and known secrets, token patterns, key-like
assignments, URL credentials, and the absolute home path are redacted. The
redaction is best-effort: review the file before attaching it to an issue.
Nothing is uploaded anywhere. If a secret still appears, remove it manually and
rotate that credential.

## `eka upgrade` fails or refuses to run

- `eka upgrade --check` only reads the latest GitHub release metadata for the
  selected channel and never changes the binary. The default channel is
  `pre-release`; use `--channel release` for stable, or set `EKA_CHANNEL`.
- Running `eka upgrade` without `--check` requires the installed standalone
  binary. From a source checkout it fails with `VALIDATION_ERROR`; use
  `--dry-run` to print the official `install.sh` command without executing it,
  or run `install.sh` yourself.
- If the installed version is newer than the channel's latest release, the
  command refuses to downgrade. Downgrade explicitly with
  `install.sh downgrade <version>` (`--channel` and `--tag` rules in the
  installer) or switch channels.
- A GitHub lookup failure, missing stable/pre-release channel, or installer
  exit reports the error with remediation and the command to run manually.
  Check network access to `api.github.com` and
  `raw.githubusercontent.com`, and rerun with `--dry-run` to inspect the
  installer command. The installer still verifies checksums and its downgrade
  guard.

## Windows (WSL) support

Windows native is not supported. Use WSL 2 with Ubuntu and keep projects on
the Linux filesystem, not `/mnt/c`. The [WSL guide](wsl.md) covers install,
studio access from the Windows browser, keychain fallback, Docker integration,
and WSL-specific limitations.

## `AUTH_NO_MODEL_CONFIGURED` (exit 1)

No provider key and no model configured. Fix:

```bash
eka config set-key openai
eka doctor
```

## `AUTH_MISSING_KEY` when a provider key is stored in the OS keychain

`.ekatools/.env.local` contains an `EKA_KEYCHAIN:<provider>` reference, but the
secret cannot be read: the OS keychain backend (`security` on macOS,
`secret-tool` on Linux) is unavailable or the secret was deleted. Re-run
`eka config set-key <provider>` to store it again; if the keychain is still
unavailable, ekatools falls back to `.ekatools/.env.local` and reports why.
`eka config list-keys` shows `configured: false` with `source: "keychain"` for a
broken reference.

## `AUTH_MISSING_KEY` / `AUTH_INVALID_TOKEN` on the API

The request lacks the session token (`Authorization: Bearer`) or it is stale. The token changes on every server start. Re-run `eka open` (it rewrites `.ekatools/.env.local`) or set `EKA_DAEMON_URL` and `EKA_SESSION_TOKEN` to the current values.

## `AUTH_CSRF_INVALID` (403)

A mutating API call is missing the `X-EKA-CSRF` header or the `eka_csrf` cookie, or they differ. Send both with the same value (the cookie is set on the first GET response). The web UI and the CLI handle this automatically.

## `EXTERNAL_ORIGIN` (403)

The request carries an `Origin` header that the server does not allow. In the
default loopback mode only loopback origins (`127.0.0.1`, `localhost`, `[::1]`)
are accepted. In private-LAN mode (`eka open --host lan` or `--host <private-ip>`)
both `Host` and `Origin` must match the exact bound host and port; use the URL
printed by `eka open` and open it from a device on the same trusted Wi-Fi or
hotspot. Do not proxy, port-forward, or tunnel the studio. If you changed the
host or port, restart `eka open` with the intended value and reload the page.

## Phone or another device cannot reach the studio (private LAN)

1. Start with explicit private-LAN opt-in: `eka open --host lan` (or
   `--host <private-ip>`). The default remains loopback-only; `EKATOOLS_HOST`
   is used when the flag is omitted.
2. Keep the phone/laptop on the same Wi-Fi or hotspot as the machine. Only
   `localhost`, loopback, and private LAN IPv4/IPv6 addresses are accepted;
   public addresses are rejected.
3. Open the full URL printed by `eka open` (it includes the session token).
   Allow the port through the machine's local firewall if needed.
4. Settings → **Web access** shows the active host, mode, URLs, and restart
   instructions. There is no editable host field and no host is stored in
   project config; changing host requires restarting `eka open`.
5. Never expose the studio to the public internet, port-forward it, or put it
   behind a tunnel. There is no TLS; use it only on a trusted network.

## Module map is truncated at 400 files

Module scanning stops after 400 files for safety and determinism. The Insights
module map shows a truncation warning, and `eka graph --format json` reports
`module.truncated: true` with the counts of the scanned subset. Narrow the
project scope or remove generated/vendor directories from the scan input, or
inspect the task graph instead. Symlinked directories are not followed outside
the project root.

## Multiple preview apps: `PREVIEW_APP_REQUIRED` (409)

The project is a monorepo and more than one preview app was detected or
configured. Choose an app in the web preview selector, or pass the selected
`appId` when calling the preview API. List detected apps with
`GET /api/projects/:id/preview/apps?taskId=<taskId>`. Configure
`preview.apps` in `.ekatools/project.json` to replace auto-detection; without
configuration ekatools auto-detects up to 20 apps to depth 3 and selects a
single app automatically. Preview sessions and logs are keyed per app.

## Plugin errors: `PLUGIN_CONFIG_INVALID`, `PLUGIN_LOAD_FAILED`, `PLUGIN_CONFLICT`

- `PLUGIN_CONFIG_INVALID`: `plugins.json` is malformed JSON or does not match
  `{ "plugins": [{ "name": "...", "path": "/abs/or/~/plugin.mjs" }] }`, or
  `EKATOOLS_PLUGIN_PATHS` is malformed. Fix the file or environment value.
- `PLUGIN_LOAD_FAILED`: the configured module is missing, throws on import, or
  does not satisfy API version 1. Run `eka plugins validate <path>` to see the
  validation error, and check the module's dependencies.
- `PLUGIN_CONFLICT`: a plugin or one of its adapter/deploy-provider IDs
  collides with a built-in ID or another loaded plugin. Rename the duplicate ID
  or disable/remove one source.
- Inspect the active set with `eka plugins list`, and run `eka doctor` to see
  the `plugins` check with remediation. Plugins load only from
  `~/.config/ekatools/plugins.json` (or `$EKA_CONFIG_DIR/plugins.json`) and
  `EKATOOLS_PLUGIN_PATHS`; files inside a project checkout or cwd are ignored.
  Restart the CLI/server after changing plugin config (no hot reload).

## MCP installer issues (`eka mcp install`)

- Preview changes without writing with `--dry-run`; `--json` returns
  `{installs: [...]}` with harness, scope, path, status, command, and
  `backupPath` when a backup was created.
- Global vs project scope selects the harness config path (`--scope global`
  default, or `--scope project`). Pass an explicit `--eka <path>` if the
  running binary path is not the one the harness should launch.
- Existing files are merged, unrelated settings preserved where supported, and
  overwritten files are backed up first. Re-running with the current config is
  a no-op (`status: unchanged`).
- OpenCode JSONC configs are written through `opencode mcp add` when that CLI
  is available (preserving comments). Without it, JSONC files are refused
  safely instead of being clobbered; install the OpenCode CLI or update the
  JSONC file manually using the V2 `mcp.servers.<name>` shape.
- Restart the harness after installing, and verify the server launches with
  `eka mcp --workspace <path> --project <path>` from the same working
  environment. Protocol messages use stdout; diagnostics go to stderr.

## `DAEMON_NOT_RUNNING` (exit 1)

The command needs the studio server. Start it:

```bash
eka open --no-open
```

## `NOT_FOUND` (404) for a task or run

The ID does not exist in this project. List tasks with `eka board`, runs with `eka runs`. Task and run IDs are project-local.

## `CONFLICT_ALREADY_EXISTS` on `eka init`

The directory already contains `.ekatools/`. Use a fresh directory or delete `.ekatools/` (removes all local state; nothing is backed up anywhere).

## `DATABASE_INCOMPATIBLE` / failed database migration

Inspect pending schema changes without writing anything:

```bash
eka db migrate --dry-run
```

Apply them with `eka db migrate`; existing databases are backed up first to
`.ekatools/backups/migrations/state-v<from>-to-v<to>-<timestamp>.db` (mode
`0600`). The command reports `backupPath` when a backup was created. If
migration fails, keep the original database and the reported backup; fix the
cause and retry, or restore by copying the backup over `.ekatools/state.db`
after stopping the server. `DATABASE_INCOMPATIBLE` means the database was
created by a newer ekatools version (`details.databaseVersion` is greater than
`details.supportedVersion`): upgrade the CLI/server instead of downgrading the
database, or restore a pre-upgrade backup. `DATABASE_BACKUP_FAILED` means the
migration did not run because the pre-migration backup could not be written;
check free disk space and permissions on `.ekatools/backups`.

## `CONFLICT_TASK_RUNNING` (409)

The task already has an active or queued run. Check `eka runs <taskId>`; cancel a queued or running run with the API (`POST /api/runs/:id/cancel`), the web **Cancel** action, or wait for it to finish. A task is not queued twice.

## `CONFLICT_WORKTREE_DIRTY` (409)

The task worktree has uncommitted changes. Inspect it at `.ekatools/worktrees/<taskId>`, commit or discard the changes, then retry. `eka task clean` only removes worktrees of completed tasks and never forces.

## `CONFLICT_TASK_NOT_REVIEWABLE` (409)

The task has no completed run to review, or it is not in `review` status. Check `eka board`.

## `CONFIRMATION_REQUIRED` (409)

A mutating API call (deploy, rollback, pull request creation, env unset) was sent without `confirm: true`. The CLI prompts interactively instead; in scripts, pass `--yes`.

## `POLICY_DENIED` (exit 4)

The command an agent tried to run is not allowed by the project policy. Inspect the denial in `eka logs <runId>` (`tool.denied` events), then adjust `policy.allow` or `policy.mode` in `.ekatools/project.json`. Built-in deny patterns (`sudo`, `rm -rf /`, force push, `curl | sh`, printing secret env vars) cannot be allowed.

## `POLICY_SECRET_DETECTED` (exit 4 / 422)

A secret value appeared in an output or export. The content was redacted before storage. If a provider key leaked into a file, rotate the key (`eka config remove-key <provider>`, then `set-key` again).

## `LLM_REQUEST_FAILED` / `AGENT_FAILED` (422)

The model call failed (network, quota, or the provider rejected the key). Test credentials:

```bash
eka doctor
```

and check the run's last events (`eka logs <runId>`) for the provider error message.

## `BUDGET_EXCEEDED` (429)

The run hit its token budget. Raise the per-run budget with `eka build <taskId> --budget <n>` or `budget.tokensPerRun` in project config.

## Run failed mid-way / worktree orphaned

If a run was interrupted (process killed, machine slept, or the server restarted while it was `running`), the worktree may be left behind. On server boot, any run still marked `running` is reconciled to `interrupted` and its task to `failed`, and a `continuous.boot_reconciled` audit event is recorded; interrupted tasks are never retried silently. Re-attach it and inspect the run:

```bash
eka task recover <taskId>
eka runs
```

`eka task clean` removes worktrees and branches of completed tasks. Re-run a failed/interrupted task explicitly through the UI, `eka build <taskId>`, or the API; only tasks with no prior run (or only continuous queued runs cancelled by **Stop**) are auto-enqueued again.

## Preview crashed or port taken

`eka preview start` waits up to 60 seconds for readiness and exits `1` if the process dies. Check the log:

```bash
eka preview log <previewId> --lines 100
```

The preview picks a free loopback port; a crash is usually a missing dependency (`--install` runs the install first) or a build error in the worktree.

## Deploy failed: `DEPLOY_TOKEN_MISSING`, `DEPLOY_CLI_MISSING`, `DEPLOY_MISSING_ENV`

Preflight found a missing token, CLI, or env var. Configure what is listed:

```bash
eka config set-key vercel
eka env set <KEY> <value> --provider vercel
eka deploy --provider vercel
```

## Deploy failed: `DEPLOY_BUILD_FAILED`, `DEPLOY_UPLOAD_FAILED`, `DEPLOY_TIMEOUT`

Read the stored build log (`eka deploy log <deploymentId>`) and the terminal output. Build failures are ordinary project build errors; upload failures are usually network or auth; timeouts retry from the deployment list.

## Rollback failed: `DEPLOY_ROLLBACK_CONFIG_MISSING`, `DEPLOY_INVALID_STATE`, `DEPLOY_ROLLBACK_UNSUPPORTED`, `DEPLOY_ROLLBACK_FAILED`

- `DEPLOY_ROLLBACK_CONFIG_MISSING`: set the provider target keys (`VERCEL_PROJECT_ID`, `NETLIFY_SITE_ID`, or `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_PROJECT_NAME`) in `.ekatools/.env.local`, the environment, or scoped deploy env vars.
- `DEPLOY_INVALID_STATE`: only a `ready` deployment with a provider deployment id that belongs to the active project can be rolled back.
- `DEPLOY_ROLLBACK_UNSUPPORTED`: this deployment cannot be rolled back through the provider API; use the provider dashboard instead.
- `DEPLOY_ROLLBACK_FAILED`: check the provider token, provider status, and network, then retry. Provider details are redacted in the error.

## Pull request failed: `PR_GH_MISSING`, `PR_AUTH_REQUIRED`

Pull request creation requires the GitHub CLI. Install `gh` and authenticate before retrying:

```bash
gh auth status
gh auth login
```

## Pull request failed: `PR_REMOTE_NOT_FOUND`, `PR_REMOTE_INVALID`, `PR_BRANCH_MISSING`, `PR_BASE_INVALID`, `PR_NO_COMMITS`, `PR_WORKTREE_DIRTY`

- `PR_REMOTE_NOT_FOUND` / `PR_REMOTE_INVALID`: `origin` must be a GitHub HTTPS, SSH, or `git://` URL.
- `PR_BRANCH_MISSING`: the task branch was deleted after approval; keep it with `--keep-branch` / `deleteBranch: false` or create the PR during approval.
- `PR_BASE_INVALID`: the requested base branch does not exist locally.
- `PR_NO_COMMITS`: commit task changes in the worktree before creating a PR.
- `PR_WORKTREE_DIRTY`: commit or discard uncommitted worktree changes. Pull request creation also requires full approval; partial `--decisions` and `patch-only` are rejected with `VALIDATION_ERROR`.

## Pull request failed: `PR_PUSH_FAILED`, `PR_CREATE_FAILED`

Check that `gh` is authenticated (`gh auth status`), git can push to the repository (`gh auth setup-git` or SSH), and your account can create pull requests (branch protection or repository permissions may block it). Then retry.

## Continuous mode: `eka continuous start` fails or nothing runs

- `DAEMON_NOT_RUNNING` (exit 1): start the studio with `eka open --no-open`; continuous commands use the daemon (`EKA_DAEMON_URL` + `EKA_SESSION_TOKEN`).
- Project shows `paused`: run `eka continuous resume` or use **Resume** in the web UI. Active runs keep running while paused, but no new automatic work is enqueued or dispatched.
- Project shows `stopped`: run `eka continuous start`. Continuous mode is disabled until started, and settings/config changes do not enable it by themselves.
- Tasks stay queued: the global concurrency cap (`maxConcurrentRuns`, default `2`, set with `EKA_MAX_CONCURRENT_RUNS` 1–16 when starting `eka open`) may be full, or the project may be paused. Manual queued runs still dispatch when paused/stopped, oldest first.
- No automatic retry: tasks with a prior started or failed run, a user-cancelled run, or a queued run cancelled individually are not auto-enqueued. Retry explicitly.
- **Stop** disables continuous mode and cancels queued continuous runs (`cancelReason: "continuous_stop"`); active runs keep running and can be cancelled individually. To confirm what happened, inspect project audit events or `eka runs <taskId>`.

## Docker sandbox: `SANDBOX_UNAVAILABLE` (422) or `SANDBOX_FAILED` (502)

`SANDBOX_UNAVAILABLE` means the project's `sandbox.mode` is `docker` but preflight/start could not use Docker. Check `details.reason`:

- `docker_unavailable`: install Docker CLI and ensure the daemon is reachable (`docker info`).
- `image_missing` / `missing_image`: the configured image is not local. ekatools never pulls automatically; pull or build it yourself (for example `docker pull oven/bun:1`) and set `sandbox.image`.
- Image must contain `/bin/sh`, git, and the runtime/toolchain or external adapter binary the task needs.
- Continuous start records `continuous.sandbox_preflight_failed`; no silent host fallback happens.

`SANDBOX_FAILED` (HTTP 502) is reserved for unexpected Docker sandbox execution failures. Check Docker daemon health and run logs; failed containers are removed on abort/cleanup. Server boot sweeps leftover managed containers for Docker-configured projects. The sandbox covers command/adapter processes only, not host file tools; see [docs/sandbox.md](sandbox.md) and [docs/security.md](security.md).

## `eka doctor` reports git version too old

Git 2.30+ is required (worktrees with detached heads are used heavily). Upgrade git and re-run `eka doctor`.

## Chat: `AUTH_NO_MODEL_CONFIGURED` / `AUTH_MISSING_KEY`

The web chat panel uses the project's executor model. Open **Settings** from the
chat error banner, add a provider key, and choose an executor model. Workspace
chat uses the workspace project's configuration. No chat message is created
when this check fails.

## Chat: `CONFLICT_CHAT_TURN_ACTIVE` (409)

A turn is already running in that session. Wait for it to finish or press
**Stop** (`POST /api/chat/sessions/:id/cancel`), then send again. The panel
shows active-turn state and disables Send while streaming.

## Chat: `CONFLICT_CHAT_TOOL_CALL` (409)

The tool call was already approved/denied, cancelled, or is stale after a
server restart. Refresh the session snapshot; a resolved call cannot be decided
twice and its original immutable arguments cannot be changed. Start a new turn
if the model needs a fresh call.

## Chat: interrupted streaming messages after restart

After the server restarts, any unfinished streaming turn or message is
recovered deterministically and no longer reported as active. Reload the chat
panel (or open the session again) to see the recovered snapshot and start a new
message. If a stream disconnects while the panel is open, the client reconnects
with authenticated `fetch`; the server sends a fresh snapshot before new events.

## Chat: denied tools, hard-deny floor, and approval

Every tool call needs an explicit per-call Approve/Deny decision; there is no
approve-all. Denied calls show the policy reason. The built-in deny floor
(`sudo`, destructive `rm -rf`, force push, `curl | sh`, secret printing, and
similar) cannot be overridden by project policy. **Outside project** means the
target path or workspace chat falls outside the project root. Approved tools
run with the server user's full permissions: chat is not a sandbox.

## Chat: command timeouts, secret redaction, and reconnect issues

`run_command` defaults to 60 seconds and is capped at 300 seconds; use an
explicit `timeout` up to the cap for longer commands. Output is truncated at
32,000 bytes and known secret values are redacted before storage. If the SSE
panel does not reconnect, confirm the session token is current (re-run
`eka open`) and that the request carries `Authorization: Bearer`; the UI
handles CSRF for normal API calls automatically. SSE uses authenticated fetch,
not bare `EventSource`, because browsers cannot attach the bearer header to
`EventSource`.

## JSON output for automation

Every command accepts `--json`. Errors arrive as one JSON object on stderr with the same `code` / `message` / `remediation` shape as the API, so scripts can branch on `code`.
