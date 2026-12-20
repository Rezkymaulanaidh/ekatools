# ekatools

ekatools is a local-first, source-available planning and build studio for software projects. It turns an idea into a versioned PRD, a stack decision, and a dependency-aware task plan, then helps you execute those tasks with the coding agent you already trust. All state lives under `.ekatools/` in your project, with no telemetry and no cloud calls except the model providers you explicitly configure.

## Status

Phase 0 + Phase 1 (foundation and planning) are implemented: monorepo tooling, shared contracts, SQLite persistence, local API server, `eka` CLI (including a compiled binary build), fake-provider-testable planning pipeline (PRD, stack, tasks), Markdown/JSON export, and the React plan UI. Execution, review, preview, and deploy arrive in later phases.

## Development

```bash
bun install
bun run lint
bun run typecheck
bun run test
bun run build
```

## Install

```bash
bun install
```

Requires Bun 1.5.0 or newer.

## Usage

Initialize a project in the current directory:

```bash
eka init
```

Generate a plan (PRD, stack, and tasks) with your configured model provider:

```bash
eka plan
```

Open the local studio and export the plan:

```bash
eka config set-key openai
eka export --format markdown
eka open
```

See `plan.md` for the full product plan.

## License

**License:** ekatools is source-available under the ekatools Source-Available License v1.0 (Free to Use, Not for Sale). Use it for anything you want, including commercial projects. You may modify and self-host it. You may not sell it or offer it as a paid hosted service. Apps you build with ekatools are entirely yours. This is not an OSI-approved open-source license.
