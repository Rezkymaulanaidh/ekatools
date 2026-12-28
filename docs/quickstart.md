# Quickstart

From an empty folder to a reviewed code change in about 15 minutes. Every command below exists in the `eka` CLI and is checked in CI by `scripts/verify-docs.ts`.

Prerequisites: Git 2.30 or newer. [Bun](https://bun.sh) 1.5.0 or newer is only needed when running from source.

## 1. Install

Install the standalone binary on Linux or macOS (x64/arm64 detected automatically; checksum verified; default location `~/.local/bin/eka`):

```bash
curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash
```

The installer offers **pre-release** (default) or **release** and supports lifecycle commands:

```bash
curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- update --channel pre-release
curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- downgrade v0.1.1
```

Or run from a clone of the repository with Bun:

```bash
bun install
```

Verify your environment at any time:

```bash
eka doctor
```

## 2. Create a project

```bash
eka init --name invoice-app --idea "Invoice app for freelancers with clients, line items, tax, and PDF export"
```

This creates `.ekatools/` in the current directory, writes `.ekatools/project.json`, creates a local SQLite database, and detects git, package manager, framework, and test runner. In an interactive terminal, `eka init` asks for the idea when `--idea` is not given.

## 3. Add a model key (BYOK)

ekatools never proxies model traffic. You supply a key for one of the supported providers: `openai`, `anthropic`, `google`, `openrouter`, `groq`, `mistral`, a local `ollama`, or a custom OpenAI-compatible/Anthropic-protocol provider added from the web Settings page or `eka config set-key`.

```bash
eka config set-key openai
```

You are prompted for the key (paste it, it is hidden). The key is stored in `.ekatools/.env.local` (mode `0600`, gitignored) and shown masked afterwards, e.g. `sk-1…9f2a`. Keys can also come from the process environment (`OPENAI_API_KEY`) or `~/.config/ekatools/.env`; `eka config list-keys` shows which source is active without printing values.

Check that the key works:

```bash
eka doctor
```

## 4. Generate the plan

```bash
eka plan
```

This produces three versioned artifacts and a task list:

```text
✓ PRD v1
✓ Stack v1
✓ Tasks 12
Model: openai/gpt-4.1
Usage: 3 calls, 6080 tokens, $0.0421
```

Tasks carry IDs (`T-01`, `T-02`, ...), dependencies, acceptance criteria, and file hints. If no key is configured, planning fails with `AUTH_NO_MODEL_CONFIGURED` and a remediation hint.

## 5. Inspect the plan

```bash
eka board
```

Shows the task board grouped by status with dependency blockers. Export the plan to Markdown for your repo:

```bash
eka export --format markdown --out docs/plan
```

## 6. Build a task

```bash
eka build T-01
```

This creates an isolated git worktree at `.ekatools/worktrees/T-01` on a branch like `eka/T-01-<slug>`, then runs the agent (built-in loop by default) against the task. Events stream to the terminal: tool calls, command output, token usage, and the final summary. The run is persisted, so `eka logs <runId>` and `eka runs` work after the fact.

Useful variants:

```bash
eka build T-01 --model anthropic/claude-sonnet-4-20250514   # override the model
eka build T-01 --budget 100000                              # token budget for this run
eka build T-01 --agent opencode                              # use an external agent adapter
```

If the run fails, the terminal shows the error and the run status; fix the cause (often a missing key or a policy denial visible in `eka logs`) and re-run.

## 7. Review and approve

```bash
eka review T-01
```

Prints the diff between the task branch and the base commit. Approve all changes:

```bash
eka review T-01 --approve
```

Approval applies only what you approved to the target branch (squash by default), records the merge SHA in the audit trail, and removes the worktree. Partial approval is available with `--decisions '[{"path":"src/a.ts","hunks":"all"}]'`, or interactively with `--interactive` in a TTY. Other options: `--request-changes "note"` sends the note back for another iteration in the same worktree, `--reject` cancels the task and removes the worktree and branch.

The full audit trail:

```bash
eka audit T-01
```

## 8. Open the studio

```bash
eka open
```

Starts the local web UI on `http://127.0.0.1:4321` (loopback only) and opens it in your browser. The studio shows the plan, task board, run timelines, diffs, previews, and deployments. The session token is written to `.ekatools/.env.local`, so subsequent `eka` commands in the same project talk to the running daemon automatically.

## 9. What next

- Preview a task's worktree before approving: `eka preview start --task T-01`
- Deploy the approved result: `eka deploy --provider vercel`
- Learn the model: [docs/concepts.md](concepts.md)
- Full command reference: [docs/cli.md](cli.md)
