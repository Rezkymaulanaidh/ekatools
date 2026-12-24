# Troubleshooting

Symptoms, causes, fixes. Error codes reference the [API error envelope](api.md#error-codes).

## `eka` command not found

`ekatools` is not installed globally. From the repository root, run commands with `bun packages/cli/src/index.ts <args>`, or add the repo to your path. `eka doctor` verifies the runtime itself.

## `AUTH_NO_MODEL_CONFIGURED` (exit 1)

No provider key and no model configured. Fix:

```bash
eka config set-key openai
eka doctor
```

## `AUTH_MISSING_KEY` / `AUTH_INVALID_TOKEN` on the API

The request lacks the session token (`Authorization: Bearer`) or it is stale. The token changes on every server start. Re-run `eka open` (it rewrites `.ekatools/.env.local`) or set `EKA_DAEMON_URL` and `EKA_SESSION_TOKEN` to the current values.

## `AUTH_CSRF_INVALID` (403)

A mutating API call is missing the `X-EKA-CSRF` header or the `eka_csrf` cookie, or they differ. Send both with the same value (the cookie is set on the first GET response). The web UI and the CLI handle this automatically.

## `EXTERNAL_ORIGIN` (403)

The request carries a non-loopback `Origin` header. The server binds `127.0.0.1` only and rejects cross-origin requests. Use the local URL directly.

## `DAEMON_NOT_RUNNING` (exit 1)

The command needs the studio server. Start it:

```bash
eka open --no-open
```

## `NOT_FOUND` (404) for a task or run

The ID does not exist in this project. List tasks with `eka board`, runs with `eka runs`. Task and run IDs are project-local.

## `CONFLICT_ALREADY_EXISTS` on `eka init`

The directory already contains `.ekatools/`. Use a fresh directory or delete `.ekatools/` (removes all local state; nothing is backed up anywhere).

## `CONFLICT_TASK_RUNNING` (409)

The task already has an active run. Check `eka runs <taskId>`; cancel the run with the API (`POST /api/runs/:id/cancel`) or wait for it to finish.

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

If a run was interrupted (process killed, machine slept), the worktree may be left behind. Re-attach it and inspect the run:

```bash
eka task recover <taskId>
eka runs
```

`eka task clean` removes worktrees and branches of completed tasks.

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

## `eka doctor` reports git version too old

Git 2.30+ is required (worktrees with detached heads are used heavily). Upgrade git and re-run `eka doctor`.

## JSON output for automation

Every command accepts `--json`. Errors arrive as one JSON object on stderr with the same `code` / `message` / `remediation` shape as the API, so scripts can branch on `code`.
