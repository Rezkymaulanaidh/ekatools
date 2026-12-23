# Contributing

Thanks for helping make ekatools better. Issues and discussions live on GitHub; no chat server is required to participate.

## Ground rules

- Keep changes local-first: no telemetry, no hidden network calls, no account requirements.
- Never add a dependency that is not justified in the issue or pull request.
- TypeScript is strict; `bun run typecheck` and `bun run lint` must be clean.
- Every behavior change needs a test. Bug fixes should add a regression test first.
- Keep docs in sync with the CLI: `bun scripts/verify-docs.ts` checks documented commands against the real command tree.
- Do not commit secrets, real tokens or personal data. Use fixtures and masked values in screenshots.

## Development workflow

```bash
bun install
bun run lint
bun run typecheck
bun run test
bun run bench
bun scripts/verify-docs.ts
```

Run a single suite with `bun --bun vitest run packages/core/test/<file>.test.ts`. The end-to-end CLI flow runs with `bun run test:e2e`.

## Commits and sign-off

Use conventional commit messages (`feat(core): ...`, `fix(server): ...`, `docs: ...`). Contributions require a DCO sign-off:

```bash
git commit -s -m "fix(server): scope runs to the active project"
```

There is no CLA that reassigns copyright beyond the project license. By contributing you agree your changes are licensed under the ekatools Source-Available License v1.0.

## Pull requests

- Describe the user-visible change and how you verified it.
- Link the issue it closes.
- Include before/after evidence for UI or CLI changes.
- Note any migration or schema change and update `CHANGELOG.md`.
