# ekatools

ekatools is a local-first, source-available planning and build studio for software projects. It turns an idea into a versioned PRD, a stack decision, and a dependency-aware task plan, then helps you execute those tasks with the coding agent you already trust. All state lives under `.ekatools/` in your project, with no telemetry and no cloud calls except the model providers you explicitly configure.

## Status

Phase 0 + Phase 1 (foundation and planning) is in progress. This repository currently contains the monorepo tooling, shared contracts, and core storage layer; the `eka` CLI and the local API arrive in later tasks.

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

These commands are placeholders until the CLI lands. See `plan.md` for the full product plan.

## License

**License:** ekatools is source-available under the ekatools Source-Available License v1.0 (Free to Use, Not for Sale). Use it for anything you want, including commercial projects. You may modify and self-host it. You may not sell it or offer it as a paid hosted service. Apps you build with ekatools are entirely yours. This is not an OSI-approved open-source license.
