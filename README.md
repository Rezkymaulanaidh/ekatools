# ekatools

ekatools is a local-first build studio that turns an idea into a versioned plan (PRD, stack, task graph), executes the tasks with an agent in isolated git worktrees, and walks you through review, preview, and deploy. All state lives under `.ekatools/` in your project. There is no telemetry, no account, and no cloud component: the only network calls are the model and deploy providers you configure with your own keys.

The loop: `idea → plan → build → review → preview → deploy → repeat`.

## Status

Beta, version 0.1.0. The full loop is implemented: planning, task execution with the built-in agent or external adapters (`opencode`, `claude`, `cursor-agent`, `aider`), diff review and approval, live previews, and deploys to Vercel, Netlify, and Cloudflare Pages. Expect rough edges; the [docs](docs/) cover every command and endpoint, and CI verifies them against the real CLI.

## 60-second demo

```bash
git clone <repo> ekatools && cd ekatools
bun install
bun packages/cli/src/index.ts init --name todo-app --idea "A todo app with projects and due dates"
bun packages/cli/src/index.ts config set-key openai
bun packages/cli/src/index.ts plan
bun packages/cli/src/index.ts build T-01
bun packages/cli/src/index.ts review T-01 --approve
bun packages/cli/src/index.ts open
```

`build` creates a worktree, runs the agent, and streams events. `review` shows the diff and squash-merges the approved changes. `open` starts the studio at `http://127.0.0.1:4321`.

## Install

Requires [Bun](https://bun.sh) 1.5.0 or newer and Git 2.30 or newer.

```bash
bun install
```

Run the CLI directly (`bun packages/cli/src/index.ts <args>`) or build the `eka` binary with `bun run build`.

## First project

```bash
eka init --name invoice-app --idea "Invoice app for freelancers"
eka doctor                       # runtime, project, provider keys, agent CLIs
eka config set-key openai        # BYOK: openai, anthropic, google, openrouter, groq, mistral, ollama
eka plan                         # PRD + stack + task graph, versioned
eka board                        # task board with dependencies
eka build T-01                   # agent run in an isolated worktree
eka review T-01 --approve        # diff review, squash-merge, audit trail
eka export --format markdown     # plan as Markdown docs
eka open                         # local studio UI (loopback only)
```

## Features

- **Planning**: PRD, stack decision, and dependency-aware tasks with stable IDs, acceptance criteria, and versioned artifacts.
- **Execution**: built-in agent loop or external adapters, runs in isolated git worktrees, persisted event streams with resume.
- **Policy**: allow/deny/confirm rules for agent commands, built-in dangerous-pattern denial, secret redaction.
- **Review**: per-hunk approval, request-changes iterations, reject with cleanup, merge strategies, audit trail.
- **Preview**: per-task dev servers proxied on loopback.
- **Deploy**: Vercel, Netlify, Cloudflare Pages with preflight, encrypted env vars, history and rollback.
- **Studio**: local web UI on `127.0.0.1` with a Bearer-token + CSRF API.
- **Export**: Markdown docs or JSON bundle, scanned for secrets.

## Docs

| Document | Contents |
|---|---|
| [Quickstart](docs/quickstart.md) | Zero to reviewed change in ~15 minutes |
| [Architecture](docs/architecture.md) | Packages, data flow, execution model, retention |
| [Concepts](docs/concepts.md) | Projects, artifacts, tasks, runs, policy, worktrees |
| [CLI reference](docs/cli.md) | Every `eka` command and flag |
| [API reference](docs/api.md) | HTTP API, auth, error codes, SSE events |
| [Agents](docs/agents.md) | Built-in loop and external adapters |
| [Deploy](docs/deploy.md) | Providers, env vars, rollback |
| [Troubleshooting](docs/troubleshooting.md) | Symptoms, causes, fixes |
| [License FAQ](docs/license-faq.md) | License questions |
| [Security](docs/security.md) | Threat model and reporting |

## Development

```bash
bun install
bun run lint
bun run typecheck
bun run test
bun run build
bun scripts/verify-docs.ts    # validates docs commands against the CLI registry
```

See `plan.md` for the full product plan, [CONTRIBUTING.md](CONTRIBUTING.md) for contribution rules, and [ROADMAP.md](ROADMAP.md) for what comes after 0.1.0.

## License

ekatools is source-available under the ekatools Source-Available License v1.0 (Free to Use, Not for Sale). Use it for anything, including commercial projects. Modify and self-host it freely. Do not sell it or offer it as a paid hosted service. Code and apps you build with ekatools are entirely yours. Not an OSI-approved open-source license. See [LICENSE](LICENSE) and the [License FAQ](docs/license-faq.md).
