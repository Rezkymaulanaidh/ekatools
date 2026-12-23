# Contributing

Thanks for helping make ekatools better. Issues and discussions live on GitHub; no chat server is required to participate.

## Ground rules

- Keep changes local-first: no telemetry, no hidden network calls, no account requirements.
- Never add a dependency that is not justified in the issue or pull request.
- TypeScript is strict; `bun run typecheck` and `bun run lint` must be clean.
- Every behavior change needs a test. Bug fixes should add a regression test first.
- Keep docs in sync with the CLI: `bun scripts/verify-docs.ts` checks documented commands against the real command tree.
- Do not commit secrets, real tokens or personal data. Use fixtures and masked values in screenshots.

## GitHub Actions and automation

Pull requests run the full CI workflow: lint, typecheck, the test suite, docs
verification, the CLI E2E flow, a web + binary build with artifact upload, and
the performance bench. Tags matching `v*` run the release workflow, which
cross-compiles binaries, generates SHA-256 checksums, and publishes a GitHub
Release; the tag must match the root `package.json` version.

Dependabot opens weekly grouped pull requests for Bun dependencies and GitHub
Actions versions. Patch and minor updates are auto-merged with squash once
required checks pass (enable **Allow auto-merge**, branch protection, and the
Actions policy allowing `pull_request_target` in repository settings); major
updates are ignored by Dependabot and handled deliberately.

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

There is no CLA that reassigns copyright beyond the project license. By contributing you agree your changes are licensed under the MIT License (see `LICENSE`).

## Pull requests

- Describe the user-visible change and how you verified it.
- Link the issue it closes.
- Include before/after evidence for UI or CLI changes.
- Note any migration or schema change and update `CHANGELOG.md`.
