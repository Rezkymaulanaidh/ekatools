# Deploy

ekatools deploys to Vercel, Netlify, and Cloudflare Pages. Deployments run from your machine with your tokens (BYOK); nothing goes through an ekatools service.

## Prerequisites

- A provider token, configured like a model key: `eka config set-key vercel` (also `netlify`, `cloudflare`). The key is stored in `.ekatools/.env.local` and masked in every output.
- The provider CLI on `PATH` when the adapter requires it (`vercel`, `netlify`, `wrangler`). `eka doctor` checks deploy tokens and CLIs.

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

A failed build or upload exits `1` with a deploy-specific error code (`DEPLOY_BUILD_FAILED`, `DEPLOY_UPLOAD_FAILED`, `DEPLOY_TIMEOUT`). Build logs stream to the terminal and are stored under `.ekatools/deployments/`.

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

`rollback` re-deploys the previous successful deployment and asks for confirmation unless `--yes` is given. Cancellation only works while a deployment is running; cancelling exits with the deployment record. All commands require the studio daemon (`eka open`) or `EKA_DAEMON_URL` + `EKA_SESSION_TOKEN`.

## Security notes

- Tokens are stored locally like model keys (mode `0600`, gitignored) and redacted from stored outputs.
- The deploy engine builds inside the project worktree; uncommitted changes trigger a dirty-tree warning in preflight.
- The server API exposes deployment and env-var routes only when the daemon runs with the deploy engine (the default via `eka open`). See [docs/api.md](api.md).
