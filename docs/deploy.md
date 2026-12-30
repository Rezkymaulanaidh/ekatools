# Deploy

ekatools deploys to the built-in providers Vercel, Netlify, and Cloudflare Pages, and to user-level plugin deploy providers (see [docs/plugins.md](plugins.md)). Deployments run from your machine with your tokens (BYOK); nothing goes through an ekatools service.

## Prerequisites

- A provider token, configured like a model key: `eka config set-key vercel` (also `netlify`, `cloudflare`). Plugin providers declare their own `tokenEnvKey` (for example `MY_DEPLOY_TOKEN`) in `.ekatools/.env.local` or the environment. The key is stored in `.ekatools/.env.local` and masked in every output.
- The provider CLI on `PATH` when the adapter requires it (`vercel`, `netlify`, `wrangler`). `eka doctor` checks deploy tokens and CLIs.
- Rollback target config: `VERCEL_PROJECT_ID` for Vercel, `NETLIFY_SITE_ID` for Netlify, or `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_PROJECT_NAME` for Cloudflare Pages. Set these in the environment, `.ekatools/.env.local`, or as deploy env vars scoped to the provider and environment (`eka env set <KEY> <value> --provider <provider> --scope <environment>`).

## Deploying

```bash
eka deploy --provider vercel
```

The command runs a preflight and prints the target before asking for confirmation:

```text
Preflight
✓ token: vercel (sk-…9f2a)
✓ cli: vercel 34.0.0
✓ branch: main @ 1a2b3c4
✓ build: bun run build → dist
✓ env: 3 variables

Deploy to vercel (production)? [y/N]
```

Preflight checks: token present and valid, CLI available, current branch and commit SHA, build command, output directory, required env vars, and a dirty-tree warning. Declining the confirmation exits `3`. In CI, `--yes` skips the prompt but still prints the target.

Overrides for one-off deploys:

```bash
eka deploy --provider netlify --build-command "npm run build" --out-dir dist
```

A failed build or upload exits `1` with a deploy-specific error code (`DEPLOY_BUILD_FAILED`, `DEPLOY_UPLOAD_FAILED`, `DEPLOY_TIMEOUT`). Build logs stream to the terminal and are stored under `.ekatools/deployments/`. Provider IDs are validated against the active registry; unknown IDs return `VALIDATION_ERROR` before preflight/deploy. Plugin providers supply their own CLI binary, build/upload arguments, URL regex, and optional deployment-ID regex and rollback settings; without `deployIdPattern` a deployment still succeeds but no provider deployment ID is captured for rollback.

## Environment variables

Deploy env vars are stored encrypted at rest and only ever displayed masked:

```bash
eka env set DATABASE_URL postgres://… --provider vercel --scope production
eka env list
eka env unset DATABASE_URL --yes
```

Scope is `production`, `preview`, or `development`. Values are passed to the provider at deploy time; they never appear in exports, logs, or the API unmasked.

## History, status, rollback

```bash
eka deploy list
eka deploy status <deploymentId>
eka deploy log <deploymentId> --follow
eka deploy cancel <deploymentId>
eka deploy rollback <deploymentId>
```

`rollback` asks for confirmation unless `--yes` is given, then calls the provider's restore API:

- Vercel: `POST https://api.vercel.com/v1/projects/{projectId}/rollback/{deploymentId}` (requires `VERCEL_PROJECT_ID`)
- Netlify: `POST https://api.netlify.com/api/v1/sites/{siteId}/deploys/{deployId}/restore` (requires `NETLIFY_SITE_ID`)
- Cloudflare Pages: `POST https://api.cloudflare.com/client/v4/accounts/{accountId}/pages/projects/{projectName}/deployments/{deploymentId}/rollback` (requires `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_PROJECT_NAME`)
- Plugin providers: their configured `rollbackApi` (returning `null` means rollback is unsupported for that provider) and `rollbackConfigKeys`.

The deployment must belong to the project, be in `ready` status, and have a provider deployment id. Rollback requires the provider token and target config keys above, takes the per-project/provider/environment deploy lock, and propagates provider or network failures. It records a new deployment row with `rollback_of` pointing to the restored deployment; original rows are never deleted. The action is recorded as `deployment.rolled_back` in the audit trail. Typical errors are `DEPLOY_INVALID_STATE` (invalid deployment state or ownership), `DEPLOY_ROLLBACK_CONFIG_MISSING` (missing target config), `DEPLOY_ROLLBACK_UNSUPPORTED` (the provider/deployment cannot be rolled back through the API), and `DEPLOY_ROLLBACK_FAILED` (provider rejection or timeout). Tokens and provider response details are redacted from errors.

Cancellation only works while a deployment is running; cancelling exits with the deployment record. All commands require the studio daemon (`eka open`) or `EKA_DAEMON_URL` + `EKA_SESSION_TOKEN`. Rollback is covered by automated tests with injected provider responses; live rollback against real provider accounts is not part of the test suite.

## Security notes

- Tokens are stored locally like model keys (mode `0600`, gitignored) and redacted from stored outputs.
- The deploy engine builds inside the project worktree; uncommitted changes trigger a dirty-tree warning in preflight.
- The server API exposes deployment and env-var routes only when the daemon runs with the deploy engine (the default via `eka open`). See [docs/api.md](api.md).
