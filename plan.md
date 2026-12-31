# ekatools — Product & Engineering Plan

**Version:** 2.1
**Status:** Planning
**License:** MIT
**Primary language:** English
**Last updated:** 2026-12-31

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Background & Motivation](#2-background--motivation)
3. [Target Users](#3-target-users)
4. [Design Principles & Values](#4-design-principles--values)
5. [License](#5-license)
6. [Language & Localization](#6-language--localization)
7. [Scope](#7-scope)
8. [Product Features](#8-product-features)
9. [User Experience](#9-user-experience)
10. [System Architecture](#10-system-architecture)
11. [Tech Stack Choices](#11-tech-stack-choices)
12. [Monorepo Structure](#12-monorepo-structure)
13. [Data Schema](#13-data-schema)
14. [API Contract](#14-api-contract)
15. [API Key Management](#15-api-key-management)
16. [Prompt Engine & Templates](#16-prompt-engine--templates)
17. [Multi-Provider LLM Strategy](#17-multi-provider-llm-strategy)
18. [Agent Runtime & Execution Engine](#18-agent-runtime--execution-engine)
19. [Workspace, Git & Approval Model](#19-workspace-git--approval-model)
20. [Live Preview](#20-live-preview)
21. [Deploy Engine](#21-deploy-engine)
22. [Export Engine](#22-export-engine)
23. [Testing & Quality](#23-testing--quality)
24. [Documentation & Community](#24-documentation--community)
25. [Implementation Roadmap](#25-implementation-roadmap)
26. [Definition of Done — MVP](#26-definition-of-done--mvp)
27. [Risks & Mitigations](#27-risks--mitigations)
28. [Success Metrics](#28-success-metrics)
29. [Appendices](#29-appendices)

---

## 1. Executive Summary

ekatools is a local-first AI build studio. It takes a rough product idea and carries it all the way to a running, deployable application: requirements, architecture, task breakdown, code generation, review, live preview, and deployment.

The product is built around one loop:

```
idea → plan → build → review → preview → deploy → repeat
```

Most AI coding tools start at "write code in my editor." Most product-planning tools stop at "here is your PRD." ekatools closes the gap between the two. A solo developer can type one sentence, get a PRD, a stack recommendation, a dependency-ordered task list, and then watch an agent implement each task on an isolated git branch. Every change is reviewed as a diff before it reaches the working tree. Every task can be previewed in a live dev server before it is merged. When the app is ready, it deploys to Vercel, Netlify, or Cloudflare Pages without leaving the UI.

### What makes it different

| Dimension | Typical planning tool | Typical coding agent | ekatools |
|---|---|---|---|
| Starting point | Blank form | Existing repo | Idea, existing repo, or both |
| Output | Documents | Code edits | Documents **and** running code |
| Execution | None | Chat loop in editor | Built-in agent loop **and** external agent adapters |
| Safety | N/A | Edits working tree directly | Isolated worktree + diff approval |
| Verification | N/A | Run tests manually | Live preview per task, run logs, test runs |
| Delivery | Export Markdown | Push branch | Deploy to Vercel / Netlify / Cloudflare |
| Data location | Vendor cloud | Local editor | Local SQLite + local files, BYOK |
| Cost model | Subscription | Subscription | Free to use, you pay your LLM provider |

### Product shape

- **CLI first.** `eka init`, `eka plan`, `eka build`, `eka preview`, `eka deploy`. Every UI action has a CLI equivalent. The CLI is the source of truth for automation and CI.
- **Local web UI.** Served from `127.0.0.1` on a loopback-only port. No account, no cloud sync, no telemetry.
- **BYOK.** The user supplies their own model keys, or runs a local model through Ollama. ekatools never proxies model traffic through a vendor.
- **Two execution engines.** A built-in agent loop (default) that works with any supported LLM, plus adapters that drive installed coding agents (OpenCode, Claude Code, Cursor Agent, Aider) as child processes.
- **Isolation by default.** Every task runs in its own git worktree on its own branch. Nothing lands in the user's working tree without an explicit approval.
- **Open source under MIT.** The user can use ekatools for anything, including commercial products, and may modify or redistribute it under the MIT terms. See Section 5.

### What "done" looks like for v0.1.0

A new user installs the CLI, runs `eka init` in an empty folder, describes an idea in one sentence, and within fifteen minutes has:

1. A PRD, a stack decision, and a task list persisted locally.
2. At least one task implemented by an agent on a branch.
3. A diff they can review, approve, or reject.
4. A live preview of the result in the browser.
5. A deployment to a hosting provider using their own token.

All state remains on their machine. No account is created. No data leaves the machine except the prompts the user sends to their chosen model provider and the deploy artifacts they explicitly push.

---

## 2. Background & Motivation

### 2.1 The gap between planning and building

AI has made two things cheap: generating text and generating code. It has not made the handoff between them cheap.

A developer who wants to ship a small product today typically does this:

1. Write a rough idea in a notes app.
2. Ask a chat model for a PRD, paste it somewhere.
3. Ask again for a tech stack, get a plausible but generic answer.
4. Ask again for tasks, get a list that ignores dependencies.
5. Open an editor and a coding agent.
6. Re-explain the whole context to the agent.
7. Manually copy task descriptions into prompts.
8. Review diffs in a terminal.
9. Run the dev server in another terminal.
10. Deploy from a third terminal.

Every step loses context. The PRD does not know the repository. The task list does not know the stack decision. The coding agent does not know the acceptance criteria. The preview does not know which task produced the change.

### 2.2 Why existing tools do not solve it

**Planning-only tools** (PRD generators, spec writers) produce documents that are disconnected from execution. The output is a Markdown file the user must re-feed to a different tool. There is no feedback loop, so the plan never learns from what was actually built.

**Coding agents** (CLI agents, editor agents) are excellent at localized changes inside an existing codebase. They are weak at product-level sequencing: deciding what to build first, what depends on what, and when a feature is actually complete. They also assume a human is driving every step.

**No-code builders** generate an app inside a proprietary runtime. The user gets speed but loses the codebase, the ability to use their own agent, and the ability to leave.

**Hosted AI app builders** combine planning and generation, but they own the compute, the keys, and the data. They are subscription products with vendor lock-in, and they cannot touch an existing local repository.

### 2.3 The thesis

The missing product is a **local orchestrator** that owns the loop, not the model and not the code:

- It stores the plan as structured data, not prose, so tasks can be executed and tracked.
- It delegates intelligence to whatever model or agent the user already trusts.
- It isolates execution so that autonomy does not mean losing control.
- It verifies work with a real dev server, not a screenshot.
- It stays on the user's machine, so the user owns the state.

This is a tool for people who want AI to do more of the work without giving up the codebase, the keys, or the ability to walk away.

### 2.4 What changed from the planning-only concept

The first draft of this plan treated ekatools as a planning tool that exported artifacts to other tools. That was too narrow. The value is not the document; the value is the closed loop. This version adds:

- An execution engine with two modes (built-in loop, external agent adapters).
- A workspace and git model with branch isolation and diff approval.
- Live preview of running code, including preview of unmerged task branches.
- Deployment adapters with explicit user confirmation.
- Progress tracking, run logs, task board, and visualizations.

The planning layer remains the entry point. It is no longer the product boundary.

---

## 3. Target Users

### 3.1 Primary: the solo builder

One person, full-stack capable but time-constrained. They have side-project ideas and a day job. They already pay for one or two model subscriptions. They want to go from idea to deployed app in an evening, and they want to understand the code that was produced.

Needs: fast planning, an agent that follows the plan, reviewable diffs, a preview they can click, one-command deploy.
Frustrations: re-explaining context, agents that drift, unreviewable 2,000-line diffs, deployment fiddling.

### 3.2 Secondary: the small product team (2–5 people)

A team prototyping an internal tool or a client MVP. They need shared conventions more than shared compute. Each member runs ekatools locally against the same repository; the plan artifacts are committed, so the team shares the plan through git.

Needs: deterministic artifacts in the repo, task ownership, reproducible runs, a way to review an agent's work like a pull request.
Frustrations: divergent prompts, hidden state in someone's chat history, agents that rewrite unrelated files.

### 3.3 Tertiary: the educator or bootcamp cohort

An instructor wants students to experience the full lifecycle without signing up for five SaaS products. Students bring their own keys or use a local model.

Needs: zero-cost local setup, a readable plan format, guardrails that prevent destructive commands, artifacts students can submit.
Frustrations: paid tiers, cloud accounts, opaque generated code.

### 3.4 Quaternary: the privacy-sensitive organization

A team that cannot send source code to a vendor-controlled orchestration layer. They can use a self-hosted or local model, or an approved provider under their own contract.

Needs: no vendor in the middle, no telemetry, auditable run logs, the ability to pin the exact model and version.
Frustrations: tools that require an account before the first keystroke.

### 3.5 Explicit non-users (for now)

- Non-technical users who want a finished app with no codebase. ekatools assumes the user can read a diff and run a terminal command.
- Teams that need multi-tenant cloud collaboration. That is a different product with a different trust model.
- Users who want ekatools to host their applications. ekatools deploys to the user's own provider account.

---

## 4. Design Principles & Values

### 4.1 The plan is data, not prose

A PRD is stored as structured fields (problem, users, jobs, non-goals, acceptance criteria), not a blob of Markdown. Tasks reference requirement IDs. Runs reference task IDs. This is what makes progress tracking and verification possible. Markdown is an export format, not the source of truth.

### 4.2 The user owns the loop

Autonomy is a dial, not a switch. The user chooses per task whether the agent runs to completion, pauses at each tool call, or only proposes a plan. The default is "execute, then ask for approval before merging." Nothing is irreversible without a click.

### 4.3 Isolation before intelligence

An agent's output quality matters less than its blast radius. Every task runs in a dedicated git worktree. Commands run under a policy. Paths are jailed to the workspace. Network access for shell commands is opt-in. If the agent fails badly, the cost is a deleted worktree.

### 4.4 Local-first, vendor-last

State lives in SQLite and files on disk. The only network calls are the ones the user configured: model providers, package registries during installs, and deploy providers on explicit command. There is no ekatools account, no sync service, no analytics endpoint.

### 4.5 Bring your own intelligence

ekatools does not bundle a model and does not resell tokens. It supports multiple providers, local models, and external agents. The user can switch engines per project or per task without migrating state.

### 4.6 Every action is scriptable

If the UI can do it, the CLI can do it, and the local API can do it. The UI is a client of the same API the CLI uses. This keeps the product automatable and testable, and it prevents the UI from becoming the only path to a feature.

### 4.7 Show the work

The user should always be able to answer: what is the agent doing right now, which files changed, why did it change them, what did the command output, and what will be deployed. Streaming logs, diffs, and event history are core features, not debug views.

### 4.8 Boring where it counts

The execution substrate uses boring, inspectable primitives: git, child processes, a local HTTP server, SQLite, and the filesystem. Cleverness belongs in the planning and orchestration layers, not in the mechanism that touches the user's code.

### 4.9 Open source under MIT

The MIT license keeps ekatools free to use, modify, and redistribute, including for commercial work and hosted services, provided the copyright and license notice are preserved. See Section 5.

### 4.10 No dark patterns

No trial timers, no feature gates, no upsell prompts, no "upgrade to unlock deploy." Every feature described in this document is available to every user.

---

## 5. License

### 5.1 Selected license

ekatools is released under the **MIT License**, an OSI-approved permissive
open-source license. The authoritative text lives in `LICENSE`; the copyright
line is `Copyright (c) 2026 ekatools contributors`.

### 5.2 Why MIT

MIT was selected to make ekatools genuinely open source: short, permissive,
widely understood, and compatible with commercial adoption, modification,
redistribution, and hosted offerings. Earlier drafts explored a custom
source-available license that blocked resale; the project owner replaced it
with MIT. MIT permits resale and paid hosting as long as the copyright notice
and permission notice are preserved. The license does not grant trademark
rights in the ekatools name.

### 5.3 What MIT permits

- Use, copy, modify, merge, publish, distribute, sublicense, and sell copies of
  the software.
- Use in commercial, personal, and client projects.
- Self-host or offer hosted and managed services.
- Output generated with ekatools (plans, code, diffs, exports) belongs to the
  user and carries no additional license terms from ekatools.

The only condition is preserving the copyright notice and permission notice in
copies or substantial portions of the software. The software is provided "as
is" without warranty; see `LICENSE` for the full liability limitation.

### 5.4 README wording

> **License:** MIT. You can use, modify, distribute, and sell ekatools, including as part of a commercial product or hosted service, as long as the copyright notice and permission notice are included. Plans, code, and other output you generate with ekatools are yours. See [LICENSE](LICENSE) and the [License FAQ](docs/license-faq.md).

### 5.5 FAQ

`docs/license-faq.md` answers common questions: commercial use, selling or
hosting ekatools, modifying and redistributing, ownership of generated output,
data locality, provider key storage, and trademark clarity.

---

## 6. Language & Localization

### 6.1 Primary language

English is the only supported interface language in v0.1.0. All code identifiers, comments, commit messages, logs, API errors, and documentation are English.

### 6.2 Why not bilingual from day one

Bilingual UI doubles the surface area of every string, every test, and every prompt. The planning layer already deals with user text in any language, so non-English users are not blocked: they can write the idea in Indonesian and receive English artifacts, or instruct the model to produce artifacts in Indonesian through a project setting.

### 6.3 Indonesian support path

Indonesian is the first planned localization, delivered as a separate repository `ekatools-id` containing:

- Translation catalogs for UI strings.
- Localized prompt templates.
- Localized documentation.

The core repository exposes a message catalog interface (`t(key, params)`) from v0.1.0 so localization does not require refactoring later. Localization is P2, after the build loop is stable.

### 6.4 User-generated language

Artifacts follow a per-project `outputLanguage` setting (`en`, `id`, or `auto`). `auto` mirrors the language of the idea text. Code comments and commit messages stay English regardless, to keep repositories consistent.

---

## 7. Scope

### 7.1 In scope for v0.1.0 (MVP)

**Planning**
- Project initialization in a new or existing folder.
- PRD generation with structured fields and acceptance criteria.
- Stack recommendation with rationale and alternatives.
- Task breakdown with dependencies, estimates, and acceptance criteria.
- Artifact editing, versioning, and Markdown/JSON export.

**Execution**
- Git detection, workspace initialization, `.ekatools/` state directory.
- Per-task branch and worktree creation.
- Built-in agent loop with a fixed tool set and policy enforcement.
- Adapters for OpenCode, Claude Code, Cursor Agent, and Aider when installed.
- Streaming run logs with persisted event history.
- Diff review with per-file and per-hunk approval.
- "Request changes" loop that feeds review notes back to the agent.
- Task board with statuses, dependencies, and progress.
- Token and cost tracking per run, with a per-task budget.

**Preview**
- Dev server detection and lifecycle management.
- Reverse proxy with WebSocket support, embedded in the UI.
- Preview of a task's worktree before approval.
- Runtime log and error panel.

**Deploy**
- Vercel, Netlify, and Cloudflare Pages adapters.
- Deploy from a chosen branch or commit, with explicit confirmation.
- Deployment records with URL, status, and logs.
- Environment variable management per provider.

**Platform**
- CLI covering every UI action.
- Local HTTP API bound to loopback.
- BYOK key storage with masking.
- Provider health checks and `eka doctor`.
- Mermaid architecture and dependency visualizations.
- SQLite persistence, no telemetry.

### 7.2 Out of scope for v0.1.0

- Multi-user collaboration, accounts, or cloud sync.
- Hosted execution or hosted previews.
- Mobile apps.
- Windows-native support (WSL is the supported path; native Windows is P2).
- Automatic pull request creation on remote hosts (P1).
- Rollback to a previous deployment (P1).
- Monorepo-aware multi-app preview (P1).
- Fine-tuning or training.
- Billing, subscriptions, or paid tiers of any kind.

### 7.3 Deliberately deferred, not rejected

- Autonomous continuous mode that builds the entire task list unattended (P2, after approval ergonomics are proven).
- Team review workflows with multiple approvers (P2).
- Plugin API for third-party adapters (P2).
- Container sandboxing via Docker (P2; the default is process isolation with policy).
- Additional deploy targets: Fly.io, Railway, Render, AWS (P2).
- Additional agent adapters (P3).

### 7.4 Scope discipline

A feature is in scope only if it strengthens the loop: plan → build → review → preview → deploy. Features that improve planning but not execution, or execution but not verification, are deprioritized. The product is judged by whether a user ships something, not by how many documents it can generate.

### 7.5 Domain extensibility

ekatools is not web-only by design, but v0.1.0 ships web adapters only. The distinction matters: the core loop is domain-agnostic, and only the last mile (how work is verified and delivered) is domain-specific.

**What is already domain-agnostic**

Planning, task graph, worktree isolation, tool policy, diff approval, run logs, budget tracking, and progress views operate on text files and commands. They do not know or care which language or domain the project is in. Roughly 80% of the architecture is reusable as-is.

**What is domain-specific**

Two steps assume a web application:

- **Live preview** (Section 20) assumes a dev server, HTTP, and an embedded iframe.
- **Deploy** (Section 21) assumes Vercel, Netlify, or Cloudflare Pages.

Both are specialized behind two interfaces so that other domains are additive rather than a rewrite:

```ts
export interface VerificationAdapter {
  readonly id: string                 // 'web-dev-server' | 'cli-run' | 'test-suite' | 'metric-eval'
  build(ctx: WorkspaceContext): Promise<BuildResult>
  run(ctx: WorkspaceContext): Promise<Observation>
  describe(): string                  // human label: "dev server", "CLI run", "test report"
}

export interface Observation {
  kind: 'url' | 'terminal' | 'screenshot' | 'test-report' | 'metric' | 'artifact'
  payload: unknown
  ok: boolean
  summary: string
}

export interface DeliveryAdapter {
  readonly id: string                 // 'vercel' | 'netlify' | 'cloudflare' | 'npm-publish' | 'binary-release' | 'apply-plan'
  prepare(ctx: WorkspaceContext, target: DeliveryTarget): Promise<DeliveryPlan>
  deliver(plan: DeliveryPlan): Promise<DeliveryResult>
  rollback?(result: DeliveryResult): Promise<void>
}
```

"Preview" in the UI is a view over `Observation`; "Deploy" is a view over `DeliveryAdapter`. The web dev server and the iframe are simply the first implementation of those views.

**Domain realism tiers**

Domain fit depends on three questions: is the source text, can success be proven automatically, and can the result be observed without a human judging taste.

| Tier | Domains | What changes |
|---|---|---|
| Works nearly as-is | CLI tools, libraries/SDKs, backend services, data pipelines, infrastructure-as-code (with stricter approval), documentation sites | Verification is a command run and a test report; delivery is a published package, image, or applied plan |
| Needs a verification adapter | Mobile apps, desktop apps, firmware, ML experiments | Build plus emulator/simulator/screenshot/eval harness; delivery is a binary, store build, or model artifact |
| Not a fit | Physical products, hardware without a simulator, visual design, video, audio, anything judged subjectively | No meaningful diff, no automated proof of success, no executable result |

**Decision**

- Web is the reference implementation for v0.1.0.
- The two interfaces above are introduced as seams now, even though only web implementations exist.
- The abstraction is proven by implementing a second domain after MVP, chosen for the cheapest verification path: a CLI tool or an API service (run + test, no new infrastructure).
- The README and site do not claim "works for any project" until a second domain has shipped and passed the Definition of Done for its verification path.
- Spreadsheet-style or binary-centric workflows are out of scope; they break the diff-and-approve model rather than extending it.

---

## 8. Product Features

Priority scale: **P0** = required for v0.1.0, **P1** = next release, **P2** = later, **P3** = opportunistic.

### 8.1 Planning features

#### F-01 — Project initialization

- **Description:** Create a project from an idea, an existing repository, or a template. Establishes `.ekatools/`, detects git, records stack hints.
- **User story:** As a builder, I want to start from an empty folder or an existing repo so that I do not have to restructure my work.
- **Input:** Directory path, optional idea text, optional template.
- **Process:** Validate path, detect git, create state dir, insert project row, detect package manager and frameworks, write `project.json`.
- **Output:** Project record, `.ekatools/` tree, detection report.
- **Acceptance:** `eka init` works in an empty dir and in a repo with uncommitted changes without modifying tracked files; detection report lists package manager, framework, and test runner when present.
- **Priority:** P0
- **Depends on:** —
- **Example:** `eka init --name invoice-app --idea "Invoice app for freelancers"`

#### F-02 — PRD generation

- **Description:** Generate a structured PRD from an idea, with problem, users, jobs, scope, non-goals, and acceptance criteria.
- **User story:** As a builder, I want a PRD that is specific enough to drive tasks, not a generic essay.
- **Input:** Idea text, optional constraints (budget, platform, deadline), existing repo summary.
- **Process:** Assemble prompt with schema, stream model output, validate against Zod schema, retry once on invalid JSON, persist version.
- **Output:** PRD artifact with stable requirement IDs (`R-01`, `R-02`, …).
- **Acceptance:** Output validates against schema; every requirement has an ID and at least one acceptance criterion; regeneration creates a new version without destroying the old one.
- **Priority:** P0
- **Depends on:** F-01
- **Example:** Requirement `R-03: Users can create an invoice with line items and tax.`

#### F-03 — Stack recommendation

- **Description:** Recommend a stack with rationale, alternatives, and rejected options, constrained by the user's environment and preferences.
- **User story:** As a builder, I want a stack decision I can defend, not a popularity contest.
- **Input:** PRD, detected environment, user preferences (language, hosting, database), constraints.
- **Process:** Prompt with a decision matrix schema, validate, persist, render as a table plus ADR-style notes.
- **Output:** Stack artifact with primary choice, alternatives, risks, and install commands.
- **Acceptance:** Every choice has a rationale and at least one alternative; the artifact names concrete versions where relevant; contradictions with detected environment are flagged.
- **Priority:** P0
- **Depends on:** F-02
- **Example:** `Runtime: Bun 1.x — chosen for built-in SQLite and fast installs; alternative: Node 22 + better-sqlite3.`

#### F-04 — Task breakdown

- **Description:** Convert the PRD and stack into dependency-ordered tasks with acceptance criteria and file hints.
- **User story:** As a builder, I want a task list an agent can execute one item at a time.
- **Input:** PRD, stack artifact, repository structure.
- **Process:** Prompt for a task graph, validate acyclicity, compute topological order, persist tasks and dependencies.
- **Output:** Task list with IDs, dependencies, priority, estimate, acceptance criteria, and suggested files.
- **Acceptance:** Graph is acyclic; every requirement maps to at least one task; every task has testable acceptance criteria; no task is larger than one agent run by the configured budget heuristic.
- **Priority:** P0
- **Depends on:** F-03
- **Example:** `T-04 Add invoice line item editor — depends on T-02, T-03 — 1 run — acceptance: add, edit, delete line items with totals updating.`

#### F-05 — Artifact editing and versioning

- **Description:** Edit generated artifacts in the UI or with `$EDITOR`, with version history and diff between versions.
- **User story:** As a builder, I want to correct the model's plan before spending tokens on code.
- **Input:** Artifact ID, edited content.
- **Process:** Validate schema, write new version, keep prior versions, mark downstream artifacts stale.
- **Output:** New artifact version, staleness flags on dependent tasks.
- **Acceptance:** Edits survive restart; stale dependents are visibly flagged; reverting to a prior version is one action.
- **Priority:** P0
- **Depends on:** F-02
- **Example:** Editing `R-03` marks `T-04` stale and offers to regenerate it.

#### F-06 — Artifact export

- **Description:** Export artifacts as Markdown or JSON, individually or as a bundle.
- **User story:** As a builder, I want my plan in the repo so my team and my agent can read it.
- **Input:** Project ID, format, target path.
- **Process:** Render templates, write files, optionally commit.
- **Output:** `docs/` tree or JSON bundle.
- **Acceptance:** Exported Markdown round-trips the structured fields without loss; JSON matches the public schema.
- **Priority:** P0
- **Depends on:** F-02
- **Example:** `eka export --format markdown --out docs/plan`

### 8.2 Execution features

#### F-07 — Workspace and git preparation

- **Description:** Prepare an isolated execution area: verify git, choose base branch, create `.ekatools/` subdirectories, ensure ignore rules.
- **User story:** As a builder, I want agents to work without touching my current checkout.
- **Input:** Project ID, base ref.
- **Process:** Check clean/dirty state, resolve base commit, create worktree root, write ignore entries, record baseline.
- **Output:** Workspace record, base commit SHA.
- **Acceptance:** Dirty working tree is allowed but warned; no tracked file is modified by preparation; worktree root is inside `.ekatools/` and ignored.
- **Priority:** P0
- **Depends on:** F-01
- **Example:** `eka workspace prepare --base main`

#### F-08 — Task branch and worktree

- **Description:** Create a branch and worktree per task, named deterministically.
- **User story:** As a builder, I want each task's changes isolated so I can compare and discard them independently.
- **Input:** Task ID, base commit.
- **Process:** `git worktree add .ekatools/worktrees/<taskId> -b eka/<taskId>-<slug> <base>`, record mapping.
- **Output:** Worktree path, branch name, base SHA.
- **Acceptance:** Two tasks can run in parallel without file conflicts; removing a worktree leaves the main checkout untouched; branch names are unique and readable.
- **Priority:** P0
- **Depends on:** F-07
- **Example:** `eka task start T-04` → branch `eka/T-04-invoice-line-items`

#### F-09 — Built-in agent loop

- **Description:** A model-driven loop that plans, calls tools, observes results, and iterates until the task's acceptance criteria are met or the budget is exhausted.
- **User story:** As a builder without a coding-agent CLI installed, I want ekatools to do the work itself.
- **Input:** Task, worktree, model config, tool policy, budget.
- **Process:** Build context, request tool calls, execute under policy, append observations, detect completion, run verification command, stop on budget or step limit.
- **Output:** Commits in the worktree, run record, event stream, final summary.
- **Acceptance:** Loop stops deterministically at step/budget limits; every tool call is logged; a failing verification command is surfaced, not hidden; cancellation stops the process within two seconds.
- **Priority:** P0
- **Depends on:** F-08
- **Example:** Steps: read files → write component → run tests → fix → commit.

#### F-10 — External agent adapters

- **Description:** Drive installed coding agents as child processes in the task worktree.
- **User story:** As a builder who already trusts OpenCode or Claude Code, I want to use it without leaving ekatools.
- **Input:** Adapter ID, task prompt, worktree, adapter options.
- **Process:** Detect binary, spawn with non-interactive flags, parse output into normalized events, capture exit code, collect diff.
- **Output:** Normalized event stream, diff, exit status.
- **Acceptance:** Missing binary produces an actionable error; adapter output is normalized to the same event shape as the built-in loop; cancel sends SIGTERM then SIGKILL after timeout.
- **Priority:** P0 (OpenCode, Claude Code), P1 (Cursor Agent, Aider)
- **Depends on:** F-08
- **Example:** `eka build T-04 --agent opencode`

#### F-11 — Tool policy and command guardrails

- **Description:** A policy layer that decides which tools and shell commands an agent may run.
- **User story:** As a builder, I want autonomy without risking my machine.
- **Input:** Policy config, tool call.
- **Process:** Classify command, check allow/deny lists, jail paths, enforce timeout and output cap, redact secrets, optionally require confirmation.
- **Output:** Allow, deny, or ask decision with reason.
- **Acceptance:** Destructive patterns (`rm -rf /`, `sudo`, `curl | sh`, force push) are denied by default; path traversal outside the worktree is denied; denials are visible in the event log; policy is editable per project.
- **Priority:** P0
- **Depends on:** F-09
- **Example:** `npm test` allowed; `git push --force` denied; `rm -rf node_modules` allowed with confirmation.

#### F-12 — Run logs and event stream

- **Description:** Stream every step, tool call, command output, and status change to the UI and CLI, and persist it.
- **User story:** As a builder, I want to see what the agent is doing and read it later.
- **Input:** Run ID.
- **Process:** Emit typed events to an in-process bus, fan out over SSE, append to `run_events`, mirror to CLI renderer.
- **Output:** Live log view, replayable history, downloadable log file.
- **Acceptance:** Events survive restart and replay in order; a dropped client can resume from `Last-Event-ID`; output is capped per event with truncation markers.
- **Priority:** P0
- **Depends on:** F-09
- **Example:** `eka logs T-04 --follow`

#### F-13 — Diff review and approval

- **Description:** Present the task's changes as a reviewable diff with per-file and per-hunk decisions.
- **User story:** As a builder, I want to approve only the changes I understand.
- **Input:** Task ID, diff scope.
- **Process:** Compute diff between base and task branch, render with syntax highlighting, collect decisions, apply approved hunks to the target branch, record approval.
- **Output:** Merge commit or squash, approval record, updated task status.
- **Acceptance:** Rejected hunks never reach the target branch; partial approval produces a coherent tree or refuses with an explanation; approval is idempotent.
- **Priority:** P0
- **Depends on:** F-08
- **Example:** Approve `src/components/LineItems.tsx`, reject `package.json` version bump.

#### F-14 — Request changes loop

- **Description:** Send review notes back to the same agent session in the same worktree for another iteration.
- **User story:** As a builder, I want to say "use the existing Button component" and get a revised diff.
- **Input:** Task ID, review notes, optional file/hunk anchors.
- **Process:** Append notes to run context, resume or restart adapter, produce new commits, recompute diff.
- **Output:** Updated diff, new run record linked to the previous one.
- **Acceptance:** Notes are preserved in the run history; the worktree is reused so context is not lost; iteration count is visible and bounded.
- **Priority:** P0
- **Depends on:** F-13
- **Example:** `eka review T-04 --request-changes "Reuse the existing Button component."`

#### F-15 — Task board and progress

- **Description:** Kanban board and list view with statuses, blockers, and progress rollups.
- **User story:** As a builder, I want to know what is done, what is running, and what is blocked.
- **Input:** Project ID, filters.
- **Process:** Derive status from task and run records, render board, update over SSE.
- **Output:** Board view, progress percentages, blocked-task reasons.
- **Acceptance:** Status changes appear without refresh; blocked tasks name the blocking dependency; progress counts only verified tasks.
- **Priority:** P0
- **Depends on:** F-04, F-09
- **Example:** `12 tasks: 5 done, 1 running, 2 in review, 4 backlog.`

#### F-16 — Dependency and architecture visualization

- **Description:** Render task dependency graphs, module structure, and data flow as Mermaid diagrams.
- **User story:** As a builder, I want to see the shape of the plan and the codebase at a glance.
- **Input:** Task graph, repo scan.
- **Process:** Generate Mermaid source, render client-side, export SVG/PNG.
- **Output:** Interactive diagrams, exportable images.
- **Acceptance:** Graph reflects stored dependencies, not model prose; cycles are impossible by construction; large graphs remain readable with filtering.
- **Priority:** P0 (task graph), P1 (module map)
- **Depends on:** F-04
- **Example:** `eka graph tasks --format mermaid`

#### F-17 — Budget and usage tracking

- **Description:** Track tokens, estimated cost, wall-clock time, and step count per run, with a per-task budget.
- **User story:** As a builder, I want to stop a runaway agent before it costs me money.
- **Input:** Run ID, model pricing table.
- **Process:** Accumulate usage from provider responses or adapter telemetry, compare to budget, halt on exceed.
- **Output:** Usage record, budget warnings, halt event.
- **Acceptance:** Budget halt is enforced mid-run; cost estimates label their assumptions; usage is visible per task and per project.
- **Priority:** P0
- **Depends on:** F-09
- **Example:** `T-04 halted at 180k tokens (budget 200k) after 14 steps.`

### 8.3 Preview features

#### F-18 — Dev server manager

- **Description:** Detect the project's dev command, start it on a free port, monitor health, and stop it cleanly.
- **User story:** As a builder, I want the app running without managing terminals.
- **Input:** Project or worktree, detected framework, optional command override.
- **Process:** Resolve script from `package.json` or framework defaults, allocate port, spawn, wait for readiness, capture logs, supervise restarts.
- **Output:** Preview session with URL, port, status, logs.
- **Acceptance:** Port collisions are resolved automatically; a crashed server is reported with the last 100 log lines; stopping the session kills the whole process group.
- **Priority:** P0
- **Depends on:** F-07
- **Example:** `eka preview start --task T-04` → `http://127.0.0.1:5174`

#### F-19 — Embedded preview proxy

- **Description:** Proxy the dev server through the ekatools origin so the UI can embed it in an iframe with WebSocket support.
- **User story:** As a builder, I want to click through the app next to the task that produced it.
- **Input:** Preview session, request path.
- **Process:** Reverse proxy HTTP and WS, rewrite only what is necessary, isolate cookies by path.
- **Output:** Embedded preview, device-size presets, open-in-tab.
- **Acceptance:** HMR works through the proxy; assets resolve; the proxy binds to loopback only; a session token is required.
- **Priority:** P0
- **Depends on:** F-18
- **Example:** Editing a component triggers HMR inside the embedded preview.

#### F-20 — Preview before approval

- **Description:** Start a preview from the task worktree so the user can test the change before merging.
- **User story:** As a builder, I want to try the feature before I approve the diff.
- **Input:** Task ID.
- **Process:** Start a preview session rooted at the worktree, install dependencies if needed, expose a labeled preview.
- **Output:** Task-scoped preview URL, side-by-side with the diff.
- **Acceptance:** Preview uses the worktree's code, not the base branch; dependency install is explicit and logged; cleanup removes the session.
- **Priority:** P0
- **Depends on:** F-18, F-08
- **Example:** `Preview T-04` shows the new line-item editor before merge.

#### F-21 — Runtime error panel

- **Description:** Surface dev-server errors and browser console errors alongside the preview.
- **User story:** As a builder, I want to know why the preview is blank.
- **Input:** Preview session.
- **Process:** Parse server stderr for stack traces, capture injected console errors from the iframe, group by file.
- **Output:** Error list with file links and copyable text.
- **Acceptance:** Errors are attributed to a file when the stack provides one; duplicates are grouped; clearing the panel does not hide new errors.
- **Priority:** P1
- **Depends on:** F-19
- **Example:** `TypeError: Cannot read properties of undefined (reading 'map') — LineItems.tsx:42`

### 8.4 Deploy features

#### F-22 — Deploy adapters

- **Description:** Deploy the built app to Vercel, Netlify, or Cloudflare Pages using the user's account.
- **User story:** As a builder, I want a shareable URL without leaving the tool.
- **Input:** Provider, project settings, branch or commit, environment variables.
- **Process:** Validate token, run provider CLI or API, stream build logs, record deployment.
- **Output:** Deployment record with URL, status, logs, commit SHA.
- **Acceptance:** Missing or invalid token fails before build with a clear message; logs stream live; failed deployments keep logs and do not report success.
- **Priority:** P0 (Vercel), P0 (Netlify), P1 (Cloudflare Pages)
- **Depends on:** F-13
- **Example:** `eka deploy --provider vercel --prod`

#### F-23 — Environment and secret handling

- **Description:** Manage per-provider environment variables with masking and scope.
- **User story:** As a builder, I want to set `DATABASE_URL` once and not leak it in logs.
- **Input:** Key, value, scope (project/provider), environment.
- **Process:** Encrypt at rest where possible, store locally, inject at deploy time, redact in logs.
- **Output:** Env var records, masked display, deploy-time injection.
- **Acceptance:** Values are never printed unmasked; logs redact known secrets; deleting a var removes it from the next deploy.
- **Priority:** P0
- **Depends on:** F-22
- **Example:** `eka env set DATABASE_URL --provider vercel --scope production`

#### F-24 — Deployment history and rollback

- **Description:** List past deployments and restore a previous one.
- **User story:** As a builder, I want to undo a bad deploy.
- **Input:** Deployment ID.
- **Process:** Query provider API, promote a prior deployment, record the action.
- **Output:** Updated deployment state.
- **Acceptance:** Rollback is explicit and confirmed; the action is logged with the actor and timestamp.
- **Priority:** P1
- **Depends on:** F-22
- **Example:** `eka deploy rollback dpl_123`

### 8.5 Platform features

#### F-25 — BYOK key management

- **Description:** Store model and deploy credentials locally with masking, validation, and per-provider scoping.
- **User story:** As a builder, I want to use my own keys and know where they live.
- **Input:** Provider, key, optional base URL.
- **Process:** Validate format, test with a cheap request, store in `.ekatools/.env.local` or OS keychain, mask in UI and logs.
- **Output:** Provider config, health status.
- **Acceptance:** Keys never appear in exported artifacts or logs; invalid keys fail fast with the provider's message; keys can be removed cleanly.
- **Priority:** P0
- **Depends on:** —
- **Example:** `eka config set-key openai`

#### F-26 — Agent detection and doctor

- **Description:** Detect installed agent CLIs, model providers, runtimes, and common misconfigurations.
- **User story:** As a builder, I want to know what will work before I start.
- **Input:** None.
- **Process:** Probe binaries, versions, env vars, network reachability (optional), report a checklist.
- **Output:** Doctor report with fixes.
- **Acceptance:** Every failed check includes a remediation command; no check sends source code anywhere.
- **Priority:** P0
- **Depends on:** —
- **Example:** `eka doctor` → `✓ git 2.43  ✓ bun 1.5  ✗ OPENAI_API_KEY missing`

#### F-27 — CLI

- **Description:** Full command surface mirroring the UI.
- **User story:** As a builder, I want to automate and script the whole loop.
- **Input:** Commands and flags.
- **Process:** Parse, call local API or core directly, render human or JSON output.
- **Output:** Exit codes, structured output with `--json`.
- **Acceptance:** Every UI action has a command; `--json` output is stable and documented; exit codes distinguish user error from system error.
- **Priority:** P0
- **Depends on:** F-28
- **Example:** `eka build --all --agent builtin --yes`

#### F-28 — Local API and server

- **Description:** Loopback HTTP server exposing the same operations as the CLI and UI.
- **User story:** As a builder, I want to integrate ekatools with my own scripts and tools.
- **Input:** HTTP requests with session token.
- **Process:** Route, validate with Zod, call core services, stream events.
- **Output:** JSON responses, SSE streams.
- **Acceptance:** Binds to `127.0.0.1` only; requires a per-session token; CORS restricted to the local UI origin; errors follow one shape.
- **Priority:** P0
- **Depends on:** —
- **Example:** `curl -H "Authorization: Bearer $EKA_TOKEN" localhost:4321/api/projects`

#### F-29 — Notifications

- **Description:** Desktop notification when a run finishes, fails, or needs approval.
- **User story:** As a builder, I want to tab away while a task runs.
- **Input:** Event bus.
- **Process:** Filter by preference, send OS notification, optionally a webhook.
- **Output:** Notification.
- **Acceptance:** Disabled by default for webhooks; no notification content includes secrets or full diffs.
- **Priority:** P1
- **Depends on:** F-12
- **Example:** `T-04 finished — 3 files changed, awaiting review.`

#### F-30 — Templates and presets

- **Description:** Start from curated stacks (Next.js SaaS, Hono API, Vite SPA, Astro site) with matching task presets.
- **User story:** As a builder, I want a sane default instead of a blank page.
- **Input:** Template ID.
- **Process:** Copy scaffold, seed stack artifact, generate tasks from preset.
- **Output:** Initialized project.
- **Acceptance:** Templates are versioned; generated tasks pass schema validation; no template requires a paid service to run locally.
- **Priority:** P1
- **Depends on:** F-01
- **Example:** `eka init --template next-saas`

#### F-31 — Import existing repository

- **Description:** Analyze an existing repo and propose a plan that matches reality.
- **User story:** As a builder with a half-built app, I want the plan to reflect my code.
- **Input:** Repo path.
- **Process:** Scan structure, detect stack, summarize modules, generate PRD gaps and tasks.
- **Output:** Detected stack, proposed tasks, risk notes.
- **Acceptance:** Scan respects ignore rules; large repos are sampled with disclosure; no file contents leave the machine except as prompt context the user approves.
- **Priority:** P1
- **Depends on:** F-01
- **Example:** `eka init --from-repo . --analyze`

#### F-32 — Multi-project workspace

- **Description:** Manage several projects from one running instance.
- **User story:** As a builder, I want to switch between client projects without restarting.
- **Input:** Project registry.
- **Process:** Track project roots, isolate state, lazy-load.
- **Output:** Project switcher.
- **Acceptance:** State does not leak across projects; deleting a project does not delete its folder without confirmation.
- **Priority:** P1
- **Depends on:** F-01
- **Example:** `eka projects list`

---

## 9. User Experience

### 9.1 Experience goals

| Goal | Target |
|---|---|
| Idea to first PRD | under 3 minutes |
| Idea to first task list | under 6 minutes |
| Idea to first approved code change | under 20 minutes on a small task |
| Clicks from run finished to preview | 1 |
| Clicks from approved diff to deployed URL | 2 plus confirmation |
| Terminal windows the user must manage | 0 |

The UI is a control room, not a chat box. The primary objects are projects, tasks, runs, diffs, previews, and deployments. Chat exists per task, but it is scoped to a task and its worktree.

### 9.2 First run

```
$ eka init
┌ ekatools 0.1.0 ──────────────────────────────┐
│ Local-first AI build studio                   │
│ No account. No telemetry. Your keys, your code│
└───────────────────────────────────────────────┘

? Project folder: ./invoice-app
? Describe the product in one sentence:
  An invoice app for freelancers with clients, line items, tax, and PDF export.
? Output language: English
? Model provider: (detected) OpenAI — gpt-4.1
? Execution engine: built-in (recommended) / external agent

✓ Created .ekatools/
✓ Git repository detected (main @ 3f2a1c9)
✓ Stack hints: TypeScript, Bun, React

Next: eka plan
```

If no model key is configured, `eka init` offers three paths: paste a key, use a local Ollama model, or continue with planning disabled until a key exists. It never blocks on account creation.

### 9.3 Planning flow

```
$ eka plan
◇ Drafting PRD .......................... 12s  (2,140 tokens)
◇ Recommending stack ...................  6s  (1,180 tokens)
◇ Breaking down tasks .................  9s  (2,760 tokens)

PRD v1        docs are in .ekatools/artifacts/
Stack         Bun + Hono + React + SQLite
Tasks         12 (4 P0, 6 P1, 2 P2)

? Open the studio in your browser? (Y/n)
→ http://127.0.0.1:4321
```

In the UI, the plan appears as three linked panels: requirements on the left, stack in the middle, task graph on the right. Editing a requirement marks dependent tasks stale and offers regeneration.

### 9.4 Build flow

```
$ eka build T-04
◇ Preparing worktree ................... done
  branch  eka/T-04-invoice-line-items
  base    main @ 3f2a1c9
◇ Agent: built-in (openai/gpt-4.1)
  step 1  read   src/routes/invoices.tsx
  step 2  read   src/components/Button.tsx
  step 3  write  src/components/LineItems.tsx
  step 4  run    bun test src/components/LineItems.test.tsx
  step 5  fix    src/components/LineItems.tsx
  step 6  run    bun test .......................... pass (7 tests)
  step 7  commit "feat(invoices): add line item editor"
✓ Run finished in 3m 12s — 41k tokens — $0.62

3 files changed  +214 −12
? Review now? (Y/n)
```

The same run in the UI shows a live timeline with tool calls, command output, and a running token counter. The user can pause, cancel, or open the worktree in their editor at any point.

### 9.5 Review flow

```
$ eka review T-04
┌ src/components/LineItems.tsx  +186 −4 ──────────────┐
│  1  + export function LineItems({ invoice }) {      │
│  2  +   const [items, setItems] = useState(          │
│  3  +     invoice.lineItems ?? []                    │
│  4  +   )                                            │
│ ...                                                  │
└──────────────────────────────────────────────────────┘
┌ package.json  +1 −1 ─────────────────────────────────┐
│  - "react": "18.3.1"                                 │
│  + "react": "19.0.0"                                 │
└──────────────────────────────────────────────────────┘

? LineItems.tsx  [a]pprove [r]eject [e]dit [d]iscuss
? package.json   [a]pprove [r]eject [e]dit [d]iscuss
```

Keyboard-first: `a` approves the focused file, `r` rejects, `d` opens a note box that feeds the next iteration, `tab` moves between files, `?` shows help. Partial hunk approval is available in the UI; the CLI offers file-level approval plus `--interactive` for hunks.

After approval, the task moves to `done`, the worktree is removed, and the branch is deleted or kept according to the project setting.

### 9.6 Preview flow

```
$ eka preview start --task T-04
◇ Detected: Vite (bun run dev)
◇ Port 5173 busy → using 5174
✓ Preview ready: http://127.0.0.1:4321/preview/T-04

  embedded at /tasks/T-04/preview
  HMR connected
```

In the UI the preview sits beside the diff. The user can toggle between "base branch" and "task branch" to compare behavior, resize to mobile/tablet/desktop, and open the console panel.

### 9.7 Deploy flow

```
$ eka deploy --provider vercel
◇ Project: invoice-app
◇ Branch: main @ 7c1d9aa (approved T-04 merged)
◇ Build: bun run build ....................... pass
◇ Upload ................................... 42 files
✓ Deployed: https://invoice-app-abc123.vercel.app
  logs: .ekatools/deployments/dpl_abc123.log
```

Deployment requires an explicit confirmation in both CLI and UI. The confirmation shows the provider, the branch, the commit SHA, and the environment. There is no auto-deploy on approval unless the user opts in per project.

### 9.8 Information architecture (web UI)

```
/                         project list or last project
/p/:projectId             overview: progress, next task, recent runs
/p/:projectId/plan        PRD, stack, task graph
/p/:projectId/board       kanban
/p/:projectId/tasks/:id   task detail: runs, diff, preview, chat
/p/:projectId/runs        run history and logs
/p/:projectId/preview     full-screen preview
/p/:projectId/deploy      deployments, env vars
/p/:projectId/settings    model, agent, policy, git, budget
```

### 9.9 Wireframes

**Task detail (desktop)**

```
┌──────────────────────────────────────────────────────────────────────┐
│ ekatools   invoice-app   Board  Plan  Runs  Deploy      ● server ok  │
├───────────────┬──────────────────────────────────┬───────────────────┤
│ T-04          │ Diff                             │ Preview           │
│ Line items    │ ┌──────────────────────────────┐ │ ┌───────────────┐ │
│ ● in review   │ │ LineItems.tsx      +186 −4   │ │ │               │ │
│               │ │ 1 + export function ...      │ │ │  [app render] │ │
│ Depends on    │ │ 2 +   const [items, ...      │ │ │               │ │
│  T-02 ✓       │ │ ...                          │ │ │               │ │
│  T-03 ✓       │ │                              │ │ └───────────────┘ │
│               │ │ package.json        +1 −1    │ │ base | task       │
│ Acceptance    │ └──────────────────────────────┘ │ ▸ console (0)     │
│  add item     │ [Approve all] [Request changes]  │                   │
│  edit item    │                                  │                   │
│  totals       │ Run log ▾                        │                   │
└───────────────┴──────────────────────────────────┴───────────────────┘
```

**Board (desktop)**

```
Backlog (4)        Running (1)      Review (2)       Done (5)
┌────────────┐     ┌────────────┐   ┌────────────┐   ┌────────────┐
│ T-09 PDF   │     │ T-04 Line  │   │ T-05 Tax   │   │ T-01 Init  │
│ export     │     │ items      │   │ rules      │   │ T-02 Auth  │
│ ▸ 2 deps   │     │ ▸ step 5/9 │   │ +2 −0      │   │ T-03 DB    │
└────────────┘     └────────────┘   └────────────┘   └────────────┘
```

**Mobile:** the board collapses to a status list; task detail becomes tabs (Diff / Preview / Logs). Preview is read-only below 640px to avoid fighting gestures.

### 9.10 Accessibility and ergonomics

- All interactive elements reachable by keyboard; focus rings visible.
- Color is never the only status signal (icon plus label).
- Diff colors meet WCAG AA contrast; a high-contrast theme is available.
- Log streaming pauses when the user scrolls up and offers "jump to live."
- Long-running operations always expose cancel; nothing is a modal dead end.

### 9.11 Failure UX

| Failure | What the user sees | Recovery |
|---|---|---|
| No API key | Inline banner naming the missing env var | Link to key setup, retry button |
| Model returns invalid JSON | "The model returned an invalid plan" plus raw output toggle | Retry, switch model, edit manually |
| Agent CLI missing | Adapter marked unavailable with install hint | Switch to built-in loop |
| Command denied by policy | Event log entry with rule and reason | Edit policy or run manually |
| Dev server crash | Last 100 log lines, exit code | Restart, open logs, edit command |
| Deploy token invalid | Provider error verbatim | Update token, retry |
| Merge conflict on approval | Conflicting files listed, approval paused | Rebase task branch, resolve in editor |

---

## 10. System Architecture

### 10.1 Component diagram

```mermaid
flowchart TB
  subgraph Client
    CLI[CLI<br/>eka]
    WEB[Web UI<br/>React + Vite]
  end

  subgraph Local["Local server (127.0.0.1:4321)"]
    API[HTTP API<br/>Hono]
    SSE[Event stream<br/>SSE]
    CORE[Core services]
    ORCH[Run orchestrator]
    BUS[Event bus]
  end

  subgraph Runtime
    BUILTIN[Built-in agent loop]
    ADAPTERS[Agent adapters<br/>OpenCode · Claude Code<br/>Cursor · Aider]
    POLICY[Tool policy<br/>+ path jail]
    WS[Workspace manager]
    GIT[Git service]
  end

  subgraph Services
    PREVIEW[Preview manager<br/>+ reverse proxy]
    DEPLOY[Deploy manager]
    SECRETS[Secret store]
    USAGE[Usage meter]
  end

  subgraph Storage
    DB[(SQLite<br/>.ekatools/state.db)]
    FILES[(Artifacts, logs,<br/>worktrees)]
    REPO[(User git repo)]
  end

  subgraph External
    LLM[Model providers]
    AGENTCLI[Agent CLIs]
    HOST[Vercel / Netlify / CF]
    DEV[Dev servers]
  end

  CLI --> API
  WEB --> API
  WEB --> SSE
  API --> CORE
  CORE --> ORCH
  CORE --> PREVIEW
  CORE --> DEPLOY
  CORE --> SECRETS
  ORCH --> BUS
  ORCH --> BUILTIN
  ORCH --> ADAPTERS
  BUILTIN --> POLICY
  ADAPTERS --> POLICY
  BUILTIN --> LLM
  ADAPTERS --> AGENTCLI
  POLICY --> WS
  WS --> GIT
  GIT --> REPO
  WS --> FILES
  CORE --> DB
  PREVIEW --> DEV
  DEPLOY --> HOST
  BUS --> SSE
  BUS --> DB
  ORCH --> USAGE
  USAGE --> DB
```

### 10.2 Layer responsibilities

| Layer | Responsibility | Must not |
|---|---|---|
| CLI | Parse commands, call the API or core, render output | Contain business logic |
| Web UI | Present state, collect decisions, stream events | Talk to providers directly |
| HTTP API | Validate input, authorize, route, stream | Hold long-lived run state in memory only |
| Core services | Own domain rules and persistence | Spawn processes without the orchestrator |
| Run orchestrator | Sequence runs, enforce budgets, emit events | Execute tools itself |
| Agent runtime | Produce tool calls or child-process output | Decide policy |
| Tool policy | Allow, deny, or ask for each action | Execute actions |
| Workspace/git | Isolate tasks, compute diffs, apply approvals | Merge without an approval record |
| Preview manager | Supervise dev servers, proxy traffic | Expose ports beyond loopback |
| Deploy manager | Run provider builds and record results | Store plaintext tokens in artifacts |
| Secret store | Hold credentials, redact output | Log values |

### 10.3 Run lifecycle

```mermaid
sequenceDiagram
  participant U as User
  participant API as Local API
  participant O as Orchestrator
  participant W as Workspace
  participant A as Agent runtime
  participant P as Policy
  participant G as Git
  participant B as Event bus

  U->>API: POST /runs {taskId, agent}
  API->>O: startRun()
  O->>W: prepare worktree + branch
  W->>G: git worktree add
  O->>B: run.started
  loop until done or budget
    O->>A: step(context)
    A-->>O: tool call
    O->>P: evaluate(tool call)
    alt allowed
      P-->>O: allow
      O->>W: execute in worktree
      W-->>O: observation
      O->>B: tool.result
    else denied
      P-->>O: deny + reason
      O->>B: tool.denied
    end
  end
  O->>W: commit changes
  O->>G: diff base..branch
  O->>B: run.finished {diff, usage}
  U->>API: POST /tasks/:id/approve
  API->>G: merge approved hunks
  API->>B: task.approved
```

### 10.4 Concurrency model

- One process per ekatools instance. Bun's event loop handles HTTP and SSE.
- Runs are async tasks with an `AbortController`. Up to `maxConcurrentRuns` (default 2) run at once; the rest queue.
- Each run owns one worktree. Two runs never share a worktree.
- SQLite uses WAL mode. Writes are serialized through a single writer queue to avoid `SQLITE_BUSY`.
- Preview sessions are independent child process groups, keyed by worktree.
- A run registry in memory is authoritative for live state; the database is authoritative after restart. On boot, runs marked `running` are reconciled to `interrupted`.

### 10.5 Trust boundaries

| Boundary | Control |
|---|---|
| Browser → local API | Loopback bind, per-session bearer token, strict CORS, CSRF token for mutations |
| API → agent | Tool policy, path jail, command allow/deny, timeout, output cap |
| Agent → network | Denied by default for shell commands unless the command is allowlisted or the user approves |
| Agent → secrets | Secret store is not mounted into the worktree; env is filtered before spawn |
| Preview → host | Proxied through a tokenized path; dev server binds loopback |
| Deploy → provider | User token, explicit confirmation, redacted logs |
| Artifacts → repo | Export is explicit; no silent commits |

### 10.6 Architecture decision records

**ADR-001 — Local-first, single-user process**
Decision: run everything in one local process with SQLite and the filesystem.
Rationale: the product's differentiator is ownership. A server component would add auth, tenancy, and sync problems before the core loop works.
Consequence: no remote collaboration in v0.1.0; state is per machine.

**ADR-002 — Two execution engines**
Decision: ship a built-in loop and adapters, with the built-in loop as default.
Rationale: adapters alone exclude users without an agent CLI; a built-in loop alone forces us to rebuild capabilities that specialized agents already have.
Consequence: two code paths to test; a shared normalized event schema is mandatory.

**ADR-003 — Git worktree per task**
Decision: isolate every task in `git worktree` under `.ekatools/worktrees/`.
Rationale: worktrees give real isolation with the user's real git, without copying the repo or requiring Docker.
Consequence: worktrees must be cleaned up; submodules and LFS need explicit handling.

**ADR-004 — Diff approval, not auto-merge**
Decision: nothing reaches the working tree without an approval record.
Rationale: trust is the bottleneck for autonomous coding. Reviewability is the feature.
Consequence: an extra step per task; mitigated by bulk approve and an optional auto-approve policy for low-risk paths.

**ADR-005 — SSE for events, WebSocket only for preview**
Decision: run events use Server-Sent Events with `Last-Event-ID` resume; the preview proxy upgrades to WebSocket when the app needs it.
Rationale: events are one-directional and benefit from HTTP semantics; preview traffic needs full duplex.
Consequence: two transport paths; both must be tested behind the proxy.

**ADR-006 — SQLite via `bun:sqlite`**
Decision: one embedded database file per project.
Rationale: zero setup, transactional, inspectable, fast enough for thousands of tasks and events.
Consequence: no concurrent multi-process writes; documented as single-instance.

**ADR-007 — Provider-agnostic LLM layer**
Decision: use the Vercel AI SDK with provider packages, plus an OpenAI-compatible path for everything else.
Rationale: avoids a bespoke client per provider while keeping tool calling and streaming consistent.
Consequence: provider-specific features are normalized away; advanced options need escape hatches.

**ADR-008 — Process isolation now, containers later**
Decision: no Docker requirement in v0.1.0; enforce policy at the tool layer.
Rationale: requiring Docker kills the "one command" install. Policy plus worktrees covers the common case.
Consequence: a determined agent could still run an allowlisted destructive command; the default deny list and confirmations are the mitigation. Docker becomes an opt-in hardening mode in P2.

**ADR-009 — No telemetry**
Decision: no analytics, crash reporting, or usage beacons.
Rationale: the privacy claim must be structural, not a setting.
Consequence: we learn about bugs from issues, not dashboards; the doctor command must be good.

**ADR-010 — Mermaid for visualization**
Decision: generate Mermaid source for graphs and render client-side.
Rationale: text-based, diffable, exportable, no canvas engine to maintain.
Consequence: very large graphs need filtering; interactive layout is limited.

**ADR-011 — Domain extensibility through verification and delivery adapters**
Decision: keep the core domain-agnostic; express the domain-specific last mile as `VerificationAdapter` and `DeliveryAdapter` interfaces. Ship only web implementations in v0.1.0.
Rationale: planning, isolation, approval, and logging are already language- and domain-agnostic. Hardcoding "preview = dev server" and "deploy = hosting provider" would make every future domain a fork. Two interfaces are cheap now and preserve the option.
Consequence: the UI must render observations generically (URL, terminal, screenshot, test report, metric), not assume an iframe. Non-web domains cannot be claimed as supported until a second domain ships and passes its verification path. Domains with binary or subjective output (design, video, spreadsheets) remain out of scope because they conflict with diff-based approval.

---

## 11. Tech Stack Choices

### 11.1 Selection table

| Area | Choice | Version target | Why | Alternatives rejected |
|---|---|---|---|---|
| Runtime | Bun | 1.5+ | Fast install, built-in SQLite, `Bun.spawn`, single binary bundling | Node 22 (slower installs, needs `better-sqlite3`), Deno (weaker ecosystem) |
| Language | TypeScript (strict) | 5.6+ | Shared types across CLI, server, UI, agents | Go (weaker UI reuse), Python (weaker frontend story) |
| Package manager | Bun workspaces | 1.5+ | One tool for install, run, test | pnpm (extra dependency) |
| CLI framework | Commander | 12+ | Mature, predictable help output, low overhead | Clipanion, oclif (heavier) |
| HTTP server | Hono | 4+ | Small, fast, first-class SSE and streaming, runs on Bun | Fastify (heavier), Express (stale types) |
| Validation | Zod | 3.23+ | Shared schemas for API, artifacts, tool calls | Valibot (smaller ecosystem) |
| Database | SQLite via `bun:sqlite` | bundled | Zero-config, transactional, inspectable | Postgres (requires a server), DuckDB (wrong shape) |
| DB access | Kysely | 0.27+ | Typed query builder without an ORM's magic | Drizzle (codegen step), raw SQL (no types) |
| LLM client | Vercel AI SDK (`ai`, `@ai-sdk/*`) | 4+ | Unified streaming, tool calling, provider packages | LangChain (heavy), raw fetch per provider |
| Web UI | React 18 + Vite | 18.3 / 5+ | Ecosystem, fast HMR, simple bundling | Svelte (smaller hiring pool), Next.js (server not needed) |
| Styling | Tailwind CSS + shadcn/ui | 3.4+ | Fast iteration, accessible primitives, no runtime CSS | CSS-in-JS (runtime cost) |
| State | Zustand + TanStack Query | 5 / 5 | Local UI state plus server cache, minimal boilerplate | Redux (ceremony) |
| Diff rendering | `diff` + custom renderer | 5+ | Control over hunk-level approval | Monaco (heavy), diff2html (read-only) |
| Syntax highlighting | Shiki | 1+ | Accurate, themeable, build-time | Prism (less accurate) |
| Diagrams | Mermaid | 11+ | Text source, exportable | D3 (too low-level) |
| Terminal UI | `@clack/prompts` + `picocolors` | latest | Clean prompts, tiny | Inquirer (heavier) |
| Process control | `Bun.spawn` | bundled | Native, supports process groups | `execa` (extra dep), `node-pty` (needed only for interactive mode) |
| File watching | `chokidar` | 4+ | Cross-platform, debounced | `fs.watch` (inconsistent) |
| Tests | Vitest + Playwright | 2 / 1.48+ | Fast unit tests, real browser E2E | Jest (slower, ESM friction) |
| Lint/format | Biome | 1.9+ | One tool, fast, no plugin zoo | ESLint + Prettier (two configs) |
| Build | `tsup` (packages) + Vite (web) | 8 / 5 | Simple, fast, ESM-first | tsc alone (slow output), esbuild scripts (manual) |
| Release | Changesets | 2+ | Standard monorepo versioning | semantic-release (less control) |
| CI | GitHub Actions | — | Free for public repos, familiar | CircleCI (extra account) |
| Logging | `pino` + custom sink | 9+ | Structured logs, low overhead | Winston (heavier) |

### 11.2 Runtime constraints

- **Bun is required.** The CLI checks the runtime version at startup and prints an install hint if missing. A Node fallback is not supported in v0.1.0 because `bun:sqlite` and `Bun.spawn` are load-bearing.
- **Git 2.30+ is required** for worktree behavior used here.
- **No native compilation** in the default install path; dependencies are pure JS or bundled with Bun.
- **Single binary distribution** via `bun build --compile` for macOS (arm64, x64) and Linux (x64, arm64). The web assets are embedded.

### 11.3 Version pinning policy

- Runtime and framework majors are pinned in `package.json` with `~` for minors.
- Provider SDKs are pinned exactly and upgraded deliberately, because provider APIs drift.
- A `bun.lockb` is committed.
- `eka doctor` reports versions and flags unsupported combinations.

### 11.4 Why not a desktop shell (Electron/Tauri)

The product is a local web app plus a CLI. A desktop wrapper adds an installer, an auto-updater, and a second security surface without adding capability. The browser is the UI host; `eka open` starts the server and opens the tab. A Tauri wrapper can be added later as a distribution convenience, not as an architecture change.

---

## 12. Monorepo Structure

```
ekatools/
├── package.json
├── bun.lockb
├── tsconfig.base.json
├── biome.json
├── LICENSE
├── README.md
├── CONTRIBUTING.md
├── CHANGELOG.md
├── .changeset/
├── .github/
│   ├── dependabot.yml
│   ├── ISSUE_TEMPLATE/
│   └── workflows/
│       ├── ci.yml
│       ├── release.yml
│       └── dependabot-auto-merge.yml
├── docs/
│   ├── architecture.md
│   ├── cli.md
│   ├── api.md
│   ├── agents.md
│   ├── deploy.md
│   ├── security.md
│   └── license-faq.md
├── packages/
│   ├── shared/
│   │   ├── src/
│   │   │   ├── schemas/          # Zod: artifacts, tasks, runs, events
│   │   │   ├── types/
│   │   │   ├── events.ts         # normalized run event union
│   │   │   ├── errors.ts
│   │   │   └── constants.ts
│   │   └── package.json
│   ├── core/
│   │   ├── src/
│   │   │   ├── db/
│   │   │   │   ├── client.ts
│   │   │   │   ├── migrations/
│   │   │   │   └── repositories/
│   │   │   ├── projects/
│   │   │   ├── planning/
│   │   │   │   ├── prd.ts
│   │   │   │   ├── stack.ts
│   │   │   │   └── tasks.ts
│   │   │   ├── prompts/
│   │   │   │   ├── engine.ts
│   │   │   │   ├── registry.ts
│   │   │   │   └── templates/
│   │   │   ├── llm/
│   │   │   │   ├── router.ts
│   │   │   │   ├── providers.ts
│   │   │   │   └── usage.ts
│   │   │   ├── runs/
│   │   │   │   ├── orchestrator.ts
│   │   │   │   ├── registry.ts
│   │   │   │   └── budget.ts
│   │   │   ├── workspace/
│   │   │   │   ├── manager.ts
│   │   │   │   ├── git.ts
│   │   │   │   └── diff.ts
│   │   │   ├── policy/
│   │   │   │   ├── engine.ts
│   │   │   │   ├── commands.ts
│   │   │   │   └── paths.ts
│   │   │   ├── secrets/
│   │   │   ├── events/
│   │   │   └── config/
│   │   └── package.json
│   ├── agents/
│   │   ├── src/
│   │   │   ├── builtin/
│   │   │   │   ├── loop.ts
│   │   │   │   ├── tools/
│   │   │   │   │   ├── read-file.ts
│   │   │   │   │   ├── write-file.ts
│   │   │   │   │   ├── edit-file.ts
│   │   │   │   │   ├── list-dir.ts
│   │   │   │   │   ├── search.ts
│   │   │   │   │   ├── run-command.ts
│   │   │   │   │   └── finish.ts
│   │   │   │   └── context.ts
│   │   │   ├── adapters/
│   │   │   │   ├── adapter.ts     # interface
│   │   │   │   ├── opencode.ts
│   │   │   │   ├── claude-code.ts
│   │   │   │   ├── cursor.ts
│   │   │   │   └── aider.ts
│   │   │   ├── normalize.ts       # adapter output → events
│   │   │   └── detect.ts
│   │   └── package.json
│   ├── preview/
│   │   ├── src/
│   │   │   ├── manager.ts
│   │   │   ├── detect.ts
│   │   │   ├── proxy.ts
│   │   │   ├── ports.ts
│   │   │   └── logs.ts
│   │   └── package.json
│   ├── deploy/
│   │   ├── src/
│   │   │   ├── manager.ts
│   │   │   ├── providers/
│   │   │   │   ├── vercel.ts
│   │   │   │   ├── netlify.ts
│   │   │   │   └── cloudflare.ts
│   │   │   ├── env.ts
│   │   │   └── redact.ts
│   │   └── package.json
│   ├── server/
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── app.ts
│   │   │   ├── routes/
│   │   │   │   ├── projects.ts
│   │   │   │   ├── plan.ts
│   │   │   │   ├── tasks.ts
│   │   │   │   ├── runs.ts
│   │   │   │   ├── events.ts
│   │   │   │   ├── preview.ts
│   │   │   │   ├── deploy.ts
│   │   │   │   ├── config.ts
│   │   │   │   └── health.ts
│   │   │   ├── middleware/
│   │   │   │   ├── auth.ts
│   │   │   │   ├── csrf.ts
│   │   │   │   └── errors.ts
│   │   │   └── static.ts
│   │   └── package.json
│   ├── cli/
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── commands/
│   │   │   │   ├── init.ts
│   │   │   │   ├── plan.ts
│   │   │   │   ├── build.ts
│   │   │   │   ├── review.ts
│   │   │   │   ├── preview.ts
│   │   │   │   ├── deploy.ts
│   │   │   │   ├── task.ts
│   │   │   │   ├── logs.ts
│   │   │   │   ├── config.ts
│   │   │   │   ├── doctor.ts
│   │   │   │   └── export.ts
│   │   │   ├── render/
│   │   │   └── daemon.ts
│   │   └── package.json
│   └── web/
│       ├── index.html
│       ├── vite.config.ts
│       ├── src/
│       │   ├── main.tsx
│       │   ├── app.tsx
│       │   ├── routes/
│       │   ├── components/
│       │   │   ├── board/
│       │   │   ├── diff/
│       │   │   ├── preview/
│       │   │   ├── logs/
│       │   │   └── plan/
│       │   ├── hooks/
│       │   ├── lib/
│       │   └── styles/
│       └── package.json
├── e2e/
│   ├── fixtures/
│   │   ├── vite-app/
│   │   └── hono-api/
│   └── specs/
│       ├── plan.spec.ts
│       ├── build.spec.ts
│       ├── review.spec.ts
│       ├── preview.spec.ts
│       └── deploy.spec.ts
└── scripts/
    ├── build-binary.ts
    └── verify-install.sh
```

### 12.1 Package boundaries

| Package | May import | Must not import |
|---|---|---|
| `shared` | nothing internal | anything |
| `core` | `shared` | `server`, `cli`, `web` |
| `agents` | `shared`, `core` (policy, workspace) | `server`, `web` |
| `preview` | `shared`, `core` | `web` |
| `deploy` | `shared`, `core` | `web` |
| `server` | `core`, `agents`, `preview`, `deploy`, `shared` | `web` |
| `cli` | `core`, `server`, `shared` | `web` |
| `web` | `shared` (types only) | `core`, `server` internals |

Boundaries are enforced by Biome's import rules plus a dependency-cruiser check in CI.

---

## 13. Data Schema

### 13.1 Storage locations

```
<project>/
├── .ekatools/
│   ├── project.json          # identity, settings snapshot (committable)
│   ├── state.db              # SQLite (gitignored)
│   ├── .env.local            # secrets (gitignored)
│   ├── artifacts/            # rendered Markdown/JSON (gitignored by default)
│   ├── runs/<runId>/         # event log, stdout, diff, usage (gitignored)
│   ├── worktrees/<taskId>/   # git worktrees (gitignored)
│   ├── previews/<taskId>/    # preview logs (gitignored)
│   └── deployments/          # deploy logs (gitignored)
└── .gitignore                # ekatools adds a managed block
```

`project.json` is the only file intended to be committed. It holds the project ID, name, output language, base branch, and artifact version pointers, so a team can share the plan through git.

### 13.2 SQLite schema

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE projects (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  root_path     TEXT NOT NULL UNIQUE,
  base_branch   TEXT NOT NULL DEFAULT 'main',
  output_language TEXT NOT NULL DEFAULT 'en',
  agent_default TEXT NOT NULL DEFAULT 'builtin',
  model_default TEXT,
  budget_tokens INTEGER NOT NULL DEFAULT 200000,
  auto_approve  INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE artifacts (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('prd','stack','tasks','notes')),
  current_version INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (project_id, kind)
);

CREATE TABLE artifact_versions (
  id          TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  content     TEXT NOT NULL,          -- JSON matching the artifact schema
  source      TEXT NOT NULL CHECK (source IN ('model','user','import')),
  model       TEXT,
  prompt_hash TEXT,
  created_at  TEXT NOT NULL,
  UNIQUE (artifact_id, version)
);

CREATE TABLE tasks (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  description    TEXT NOT NULL,
  acceptance     TEXT NOT NULL,       -- JSON array of criteria
  status         TEXT NOT NULL DEFAULT 'backlog'
                 CHECK (status IN ('backlog','ready','running','review','changes','done','blocked','failed','cancelled')),
  priority       INTEGER NOT NULL DEFAULT 2,
  estimate_runs  INTEGER NOT NULL DEFAULT 1,
  requirement_ids TEXT NOT NULL DEFAULT '[]',
  files_hint     TEXT NOT NULL DEFAULT '[]',
  branch         TEXT,
  worktree_path  TEXT,
  base_sha       TEXT,
  stale          INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE task_dependencies (
  task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_id)
);

CREATE TABLE runs (
  id            TEXT PRIMARY KEY,
  task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent         TEXT NOT NULL,        -- builtin | opencode | claude-code | cursor | aider
  model         TEXT,
  status        TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled','interrupted')),
  attempt       INTEGER NOT NULL DEFAULT 1,
  parent_run_id TEXT REFERENCES runs(id),
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd      REAL NOT NULL DEFAULT 0,
  steps         INTEGER NOT NULL DEFAULT 0,
  exit_code     INTEGER,
  error         TEXT,
  started_at    TEXT,
  finished_at   TEXT,
  created_at    TEXT NOT NULL
);

CREATE TABLE run_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  type       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, seq)
);
CREATE INDEX idx_run_events_run ON run_events(run_id, seq);

CREATE TABLE tool_calls (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  tool       TEXT NOT NULL,
  input      TEXT NOT NULL,
  decision   TEXT NOT NULL CHECK (decision IN ('allow','deny','ask','auto')),
  reason     TEXT,
  output     TEXT,
  exit_code  INTEGER,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE file_changes (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  path       TEXT NOT NULL,
  change     TEXT NOT NULL CHECK (change IN ('added','modified','deleted','renamed')),
  additions  INTEGER NOT NULL DEFAULT 0,
  deletions  INTEGER NOT NULL DEFAULT 0,
  approved   INTEGER,                 -- NULL pending, 1 approved, 0 rejected
  created_at TEXT NOT NULL
);

CREATE TABLE approvals (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id      TEXT NOT NULL REFERENCES runs(id),
  scope       TEXT NOT NULL,          -- JSON: files, hunks
  decision    TEXT NOT NULL CHECK (decision IN ('approved','rejected','partial')),
  notes       TEXT,
  merge_sha   TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE previews (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id     TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  root_path   TEXT NOT NULL,
  command     TEXT NOT NULL,
  port        INTEGER NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('starting','ready','crashed','stopped')),
  pid         INTEGER,
  started_at  TEXT NOT NULL,
  stopped_at  TEXT
);

CREATE TABLE deployments (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider     TEXT NOT NULL CHECK (provider IN ('vercel','netlify','cloudflare')),
  environment  TEXT NOT NULL DEFAULT 'production',
  branch       TEXT NOT NULL,
  commit_sha   TEXT NOT NULL,
  url          TEXT,
  provider_id  TEXT,
  status       TEXT NOT NULL CHECK (status IN ('queued','building','ready','failed','cancelled')),
  log_path     TEXT,
  created_at   TEXT NOT NULL,
  finished_at  TEXT
);

CREATE TABLE env_vars (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  value_enc   TEXT NOT NULL,
  scope       TEXT NOT NULL DEFAULT 'deploy',
  provider    TEXT,
  environment TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (project_id, key, scope, provider, environment)
);

CREATE TABLE agent_profiles (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  kind        TEXT NOT NULL CHECK (kind IN ('builtin','external')),
  adapter     TEXT,
  command     TEXT,
  args        TEXT,
  available   INTEGER NOT NULL DEFAULT 0,
  version     TEXT,
  checked_at  TEXT
);

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE usage_daily (
  day           TEXT PRIMARY KEY,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd      REAL NOT NULL DEFAULT 0,
  runs          INTEGER NOT NULL DEFAULT 0
);
```

### 13.3 Artifact JSON shapes

**PRD**

```json
{
  "version": 1,
  "problem": "Freelancers lose time rebuilding invoices in spreadsheets.",
  "users": [{ "persona": "Solo freelancer", "needs": ["fast invoicing", "tax handling"] }],
  "jobs": [{ "id": "J-01", "statement": "Create an invoice in under two minutes." }],
  "requirements": [
    {
      "id": "R-01",
      "statement": "Create an invoice with client, line items, and tax.",
      "acceptance": ["Line items can be added, edited, deleted", "Totals update immediately"],
      "priority": "P0"
    }
  ],
  "non_goals": ["Multi-currency in v1", "Team permissions"],
  "open_questions": ["Which tax jurisdictions are required first?"]
}
```

**Stack**

```json
{
  "version": 1,
  "primary": {
    "runtime": "bun@1.5",
    "framework": "hono@4",
    "ui": "react@18 + vite@5",
    "db": "sqlite (bun:sqlite)",
    "deploy": "vercel"
  },
  "rationale": [{ "choice": "bun", "why": "single runtime for CLI, server, and tests" }],
  "alternatives": [{ "choice": "node@22", "why_not": "extra native dependency for sqlite" }],
  "risks": ["Bun support on some CI images"],
  "install": ["bun add hono react react-dom"]
}
```

**Task**

```json
{
  "id": "T-04",
  "title": "Add invoice line item editor",
  "description": "Implement add/edit/delete for line items with live totals.",
  "dependsOn": ["T-02", "T-03"],
  "requirementIds": ["R-01"],
  "acceptance": [
    "Add a line item with description, quantity, unit price",
    "Edit and delete an existing line item",
    "Subtotal and tax recalculate on change"
  ],
  "filesHint": ["src/components/LineItems.tsx", "src/routes/invoices.tsx"],
  "priority": 0,
  "estimateRuns": 1
}
```

### 13.4 Migrations and retention

- Migrations are numbered SQL files applied in a transaction; the schema version is stored in `settings`.
- Backward compatibility: migrations must be forward-only and idempotent on retry.
- Event retention: `run_events` older than 30 days are compacted into `runs.summary` unless pinned. Logs on disk are pruned to 200 MB per project by default.
- `eka db vacuum` and `eka db export` are provided for maintenance and inspection.

---

## 14. API Contract

### 14.1 Conventions

- Base URL: `http://127.0.0.1:<port>/api`
- Auth: `Authorization: Bearer <session-token>`; the token is written to `.ekatools/.env.local` at startup and printed by `eka open`.
- Content type: `application/json; charset=utf-8`.
- IDs are prefixed (`prj_`, `tsk_`, `run_`, `dpl_`) and opaque.
- Mutations require `X-EKA-CSRF` matching a cookie set by the UI.
- Timestamps are ISO 8601 UTC.
- Unknown fields are rejected (strict Zod schemas).

### 14.2 Error shape

```json
{
  "error": {
    "code": "AGENT_NOT_AVAILABLE",
    "message": "The 'opencode' adapter is not installed.",
    "details": { "binary": "opencode", "hint": "npm i -g opencode-ai" },
    "requestId": "req_01J..."
  }
}
```

| HTTP | Code family | Meaning |
|---|---|---|
| 400 | `VALIDATION_*` | Invalid input |
| 401 | `AUTH_*` | Missing or bad token |
| 404 | `NOT_FOUND` | Unknown resource |
| 409 | `CONFLICT_*` | State conflict (e.g., task already running) |
| 422 | `POLICY_*`, `AGENT_*` | Semantically valid but not executable |
| 429 | `BUDGET_EXCEEDED`, `RATE_LIMITED` | Limit hit |
| 500 | `INTERNAL` | Bug; includes request ID |

### 14.3 Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness, version, runtime |
| GET | `/projects` | List projects |
| POST | `/projects` | Create project |
| GET | `/projects/:id` | Project detail |
| PATCH | `/projects/:id` | Update settings |
| DELETE | `/projects/:id` | Remove from registry (not files) |
| POST | `/projects/:id/plan` | Generate PRD, stack, tasks |
| GET | `/projects/:id/artifacts` | List artifacts and versions |
| GET | `/artifacts/:id` | Artifact with current content |
| PUT | `/artifacts/:id` | Save a user edit as a new version |
| POST | `/artifacts/:id/regenerate` | Regenerate with options |
| GET | `/projects/:id/tasks` | List tasks with deps |
| POST | `/projects/:id/tasks` | Create task manually |
| PATCH | `/tasks/:id` | Edit task fields |
| POST | `/tasks/:id/start` | Create worktree and start a run |
| POST | `/tasks/:id/approve` | Approve diff (full or partial) |
| POST | `/tasks/:id/reject` | Reject and clean worktree |
| POST | `/tasks/:id/request-changes` | Iterate with notes |
| GET | `/tasks/:id/diff` | Unified diff plus file metadata |
| GET | `/tasks/:id/preview` | Start or get preview session |
| GET | `/runs` | List runs (filter by task/project) |
| GET | `/runs/:id` | Run detail |
| POST | `/runs/:id/cancel` | Cancel a running run |
| GET | `/runs/:id/events` | SSE stream with replay |
| GET | `/runs/:id/log` | Download raw log |
| POST | `/previews` | Start preview |
| DELETE | `/previews/:id` | Stop preview |
| GET | `/previews/:id/status` | Health and port |
| POST | `/deployments` | Start deploy |
| GET | `/deployments` | List deployments |
| GET | `/deployments/:id` | Detail with logs |
| POST | `/deployments/:id/rollback` | Roll back (P1) |
| GET | `/env` | List env vars (masked) |
| PUT | `/env/:key` | Set env var |
| DELETE | `/env/:key` | Delete env var |
| GET | `/agents` | Detected agents and versions |
| POST | `/agents/:id/check` | Re-probe an adapter |
| GET | `/config` | Effective config (secrets masked) |
| PUT | `/config` | Update config |
| GET | `/providers` | Provider list and health |
| POST | `/providers/:id/test` | Validate credentials |
| POST | `/export` | Export artifacts |
| GET | `/events` | Global project event stream |

### 14.4 SSE format

```
event: run.step
id: 42
data: {"runId":"run_abc","seq":42,"type":"tool.call","tool":"write_file","path":"src/components/LineItems.tsx","at":"2026-12-18T10:12:03Z"}

event: run.finished
id: 57
data: {"runId":"run_abc","status":"succeeded","usage":{"prompt":31000,"output":10000,"costUsd":0.62},"diff":{"files":3,"additions":214,"deletions":12}}
```

Event types: `run.started`, `run.step`, `tool.call`, `tool.result`, `tool.denied`, `command.output`, `agent.message`, `usage.updated`, `budget.warning`, `run.finished`, `run.failed`, `run.cancelled`, `task.status`, `preview.status`, `deploy.status`.

Resume: clients send `Last-Event-ID`; the server replays from `seq + 1`. A `heartbeat` comment is sent every 15 seconds.

### 14.5 Example: start a run

```http
POST /api/tasks/tsk_04/start
Authorization: Bearer eka_...
Content-Type: application/json

{ "agent": "builtin", "model": "openai/gpt-4.1", "budgetTokens": 200000 }
```

```json
201 Created
{
  "runId": "run_01JABC",
  "taskId": "tsk_04",
  "branch": "eka/T-04-invoice-line-items",
  "worktree": "/repo/.ekatools/worktrees/T-04",
  "status": "queued",
  "eventsUrl": "/api/runs/run_01JABC/events"
}
```

### 14.6 Example: partial approval

```http
POST /api/tasks/tsk_04/approve
Content-Type: application/json

{
  "decisions": [
    { "path": "src/components/LineItems.tsx", "hunks": "all" },
    { "path": "package.json", "hunks": [] }
  ],
  "mergeStrategy": "squash",
  "deleteWorktree": true
}
```

```json
200 OK
{
  "taskId": "tsk_04",
  "status": "done",
  "mergeSha": "9f1c2ab",
  "rejected": ["package.json"]
}
```

### 14.7 Idempotency and concurrency

- `POST` endpoints that start work accept `Idempotency-Key`; repeats within 10 minutes return the original result.
- Starting a task that is already running returns `409 CONFLICT_TASK_RUNNING` with the active run ID.
- Approval is idempotent per `(taskId, runId)`; a second approval returns the recorded result.
- Long operations return `202 Accepted` with a resource URL.

---

## 15. API Key Management

### 15.1 Principles

1. Keys are supplied by the user and stored locally.
2. Keys are never written to artifacts, logs, database rows in plaintext, or exported bundles.
3. Keys are validated with the cheapest possible call.
4. Removing a key is a single action with immediate effect.

### 15.2 Resolution order

For each provider, the first match wins:

1. Process environment variable (e.g., `OPENAI_API_KEY`) — for CI and power users.
2. `.ekatools/.env.local` in the project — project-scoped override.
3. `~/.config/ekatools/.env` — user-scoped default.
4. OS keychain entry (macOS Keychain, libsecret on Linux) when available.

The UI shows which source is active. `eka config list` shows sources, never values.

### 15.3 Provider variables

| Provider | Variable | Notes |
|---|---|---|
| OpenAI | `OPENAI_API_KEY` | Optional `OPENAI_BASE_URL` for compatible gateways |
| Anthropic | `ANTHROPIC_API_KEY` | — |
| Google Gemini | `GOOGLE_GENERATIVE_AI_API_KEY` | — |
| OpenRouter | `OPENROUTER_API_KEY` | Aggregator; per-model pricing |
| Groq | `GROQ_API_KEY` | Fast inference |
| Mistral | `MISTRAL_API_KEY` | — |
| Ollama | none | Local at `http://127.0.0.1:11434` |
| Custom OpenAI-compatible | `<NAME>_API_KEY` + `<NAME>_BASE_URL` | For self-hosted gateways |

Deploy tokens use separate variables: `VERCEL_TOKEN`, `NETLIFY_AUTH_TOKEN`, `CLOUDFLARE_API_TOKEN`, plus `CLOUDFLARE_ACCOUNT_ID`.

### 15.4 Storage format

`.ekatools/.env.local` is a standard dotenv file, mode `0600`, added to `.gitignore` by the managed block. When an OS keychain is available, the file stores a reference (`EKA_KEYCHAIN:openai`) instead of the secret.

```
# .ekatools/.env.local (mode 0600, gitignored)
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=EKA_KEYCHAIN:anthropic
VERCEL_TOKEN=...
```

### 15.5 Masking rules

- Display: first 4 and last 4 characters, with length (`sk-1…9f2a, 51 chars`).
- Logs: any value matching a known secret is replaced with `[REDACTED:OPENAI_API_KEY]`.
- Errors: provider error bodies are scrubbed for `Bearer` tokens and `sk-` patterns before storage.
- Diffs and exports: a pre-write scan rejects files containing known secret values.
- Screenshots in docs use synthetic keys only.

### 15.6 Validation

`POST /api/providers/:id/test` performs:

| Provider | Test call | Cost |
|---|---|---|
| OpenAI | `GET /v1/models` | free |
| Anthropic | 1-token message | negligible |
| Gemini | `GET /v1beta/models` | free |
| OpenRouter | `GET /api/v1/models` | free |
| Ollama | `GET /api/tags` | free |
| Vercel | `GET /v2/user` | free |
| Netlify | `GET /api/v1/user` | free |
| Cloudflare | `GET /client/v4/user/tokens/verify` | free |

Failures surface the provider's message verbatim, with the key masked.

### 15.7 Rotation and revocation

- `eka config set-key <provider>` overwrites and re-tests.
- `eka config remove-key <provider>` deletes the entry and any keychain item.
- A project can pin a key source; switching projects never silently reuses a different key.
- Deploy logs record which token *source* was used, never the token.

### 15.8 Threat notes

- A local process running as the same user can read the file. This is accepted; the alternative (a system daemon) adds more attack surface than it removes.
- Keys are not passed to agent child processes by default. Only allowlisted commands that need a key receive it, and only via env injection at spawn time.
- Preview servers do not receive model keys.
- `.ekatools/` is gitignored; `eka doctor` warns if a secret file is tracked by git.

---

## 16. Prompt Engine & Templates

### 16.1 Design

Prompts are versioned files with typed inputs and schema-validated outputs. There is no prompt string concatenation scattered across the codebase.

```
packages/core/src/prompts/
├── engine.ts            # render, call, validate, repair, retry
├── registry.ts          # prompt id → template + schema
└── templates/
    ├── prd/
    │   ├── system.md
    │   ├── user.md
    │   └── schema.ts
    ├── stack/
    ├── tasks/
    ├── task-execution/
    ├── review-fix/
    └── repo-analysis/
```

### 16.2 Template contract

Each template declares:

```ts
export const prdPrompt = definePrompt({
  id: 'prd',
  version: 3,
  system: readFile('./system.md'),
  user: readFile('./user.md'),
  schema: PrdSchema,
  maxOutputTokens: 4000,
  temperature: 0.3,
  retries: 1,
})
```

Variables are explicit and typed:

| Variable | Type | Source |
|---|---|---|
| `idea` | string | User input |
| `constraints` | object | Project settings |
| `repoSummary` | string | Scanner, truncated |
| `detectedStack` | object | Detector |
| `outputLanguage` | `en` \| `id` | Project setting |
| `previousVersion` | object? | Artifact history |

Rendering uses a strict template function: unknown variables throw at build time, not at runtime.

### 16.3 Output validation and repair

1. Request JSON matching the schema, with the schema embedded in the system prompt.
2. Parse; if invalid, run a repair pass: send the raw output plus validation errors, ask for corrected JSON only.
3. If repair fails, retry the original prompt once with `temperature: 0`.
4. If still invalid, persist the raw output and surface a manual-fix UI. Never silently discard.

Metrics per prompt: first-pass validity, repair rate, retry rate, median latency, token cost. These are local counters, not telemetry.

### 16.4 Context assembly for execution

The built-in loop builds context in a fixed order, trimmed to a token budget:

1. Task statement and acceptance criteria (never trimmed).
2. Project conventions from `AGENTS.md` or `EKATOOLS.md` if present.
3. Stack summary and relevant requirement excerpts.
4. Repository map (top-level tree, key files).
5. File contents selected by relevance (task `filesHint`, imports, recent diffs).
6. Tool results from the current run, summarized after N steps.
7. Review notes from the previous iteration.

Trimming strategy: drop tool output bodies first (keep summaries), then low-relevance files, then the repo map. Never drop acceptance criteria or review notes.

### 16.5 Execution system prompt (excerpt)

```
You are implementing one task in an isolated git worktree.

Rules:
- Only modify files inside the worktree.
- Read before you write. Match existing patterns and style.
- Prefer the smallest change that satisfies the acceptance criteria.
- Run the project's tests or type check after changes when available.
- Do not add dependencies without stating why in your final summary.
- Do not modify lockfiles unless a dependency changed.
- Do not commit secrets, credentials, or environment values.
- If a requirement is ambiguous, state the assumption you chose.
- Finish with a summary: files changed, tests run, remaining risks.
```

### 16.6 Review-fix prompt

Input: original task, current diff, user notes, optional file/hunk anchors.
Output: tool calls that modify only the referenced areas, plus a short explanation of each change. The prompt explicitly forbids unrelated refactors.

### 16.7 Prompt versioning and evaluation

- Prompt files are versioned in git; the version is stored with each artifact and run.
- A local eval suite (`eka eval`) runs a set of fixture ideas through planning prompts and checks schema validity plus heuristic quality (requirement count, task granularity, dependency acyclicity).
- Prompt changes require an eval run in CI; regressions block merge.
- Model-specific overrides live beside the base template (`system.openai.md`), never as inline conditionals.

---

## 17. Multi-Provider LLM Strategy

### 17.1 Goals

- Any supported provider works for planning.
- Tool calling works for execution, with a documented fallback for models without native tool support.
- Switching providers never changes stored artifacts.
- Cost and latency are visible before a run starts.

### 17.2 Provider matrix

| Provider | Streaming | Tool calling | JSON mode | Context (typical) | Role |
|---|---|---|---|---|---|
| OpenAI | Yes | Yes | Yes | 128k–1M | Default |
| Anthropic | Yes | Yes | Via tools | 200k | Strong coding |
| Google Gemini | Yes | Yes | Yes | 1M+ | Long context |
| OpenRouter | Yes | Model-dependent | Model-dependent | Model-dependent | Aggregation |
| Groq | Yes | Yes | Yes | 128k | Speed |
| Mistral | Yes | Yes | Yes | 128k | EU hosting |
| Ollama | Yes | Model-dependent | Model-dependent | Model-dependent | Fully local |

### 17.3 Capability negotiation

At startup and on model change, ekatools probes capabilities:

- Does the model accept `tools`? If not, use the **text-protocol fallback**: the model emits a strict JSON tool call block, which is parsed and executed. This is slower and less reliable; the UI warns.
- Does it support JSON schema response format? If not, use JSON-in-text with repair.
- What is the context window? Used to size the context budget; unknown values default to 32k with a warning.

Capabilities are cached per `(provider, model)` in `settings` with a timestamp.

### 17.4 Model roles

| Role | Used for | Default preference |
|---|---|---|
| `planner` | PRD, stack, tasks | Highest quality reasoning |
| `executor` | Task implementation | Best tool-calling reliability |
| `reviewer` | Diff summarization, risk flags | Cheap and fast |
| `summarizer` | Context compaction | Cheapest capable |

A project can use one model for everything, or assign roles. Defaults are conservative: one model, one key.

### 17.5 Routing and fallback

```
resolve(role) →
  1. project override
  2. user default for role
  3. global default
  4. error with setup hint
```

Fallback is **opt-in** and explicit. If enabled, the order is a user-defined list; a provider failure (5xx, timeout, rate limit) triggers the next entry with a visible event. Fallback never silently changes the model mid-run without logging it.

### 17.6 Cost tracking

- A local pricing table maps `(provider, model)` to input/output USD per million tokens.
- Unknown models are recorded as `cost: unknown` rather than guessed.
- `usage_daily` aggregates tokens and cost; the UI shows per-task, per-run, and per-day views.
- A run halts at `budgetTokens` (default 200k) or `budgetUsd` (optional). The halt is a normal terminal state, not an error.

### 17.7 Rate limits and retries

- Exponential backoff with jitter on 429 and 5xx: 3 attempts, base 1s, cap 20s.
- `Retry-After` is honored.
- Streaming interruptions are retried once from the last complete message when the provider supports it; otherwise the run fails with a resumable checkpoint.
- Concurrency per provider is capped (default 2) to avoid self-inflicted rate limits.

### 17.8 Local models

- Ollama is auto-detected at `127.0.0.1:11434`.
- Recommended models are listed with a size warning; ekatools does not download models automatically.
- Tool calling quality varies; the UI marks models known to be weak at tool use and suggests the text-protocol fallback.
- No network egress is required beyond localhost, which makes this the recommended path for air-gapped use.

### 17.9 Privacy

- Prompts include only the context needed for the task, as described in Section 16.4.
- A per-project setting `contextPolicy` controls whether full file contents may be sent (`minimal`, `standard`, `full`). Default: `standard`.
- `.ekatoolsignore` excludes paths from all prompts (secrets, large assets, vendored code).
- The UI shows an estimate of bytes sent per run, so the user can see the data flow.

---

## 18. Agent Runtime & Execution Engine

### 18.1 One interface, two engines

Both engines implement the same contract, so the orchestrator, event stream, UI, and CLI do not care which one ran.

```ts
export interface AgentRuntime {
  readonly id: string
  readonly kind: 'builtin' | 'external'

  detect(): Promise<AgentAvailability>

  start(input: AgentStartInput): Promise<AgentSession>
}

export interface AgentStartInput {
  runId: string
  task: TaskContext          // title, description, acceptance, filesHint
  worktree: string           // absolute path, already created
  model?: string
  budget: { tokens: number; usd?: number; steps: number }
  policy: ToolPolicy
  reviewNotes?: string[]
  signal: AbortSignal
}

export interface AgentSession {
  events: AsyncIterable<RunEvent>
  result: Promise<AgentResult>   // exit status, summary, usage
  cancel(): Promise<void>
}
```

`RunEvent` is the normalized union defined in `packages/shared/src/events.ts`. Adapters translate their native output into it; the built-in loop emits it directly.

### 18.2 Built-in agent loop

**Loop shape**

```
context = assemble(task, repo, history)
for step in 1..maxSteps:
  response = model(context, tools)
  if response is final text and no tool calls:
    if task.verified: break
    else: ask model to continue with a verification step
  for call in response.toolCalls:
    decision = policy.evaluate(call)
    if deny: context += denial observation; continue
    if ask: wait for user; timeout → deny
    result = execute(call, worktree)
    context += observation
    emit event
  if budget exceeded: halt('budget')
  if context too large: compact(context)
commit worktree changes
run verification command if configured
return summary
```

**Tool set (v0.1.0)**

| Tool | Input | Behavior | Limits |
|---|---|---|---|
| `read_file` | path, optional line range | Returns numbered content | 200 KB per call, 20 files per step |
| `list_dir` | path, depth | Tree listing, respects ignore rules | depth ≤ 4, 500 entries |
| `search` | pattern, glob, max results | Ripgrep-style search | 100 matches |
| `write_file` | path, content | Create or overwrite | 1 MB per file |
| `edit_file` | path, old, new | Exact-string replacement, fails loudly | 200 KB diff |
| `run_command` | command, cwd, timeout | Spawn in worktree, capture output | timeout ≤ 300s, output ≤ 1 MB |
| `run_tests` | optional filter | Detected test command | timeout ≤ 600s |
| `git_status` | — | Status and diff stat | read-only |
| `finish` | summary, testsRun, risks | Ends the run | — |

There is no generic `http_request` tool in v0.1.0. Network access happens only through allowlisted commands (for example `bun install`), and the policy records it.

**Completion detection**

A run is `succeeded` only when all three hold:

1. The agent called `finish` with a summary.
2. The worktree has at least one change, or the task is explicitly a no-op verification task.
3. The verification command (if configured) exited 0.

If the agent stops without `finish`, the orchestrator asks once for a final summary; if that fails, the run is marked `failed` with the reason `no_completion_signal`. This prevents the classic "agent says done, nothing happened" failure.

**Step and budget guards**

- `maxSteps` default 40; hard cap 100.
- `budgetTokens` default 200k per run.
- Per-command timeout 300s; per-run wall clock 30 minutes.
- Repeated identical tool call detection: three identical calls with identical results abort the loop with `stuck_loop`.

**Context compaction**

After 60% of the context window, tool results older than the last 5 steps are replaced with one-line summaries. The task statement, acceptance criteria, review notes, and the last 5 observations are never compacted.

**Error recovery**

| Error | Response |
|---|---|
| Malformed tool call | Return a schema error to the model, allow one repair |
| Unknown tool | Return the tool list, count as a step |
| Path outside worktree | Deny with reason, log event |
| Command non-zero | Return stdout/stderr and exit code; the model decides |
| Provider 429/5xx | Backoff and retry per Section 17.7 |
| Provider context overflow | Compact, then retry once; fail with a clear message |

### 18.3 External agent adapters

Adapters run an installed CLI inside the worktree with a non-interactive prompt. They are the fastest path for users who already trust a specific agent.

| Adapter | Binary | Non-interactive invocation | Output parsing |
|---|---|---|---|
| `opencode` | `opencode` | `opencode run "<prompt>"` in the worktree | Plain text stream; structured events when available |
| `claude-code` | `claude` | `claude -p "<prompt>" --output-format stream-json --verbose` | JSON lines |
| `cursor` | `cursor-agent` | `cursor-agent -p "<prompt>" --output-format stream-json` | JSON lines |
| `aider` | `aider` | `aider --message "<prompt>" --yes --no-auto-commits` | Text stream |

Exact flags are verified by `detect()` and by `eka doctor`, and are versioned per adapter because agent CLIs change. If a flag is unsupported, the adapter reports `unsupported_version` with the detected version rather than failing at run time.

**Adapter contract details**

- Working directory is the task worktree; `cwd` is never the main checkout.
- Environment is filtered: model keys are removed unless the adapter needs them; `EKA_*` variables are injected for tracing.
- stdin is closed; the process must not wait for input.
- stdout and stderr are read concurrently to avoid pipe deadlocks.
- Cancellation sends `SIGTERM` to the process group, then `SIGKILL` after 5 seconds.
- Exit code 0 plus a non-empty diff is the success signal; exit code 0 with no diff is `no_changes`.
- The adapter does not commit by default; the orchestrator commits after the process exits, so commit messages stay consistent.
- Native output is preserved in `runs/<id>/agent.log` for debugging, alongside the normalized events.

**Why adapters still go through policy**

An external agent can run any command it wants. ekatools cannot intercept its internal tool calls, so the guardrail is environmental:

- The worktree is disposable.
- The process runs as the user, so the policy cannot stop `rm -rf` outside the worktree. The UI states this explicitly before the first adapter run and requires an acknowledgment.
- A `--sandbox` flag (P2) runs the adapter in a container for users who need hard isolation.

This limitation is documented rather than hidden. Users who need strict enforcement should use the built-in loop.

### 18.4 Agent selection UX

```
? Execution engine
  ▸ built-in (policy enforced, any provider)
    opencode (detected, v1.x)
    claude-code (detected, v2.x)
    cursor (not installed)
    aider (not installed)
```

Per-task override is allowed. A project can set a default and a fallback. The run record always stores the engine and version.

### 18.5 Normalized event schema

```ts
type RunEvent =
  | { type: 'run.started'; runId: string; agent: string; model?: string }
  | { type: 'agent.message'; text: string }
  | { type: 'tool.call'; tool: string; input: unknown }
  | { type: 'tool.result'; tool: string; ok: boolean; summary: string; output?: string }
  | { type: 'tool.denied'; tool: string; reason: string }
  | { type: 'command.output'; stream: 'stdout' | 'stderr'; chunk: string }
  | { type: 'usage.updated'; prompt: number; output: number; costUsd?: number }
  | { type: 'budget.warning'; used: number; limit: number }
  | { type: 'run.finished'; status: RunStatus; summary: string; diffStat: DiffStat }
  | { type: 'run.failed'; status: RunStatus; error: string }
```

Every event carries `runId`, `seq`, and `at`. The schema is versioned; additive changes are allowed, breaking changes require a migration.

---

## 19. Workspace, Git & Approval Model

### 19.1 Layout

```
<repo>/.ekatools/
├── worktrees/
│   ├── T-04/          # branch eka/T-04-invoice-line-items
│   └── T-05/          # branch eka/T-05-tax-rules
├── runs/<runId>/
└── state.db
```

Worktrees live inside the ignored `.ekatools/` directory so the user's editor does not index them and `git status` stays clean.

### 19.2 Preparation rules

1. Verify the path is a git repository. If not, offer `git init` (explicit consent) or run in "no-git mode" with reduced safety and a warning.
2. Resolve the base ref (default `main`, fallback `master`, then the current branch).
3. Refuse to start if the base ref does not exist.
4. If the working tree is dirty, warn and offer: continue (worktree from `HEAD`), stash, or cancel.
5. Ensure `.gitignore` contains a managed block:

```
# >>> ekatools >>>
.ekatools/
# <<< ekatools <<<
```

6. Detect submodules and LFS; if present, run `git submodule update --init` in the worktree and warn about LFS cost.

### 19.3 Branch naming

Pattern: `eka/<taskId>-<slug>`, slug from the title, max 40 chars, ASCII, kebab-case. Collisions append `-2`. Branches are local only; nothing is pushed automatically.

### 19.4 Diff computation

- Base: the recorded `base_sha`, not the moving branch tip. This makes the diff stable even if the user commits elsewhere.
- Command: `git diff --no-color --find-renames <base_sha>..<branch>` plus `git status --porcelain` for untracked files.
- Untracked files are included by staging them in the worktree index (`git add -N`) before diffing.
- Binary files are listed with size, not content.
- Each file gets a stable `path`; each hunk gets an ID derived from `(path, oldStart, oldLines, newStart, newLines)` so decisions survive re-renders.

### 19.5 Approval algorithm

```
1. Load approval decisions (all | hunks[] | none per file).
2. Build a patch containing only approved hunks, in file order.
3. Verify the patch applies to the current target branch:
     git apply --check --3way patch
4. If check fails: pause approval, report conflicting files, offer rebase.
5. Apply: git apply --3way patch
6. Stage, commit with the task's commit message (or squash-merge the branch).
7. Record approvals row with merge SHA and decisions.
8. Update task status to done; remove worktree if configured.
```

Rules:

- Rejecting all changes leaves the task in `review`; the user can request changes or cancel.
- Partial approval of a file with interdependent hunks may fail the `--3way` check; the UI explains why and offers "approve whole file."
- Approval is atomic per task: either the patch applies and commits, or nothing changes.
- `auto_approve` is a per-project option limited to paths matching an allowlist (for example `docs/**`, `*.md`, test fixtures). It is off by default and cannot include `package.json`, lockfiles, CI config, or anything under `.github/`.

### 19.6 Merge strategies

| Strategy | Result | Default |
|---|---|---|
| `squash` | One commit on the target branch | Yes |
| `merge` | Merge commit preserving run commits | Optional |
| `rebase` | Replay run commits onto target | Optional |
| `patch-only` | Write `.patch` file, do not commit | For review workflows |

Squash is the default because agent commits are noisy and often include "fix test" follow-ups.

### 19.7 Stale base handling

If the target branch moved since the worktree was created:

- The diff still shows against `base_sha`, so review remains accurate.
- Before approval, ekatools rebases the task branch onto the current target in the worktree.
- Conflicts are surfaced with file names; the user can resolve them in their editor or ask the agent to resolve them with a scoped prompt.
- A rebase never rewrites the user's branches outside `eka/*`.

### 19.8 Cleanup and recovery

- `eka task clean` removes merged worktrees and branches.
- A worktree with uncommitted changes is never deleted without `--force`.
- On startup, orphaned worktrees (task deleted, no run) are listed in `eka doctor` with a cleanup command.
- `eka task recover <id>` re-attaches a worktree whose run was interrupted.
- Disk usage per worktree is reported; large `node_modules` are excluded from size calculations but warned about.

### 19.9 Audit trail

Every state change writes an event: branch created, command run, file changed, approval recorded, merge SHA, worktree removed. `eka audit <taskId>` prints a chronological record suitable for a code review or a client handoff. This is the artifact that makes "the AI wrote it" defensible.

---

## 20. Live Preview

### 20.1 Detection

| Signal | Command chosen |
|---|---|
| `package.json` script `dev` | `bun run dev` (or the detected package manager) |
| `package.json` script `start` | `<pm> run start` |
| Next.js | `next dev` via script, port from output |
| Vite | `vite`, port from output |
| Astro | `astro dev` |
| SvelteKit | `vite dev` |
| Remix | `remix vite:dev` |
| Hono / Bun server | `bun run --hot src/index.ts` |
| Static HTML | Built-in static server |
| Python (best effort) | `uvicorn`/`flask` if detected, P2 |

If detection fails, the user supplies a command in project settings. The command is stored, not inferred at every start.

### 20.2 Lifecycle

```
resolve command → allocate port → spawn (own process group) →
wait for readiness (HTTP 200-399 or expected port line, timeout 60s) →
mark ready → supervise (restart on crash up to 3 times) →
stop on request or idle timeout (default 60 min)
```

- Port allocation starts at the framework default, then scans upward for a free port.
- Readiness is detected by polling `http://127.0.0.1:<port>` every 500 ms plus log-line matching.
- Logs are captured to `.ekatools/previews/<taskId>/dev.log` with rotation at 5 MB.
- Stop sends `SIGTERM` to the process group, waits 5 s, then `SIGKILL`.
- A preview never outlives the ekatools process; orphan cleanup runs on boot.

### 20.3 Proxy

- Path: `/preview/<previewId>/`
- The proxy strips the prefix before forwarding, and rewrites absolute asset paths only when the framework requires it.
- WebSocket upgrade is forwarded for HMR and app sockets.
- Cookies are scoped to the preview path to avoid clobbering the studio session.
- The proxy requires the session token (query param injected by the UI or a short-lived cookie).
- Only `127.0.0.1` is bound. There is no LAN exposure and no tunnel.
- Response headers `X-Frame-Options` and CSP `frame-ancestors` from the app are rewritten to allow embedding by the studio origin only.

### 20.4 Preview before approval

The highest-value preview is the unmerged one:

```
Task T-04 (in review)
  [ Base ]  [ Task branch ]     ← toggle
  http://127.0.0.1:4321/preview/pv_04
```

The task preview runs from the worktree, so the user tests exactly what the diff contains. Dependency installation is a separate, explicit action (`eka preview install --task T-04`) so a preview never silently downloads packages.

### 20.5 Resource and safety limits

- One preview per worktree; max 3 concurrent previews.
- Memory watch: warn above 1.5 GB RSS for a dev server, stop above 3 GB.
- A preview cannot read `.ekatools/.env.local` unless the user opts in per project (some apps need local env).
- Preview output is never sent to a model provider.

### 20.6 Error surfacing

- Server crash: exit code, signal, and the last 100 lines.
- Build error: parsed file/line when the framework prints one.
- Port conflict: the chosen port and the conflicting PID when discoverable.
- Blank page: the UI prompts to open the console panel, which captures iframe `console.error` and unhandled rejections via an injected script.

---

## 21. Deploy Engine

### 21.1 Providers and commands

| Provider | Mechanism | Command shape | Token |
|---|---|---|---|
| Vercel | CLI | `vercel deploy --prod --yes --token $VERCEL_TOKEN` | `VERCEL_TOKEN` |
| Netlify | CLI | `netlify deploy --prod --dir <out> --site <id>` | `NETLIFY_AUTH_TOKEN` |
| Cloudflare Pages | Wrangler | `wrangler pages deploy <out> --project-name <name>` | `CLOUDFLARE_API_TOKEN` + account ID |

ekatools shells out to the official CLI when installed and falls back to the provider's HTTP API for status queries. It does not reimplement build pipelines.

### 21.2 Preflight

Before any build:

1. Confirm the provider token exists and validates.
2. Confirm the target branch and commit SHA; show them in the confirmation.
3. Confirm the build command and output directory (detected, overridable).
4. Check that required env vars for the selected environment exist.
5. Warn if the working tree is dirty or if unapproved task branches exist.

The confirmation is a single screen:

```
Deploy invoice-app to Vercel?
  Branch   main
  Commit   7c1d9aa  "feat(invoices): line item editor"
  Env      production
  Build    bun run build → dist/
  Domain   invoice-app.vercel.app
  [ Cancel ]  [ Deploy ]
```

### 21.3 Build and upload

- Build runs in the project root (or the configured subdirectory for monorepos).
- Build logs stream to the UI and are stored in `.ekatools/deployments/<id>.log`.
- On build failure, nothing is uploaded; the log is kept and the deployment is `failed`.
- Upload progress is reported per file count when the CLI provides it; otherwise a spinner with elapsed time.
- The provider's deployment ID is stored for status polling and rollback.

### 21.4 Environment variables

- Stored encrypted at rest with a key derived from a machine-local secret (`~/.config/ekatools/key`), or in the OS keychain.
- Injected into the deploy process environment, not written to disk in plaintext.
- Masked in logs; a redaction pass runs on every log line before storage.
- Scoped by provider and environment (`production`, `preview`, `development`).
- `.env.example` is generated from the key list without values, for the repo.

### 21.5 Records and rollback

`deployments` rows capture provider, branch, SHA, URL, status, and log path. The UI shows a timeline with status and a link to the live URL.

Rollback (P1) uses the provider API to promote a previous deployment, then records a new row with `rollback_of`. ekatools never deletes a deployment.

### 21.6 Failure modes

| Failure | Detection | User sees |
|---|---|---|
| Invalid token | Preflight API call | Provider message, link to token setup |
| Missing env var | Preflight diff against required list | Missing keys listed |
| Build failure | Non-zero exit | Tail of build log, "open full log" |
| Upload failure | Non-zero exit or API error | Retry button, no false success |
| Domain conflict | Provider error | Verbatim message, suggestion to change project name |
| Timeout | 15 min default | Cancelled status with log |

### 21.7 Safety

- Deploy requires an explicit confirmation every time; `--yes` exists for CI but prints the target first.
- Production deploys are labeled as such in the UI and cannot be triggered by an agent. Agents may propose a deploy, but only a human action executes it.
- Tokens are never passed to agent child processes.
- Deploy logs are scanned for secrets before being written.

---

## 22. Export Engine

### 22.1 Purpose

Export turns local state into artifacts other tools can consume: documentation for humans, context for agents, and issues for trackers.

### 22.2 Formats

| Target | Output | Priority |
|---|---|---|
| Markdown bundle | `docs/plan/{prd,stack,tasks}.md` + `README` section | P0 |
| JSON bundle | `.ekatools/export/plan.json` matching public schemas | P0 |
| `AGENTS.md` | Conventions + task context for any agent | P0 |
| OpenCode config | `opencode.json` fragment + agent prompt | P1 |
| Claude Code | `CLAUDE.md` with project conventions | P1 |
| Cursor rules | `.cursor/rules/ekatools.mdc` | P2 |
| GitHub issues | CSV or `gh` commands, one per task | P2 |
| Linear / Jira | API import (opt-in) | P3 |

### 22.3 Mapping rules

- PRD requirements become sections with stable IDs.
- Tasks become checklist items with dependencies and acceptance criteria.
- The task graph becomes a Mermaid block.
- Secrets, absolute paths, and machine names are stripped.
- Exported files are idempotent: re-export overwrites a managed block and preserves user edits outside it.

### 22.4 Export safety

- A pre-write scan blocks export if a known secret value appears.
- Absolute paths are rewritten relative to the project root.
- `--dry-run` prints the file list and byte counts.
- Export never commits automatically; `--commit` is explicit.

---

## 23. Testing & Quality

### 23.1 Test pyramid

| Layer | Scope | Tool | Target |
|---|---|---|---|
| Unit | Schemas, policy rules, diff hunks, prompt rendering, cost math | Vitest | 80% lines in `core`, `agents`, `shared` |
| Integration | DB + git + orchestrator with a fake agent | Vitest + temp repos | 70% in `server` |
| Contract | API routes against a real server instance | Vitest + `fetch` | Every endpoint |
| E2E | Browser flows with Playwright | Playwright | Plan, build, review, preview, deploy (mocked provider) |
| Adapter | Each external CLI behind a stub binary | Vitest | Event normalization and cancellation |
| Manual | Real providers, real deploys | Checklist | Per release |

Coverage gates: 80% for core logic, 70% overall, 60% for UI components. Coverage is a floor, not a goal; policy and diff-application code require explicit branch tests regardless of percentage.

### 23.2 Test infrastructure

- **Temp git repos** created per test with deterministic fixtures (`e2e/fixtures/vite-app`, `hono-api`).
- **Fake LLM provider** that returns scripted tool calls, including malformed ones, to test repair and guards.
- **Fake agent binary** (a shell script) that emits known output and honors `SIGTERM`, to test adapters without installing real CLIs.
- **Fake deploy provider** that records requests and returns scripted statuses.
- **Clock and ID injection** so timestamps and IDs are deterministic.
- **No network in CI** by default; provider tests are tagged `@network` and run nightly.

### 23.3 Security tests

| Test | Expectation |
|---|---|
| Path traversal (`../../etc/passwd`) | Denied, event logged |
| Symlink escape from worktree | Denied |
| `rm -rf /`, `sudo`, `curl \| sh` | Denied by default |
| Secret in command output | Redacted before storage |
| Secret in exported file | Export blocked |
| CSRF without token | 403 |
| API from non-loopback origin | Refused |
| Preview path without token | 401 |
| Malicious `package.json` script | Preview requires confirmation, command shown |
| Prompt injection in repo file | Treated as data; policy still enforced; warning surfaced |

### 23.4 CI workflows

```yaml
# .github/workflows/ci.yml (shape)
on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:
jobs:
  quality:      # lint, typecheck, vitest coverage, docs command verification
  e2e:          # bun run test:e2e (CLI flow; no Playwright browser)
  bench:        # bun run bench (performance budgets; memory advisory)
  build:        # web + binary build, smoke test, artifact upload; needs [quality, e2e]
```

Release workflow builds binaries for macOS arm64/x64 and Linux x64/arm64, generates checksums, and publishes by tag (`git tag vX.Y.Z && git push origin vX.Y.Z` triggers `.github/workflows/release.yml`; no Changesets in the release path). No secrets are available to pull requests from forks.

### 23.5 Performance budgets

| Operation | Budget |
|---|---|
| CLI cold start (`eka --version`) | < 150 ms |
| Server boot to healthy | < 800 ms |
| Task list render (500 tasks) | < 100 ms |
| Diff render (1,000 lines) | < 200 ms |
| Event throughput | 500 events/s sustained |
| Memory idle | < 120 MB |

Budgets are checked in CI with a benchmark job; regressions over 20% fail.
Memory idle is advisory only (`scripts/bench.ts` marks it advisory): RSS is
noisy across machines.

### 23.6 Manual release checklist

1. Fresh install on macOS and Linux from the built binary.
2. `eka init` → `eka plan` with two providers.
3. Build a task with the built-in loop; approve partially.
4. Build a task with at least one external adapter.
5. Preview a task branch; confirm HMR.
6. Deploy to a staging project on each provider.
7. Verify no secret appears in logs, DB, or exports.
8. Run `eka doctor` on a machine with nothing installed.
9. Upgrade from the previous version with an existing project; migrations apply.
10. Uninstall leaves user projects untouched.

---

## 24. Documentation & Community

### 24.1 Documentation set

| Document | Audience | Content |
|---|---|---|
| `README.md` | Everyone | What it is, 60-second demo, install, first project, license |
| `docs/quickstart.md` | New users | Install to deployed app in 15 minutes |
| `docs/concepts.md` | New users | Plan, task, run, worktree, approval, preview, deploy |
| `docs/cli.md` | Automation | Every command, flag, exit code, JSON output |
| `docs/api.md` | Integrators | Endpoints, SSE, errors, auth |
| `docs/agents.md` | Power users | Built-in loop, adapters, policies, writing an adapter |
| `docs/deploy.md` | Everyone | Provider setup, env vars, rollback |
| `docs/security.md` | Security reviewers | Threat model, policy, secret handling, limitations |
| `docs/license-faq.md` | Everyone | What is allowed, with examples |
| `docs/troubleshooting.md` | Everyone | Common failures and fixes |

### 24.2 Documentation rules

- Every feature ships with a doc page and a runnable example.
- Screenshots use synthetic data and masked keys.
- Commands in docs are tested in CI (`scripts/verify-docs.ts` extracts and runs them).
- The security page states limitations plainly, especially adapter isolation.

### 24.3 Community posture

- Issues and discussions on GitHub; no Discord requirement to get help.
- Issue templates: bug, feature, adapter request, license question.
- A public roadmap file mirrors Section 25.
- Contributions require tests and a signed-off commit; no CLA that reassigns copyright beyond the project license.
- No paid support, sponsorship tiers, or donation prompts in the product. A `SPONSORS.md` may exist but is never surfaced in the UI.

### 24.4 Release communication

Each release includes: a short demo GIF, a changelog entry in plain language, migration notes if the schema changed, and a "known limitations" section. Versioning is semver; `0.x` may break with notice.

---

## 25. Implementation Roadmap

Estimates assume one full-time engineer. Phases are sequential; each has an exit criterion that must be demonstrated, not asserted.

### Phase 0 — Foundation (2 weeks)

- Monorepo, Biome, TypeScript strict, Vitest, CI.
- `shared` schemas and error types.
- SQLite client, migrations runner, repositories.
- Hono server skeleton, auth token, health endpoint.
- CLI skeleton with `init`, `doctor`, `--version`, `--json`.
- Binary build script.

**Exit:** `eka doctor` runs from a compiled binary on macOS and Linux; CI is green; a migration applies to an empty DB.

### Phase 1 — Planning (2.5 weeks)

- Project init and detection (git, package manager, framework).
- Prompt engine with schema validation, repair, retry.
- PRD, stack, and task generation with persistence and versioning.
- Task graph validation and topological ordering.
- Markdown/JSON export.
- Web UI: plan view, artifact editing, task graph.

**Exit:** From one sentence, a user gets a valid PRD, stack, and acyclic task list in under 6 minutes with two different providers; exports round-trip.

### Phase 2 — Workspace, git, approval (2.5 weeks)

- Workspace preparation, ignore block, worktree creation/removal.
- Diff computation with stable hunk IDs.
- Diff UI and CLI review.
- Approval application with `--3way`, partial approval, conflict handling.
- Task board and status transitions.
- Audit log.

**Exit:** Two tasks run in parallel in separate worktrees; partial approval applies only approved hunks; a conflicting approval pauses with an actionable message.

### Phase 3 — Built-in agent loop (3 weeks)

- Tool implementations with limits.
- Policy engine: allow/deny/ask, path jail, command classification, timeouts.
- Loop with step/budget guards, completion detection, verification.
- Context assembly and compaction.
- Usage and cost tracking.
- Run event stream (SSE) with replay.
- Run UI: timeline, logs, cancel, budget meter.

**Exit:** A real task is implemented end-to-end by the built-in loop on a fixture repo, tests pass, and a deliberately destructive command is denied and logged.

### Phase 4 — External adapters (2 weeks)

- Adapter interface, detection, version probing.
- OpenCode and Claude Code adapters with event normalization.
- Cancellation and process-group handling.
- Adapter UI: availability, version, isolation warning.
- Stub-binary test suite.

**Exit:** The same fixture task succeeds through both adapters; cancel stops the process within 2 seconds; a missing binary produces an actionable error.

### Phase 5 — Live preview (2 weeks)

- Framework detection and command resolution.
- Port allocation, spawn, readiness, supervision, cleanup.
- Reverse proxy with WebSocket and path rewriting.
- Embedded preview UI, device presets, console panel.
- Preview from task worktree.
- Resource limits.

**Exit:** A Vite fixture previews with working HMR inside the UI; a crashed server is reported with logs; stopping leaves no orphan process.

### Phase 6 — Deploy (2 weeks)

- Vercel adapter end-to-end, then Netlify.
- Preflight validation, confirmation screen, streaming logs.
- Env var storage, encryption, masking, redaction.
- Deployment records and history.
- Cloudflare Pages adapter.

**Exit:** A fixture app deploys to each provider from the UI and CLI; a failed build leaves no deployment and keeps logs; no secret appears in stored logs.

### Phase 7 — Hardening and beta (2 weeks)

- Visualizations: task graph, module map, progress charts.
- Performance budgets and fixes.
- Security test suite and threat-model review.
- Docs complete, quickstart tested on a clean machine.
- Migrations from `0.0.x` dev builds.
- Beta release `0.1.0`.

**Exit:** Manual release checklist passes; all P0 acceptance criteria in Section 8 are demonstrated; three external users complete the quickstart unaided.

### Phase 8+ — After MVP

| Version | Focus |
|---|---|
| 0.2 | Web control panel, installer/update script, embedded web UI in release binaries, base-branch preview (shipped as 0.2.x) |
| 0.3 | PR creation, desktop notifications, real-provider rollback and deploy hardening (shipped) |
| 0.3.1 | Web AI agent chat, project templates/presets, multi-project workspace (shipped) |
| 0.4 | Continuous mode (build the queue), Docker sandbox option (shipped) |
| 0.4.1–0.4.4 | Security hardening, provider/lifecycle/analytics/theme/templates, studio refresh, DESIGN.md, live screen, rerun, sidebar/palette (shipped) |
| 0.5.0 | Visual DESIGN preview, guided custom planning chat, Markdown/long-form PRD digests, `eka mcp` stdio server (shipped prerelease) |
| 0.6.0 | MCP installer, private-LAN studio access, module-map export/truncation, monorepo multi-app preview, user-level plugin API (shipped prerelease) |
| 0.7.0 | Reliability: migration backup/dry-run, OS keychain, contract freeze prep, clean-machine doctor, cross-OS CI, upgrade path, diagnostics, docs cleanup (planned) |
| 0.8.0 | Verification loop, definition of done, acceptance checks, parallel execution with WIP limits/merge queue, conflict assistant, monorepo awareness, planning upgrades, review/git/GitHub upgrades, checkpoints (planned) |
| 0.9.0 | MCP expansion, plugin dev kit/capability manifest, CLI chat, agent controls/budget guards, deploy/preview upgrades, onboarding/templates, UI/UX/mobile/accessibility/i18n/cost/audit/automation/performance/backup (planned) |
| 1.0.0 | Stable API/CLI/config/plugin contracts, migration guarantees, full manual matrix, security review, localization (`ekatools-id`) |

#### Pre-1.0 plan (approved scope; work distributed across releases)

Manual, live-provider, real-LAN-phone, real-Docker, real-harness, and clean-install testing is deliberately deferred to the `1.0` release gate. All new work stays local-first, BYOK, and backward-compatible with `schemaVersion: 1` project configs unless the 1.0 contract explicitly says otherwise.

- **0.7 Reliability and trust:** automatic SQLite backup before migration, `eka db migrate --dry-run`, migrations from every historical schema, clear newer-database/incompatible errors; OS keychain for provider/deploy secrets with `.env.local` fallback, key rotation, multiple keys per provider and audit; contract snapshot tests and deprecation policy; clean-machine `eka doctor` + safe `--fix`; macOS binary smoke and Windows WSL coverage; `eka upgrade`/release channel, version UI, downgrade guard, backup/restore verification; opt-in redacted diagnostics bundle (no telemetry); docs cleanup.
- **0.8 Verification and flow:** per-project verification profiles (lint/typecheck/test/build) with bounded auto-repair before review; definition-of-done checks in approval; acceptance criteria mapped to checks; parallel independent task runs with configurable concurrency, task locks/WIP limits, conflict detection, merge queue and conflict assistant; monorepo affected-package graph and scoped context/tests/previews; planning upgrades (traceability matrix, PRD version diff, multiple plan variants, README/issue/Markdown import, task split/merge/dependency editing, ADR generation, risk/complexity tags); richer diff review (split/unified, syntax highlight, saved inline comments, search/filter, stale-diff detection, hunk compare); GitHub issue import/PR sync/checks/auto-PR/CI template; git branch cleanup/revert/history/compare, model-swap rerun comparison, checkpoints.
- **0.9 Ecosystem and UX:** MCP HTTP/SSE, scoped tokens, resources/prompts and preview/deploy/review/search/diagnostics tools; plugin dev kit/templates/test harness/examples, plugin config UI, capability manifest, no remote marketplace; CLI chat and slash commands/mentions/project rules file; per-task model routing/fallback, budget/time caps and hard budget alerts, custom prompt profiles, reviewer agent; deploy health checks/auto-rollback, task preview deployments, deploy compare/tags, self-hosted Docker provider, scheduling; preview snapshots/visual diff, simultaneous multi-app preview, console/error/network overlay, device presets, log download; onboarding checklist/demo/custom templates/gallery; UI/UX (health/next-action dashboard, interactive graph/Gantt, shortcuts, global search, notification inbox, pin/favorite, per-step run timeline, virtualized logs, error boundaries, safe Custom UI layout presets, theme accents/density/high contrast, resizable panels); PWA/mobile review/QR pairing/device session revoke/token rotation; WCAG AA and EN/ID localization; cost analytics/forecast; audit viewer, secrets scan/env diff; lifecycle hooks/webhooks/scheduled jobs/CI recipes; web code splitting, incremental scans, SQLite tuning; scheduled backup verification/restore dry-run/workspace export-import/project archive export.
- **1.0 Stable gate:** freeze CLI/API/config/plugin contracts; prove migrations/backup/restore/upgrades; run the complete deferred manual matrix (live providers, real MCP harnesses, real phone on private LAN, real Docker, clean installs, live deploy/rollback); security review and threat model update; all required release checklist rows PASS; polished onboarding/docs and EN/ID localization before tagging stable `1.0.0`.
- **Post-1.0 candidates:** team/remote collaboration and multi-user auth, optional cloud sync/hosted workspace, hosted signed plugin marketplace, Windows native support, more deploy/issue-tracker/language integrations.
### 25.1 Milestone summary

| Milestone | Scope | Cumulative estimate |
|---|---|---|
| M0 | Skeleton runs | 2 weeks |
| M1 | Plan works | 4.5 weeks |
| M2 | Review works | 7 weeks |
| M3 | Build works | 10 weeks |
| M4 | Any agent works | 12 weeks |
| M5 | Preview works | 14 weeks |
| M6 | Deploy works | 16 weeks |
| M7 | Beta | 18 weeks |

---

## 26. Definition of Done — MVP

A release is `0.1.0` only when every item below is demonstrated with evidence (a command output, a test, or a recording).

### 26.1 Installation and setup

- [ ] `eka init` (from source, or `./dist/eka init`) works on macOS arm64, macOS x64, and Linux x64 from a clean machine.
- [ ] The binary runs without a global Bun install.
- [ ] `eka doctor` reports git, runtime, providers, agents, and deploy tokens with remediation hints.
- [ ] No account, email, or telemetry prompt appears anywhere.

### 26.2 Planning

- [ ] One sentence produces a schema-valid PRD, stack, and acyclic task list.
- [ ] Works with OpenAI, Anthropic, and Ollama.
- [ ] Invalid model output is repaired or surfaced with the raw text, never silently dropped.
- [ ] Artifacts are versioned; edits create new versions; dependents are marked stale.
- [ ] Markdown and JSON exports round-trip.

### 26.3 Execution

- [ ] Built-in loop completes a real task on the Vite fixture with tests passing.
- [ ] At least OpenCode and Claude Code adapters work, with normalized events.
- [ ] Every task runs in its own worktree and branch.
- [ ] Policy denies path traversal, destructive commands, and secret exfiltration by default.
- [ ] Cancel stops the run and its child processes within 2 seconds.
- [ ] Budget halt works at both token and step limits.
- [ ] Run events persist and replay after a server restart.

### 26.4 Review

- [ ] Diff renders with syntax highlighting and per-file decisions.
- [ ] Partial approval applies only approved hunks or fails safely.
- [ ] Rejecting all changes leaves the base branch untouched.
- [ ] Request-changes produces a new iteration in the same worktree with notes preserved.
- [ ] Approval is idempotent and recorded with a merge SHA.

### 26.5 Preview

- [ ] A Vite app previews inside the UI with HMR.
- [ ] A task branch previews before approval.
- [ ] A crashed dev server reports the last 100 log lines.
- [ ] Stopping a preview leaves no orphan process.
- [ ] The proxy is loopback-only and token-protected.

### 26.6 Deploy

- [ ] Vercel and Netlify deploys succeed from the UI and CLI.
- [ ] Cloudflare Pages works or is explicitly marked P1 in the release notes (plan.md §8 lists Cloudflare as P1; CHANGELOG known limitations states it is less tested than Vercel/Netlify).
- [ ] A failed build produces no deployment and keeps logs.
- [ ] Env vars are masked everywhere and redacted from logs.
- [ ] No agent can trigger a production deploy.

### 26.7 Quality

- [ ] Coverage floors met (80/70/60).
- [ ] Security test suite passes.
- [ ] Performance budgets met.
- [ ] Quickstart completed by three external users without help.
- [ ] `LICENSE`, README license section, and `docs/license-faq.md` are consistent.

### 26.8 Explicitly not required for `0.1.0`

Rollback, PR creation, continuous mode, Docker sandbox, Windows-native, localization, plugin API, team collaboration, hosted anything.

---

## 27. Risks & Mitigations

| # | Risk | Likelihood | Impact | Mitigation | Early signal |
|---|---|---|---|---|---|
| R1 | Agent runs a destructive command | Medium | High | Deny list, confirmations, disposable worktree, documented adapter limitation, Docker option later | Denial events spike; user reports |
| R2 | Prompt injection from repository content | Medium | High | Treat file content as data, policy enforcement outside the model, warn on suspicious instructions | Model attempts commands unrelated to the task |
| R3 | Runaway token cost | Medium | Medium | Per-run budget, per-day cap, halt events, cost display before run | Budget halts increase |
| R4 | Agent claims success without changes | High | Medium | Completion signal + diff + verification required | `no_completion_signal` rate |
| R5 | External CLI flag drift | High | Medium | Version probing, per-adapter flags, doctor checks, stub tests | Adapter failures after user upgrades |
| R6 | Preview port conflicts / orphan processes | Medium | Low | Dynamic ports, process groups, boot cleanup | Orphan PIDs in doctor |
| R7 | Merge conflicts on approval | Medium | Medium | Stable base SHA, `--3way`, rebase flow, clear conflict UI | Approval failures |
| R8 | Large repos exceed context | High | Medium | Repo map + relevance selection, `contextPolicy`, `.ekatoolsignore` | Context overflow errors |
| R9 | SQLite lock contention | Low | Medium | WAL, single writer queue, one instance per project | `SQLITE_BUSY` logs |
| R10 | Secret leakage into logs or exports | Low | High | Redaction, pre-write scan, masked display, tests | Scan hits |
| R11 | Preview proxy exposes app on LAN | Low | High | Loopback bind, no tunnel, token, tests | External connection attempt |
| R12 | License confusion ("open source") | Medium | Medium | Explicit wording, FAQ, README check in CI | Inaccurate third-party descriptions |
| R13 | Scope creep delays MVP | High | High | Phase exit criteria, P0/P1 split, defer list | Phase slip > 1 week |
| R14 | Model quality varies by provider | High | Medium | Capability probe, fallback, recommended models, eval suite | Eval regressions |
| R15 | Disk growth from worktrees and logs | Medium | Low | Retention policy, size report, cleanup command | Disk warnings |
| R16 | Windows incompatibility | High | Medium | WSL documented as supported; native is P2 | Issue volume |
| R17 | Deploy token misuse | Low | High | Explicit confirmation, no agent access, scoped tokens guidance | Unexpected deployments |
| R18 | Single-maintainer bus factor | Medium | High | Docs, ADRs, tests, small surface, contributor guide | Review latency |

### 27.1 Risk review cadence

Risks are reviewed at the end of each phase. A risk that materializes twice gets a design change, not another workaround. R1, R2, R4, and R10 are treated as release blockers if unresolved.

---

## 28. Success Metrics

### 28.1 Measurement principle

All metrics are computed locally from the user's own database and shown with `eka stats`. Nothing is transmitted. Public claims about usage must come from voluntary surveys or public repository signals, and must be labeled as such.

### 28.2 North-star metric

**Approved tasks per active project per week.** It captures the whole loop: planning produced tasks, execution produced a diff, and a human accepted it. A tool that generates plans nobody builds scores zero.

### 28.3 Funnel metrics

| Stage | Metric | Beta target |
|---|---|---|
| Install | `init` completed / installs | > 80% |
| Plan | Plan generated / init | > 70% |
| Build | First run started / plan | > 60% |
| Review | First approval / first run | > 50% |
| Preview | Preview opened / approval | > 40% |
| Deploy | First deploy / project | > 25% |

### 28.4 Quality metrics

| Metric | Definition | Target |
|---|---|---|
| Task success rate | Runs ending `succeeded` with verification | > 65% |
| Approval rate | Approved tasks / reviewed tasks | > 70% |
| Rework rate | Tasks needing > 1 iteration | < 40% |
| False-done rate | Approved then reverted within 7 days | < 5% |
| Policy denial rate | Denied tool calls / total | < 3% (higher suggests bad prompts) |
| Crash-free sessions | Sessions without an unhandled error | > 99% |

### 28.5 Efficiency metrics

| Metric | Target |
|---|---|
| Idea → task list | < 6 minutes |
| Task → approved diff (small task) | < 20 minutes |
| Tokens per approved task | tracked, no target (varies by model) |
| Cost per approved task | tracked, shown to user |
| Idle memory | < 120 MB |

### 28.6 Anti-metrics

The project does not optimize for: number of generated documents, lines of code produced, messages sent, daily active users, or revenue. These encourage the wrong behavior (more output, less verification).

### 28.7 Qualitative signals

- Users can explain what the agent changed and why.
- Users trust the diff enough to approve without opening their editor.
- Users choose ekatools over juggling three terminals.
- Users report that the plan survived contact with the build.

---

## 29. Appendices

### Appendix A — Glossary

| Term | Meaning |
|---|---|
| Artifact | A versioned structured document: PRD, stack, or task list |
| Task | A unit of work with acceptance criteria and dependencies |
| Run | One agent execution attempt against a task |
| Worktree | A git working tree checked out to a task branch |
| Approval | A recorded decision to merge specific changes |
| Preview | A supervised dev server, optionally from a worktree |
| Adapter | A driver for an external coding agent CLI |
| Policy | Rules that allow, deny, or ask for tool actions |
| Budget | Token, cost, step, and time limits for a run |
| Normalized event | The provider-agnostic run event schema |

### Appendix B — References

- Git worktree documentation: https://git-scm.com/docs/git-worktree
- Git apply and three-way merge: https://git-scm.com/docs/git-apply
- Bun runtime and `bun:sqlite`: https://bun.sh/docs
- Hono streaming and SSE: https://hono.dev/docs
- Vercel AI SDK: https://sdk.vercel.ai/docs
- Mermaid syntax: https://mermaid.js.org/intro/
- Vercel CLI: https://vercel.com/docs/cli
- Netlify CLI: https://docs.netlify.com/cli/get-started/
- Cloudflare Wrangler: https://developers.cloudflare.com/workers/wrangler/
- Ollama API: https://github.com/ollama/ollama/blob/main/docs/api.md
- PolyForm licenses (comparison): https://polyformproject.org/licenses/
- Blue Oak license comparison: https://blueoakcouncil.org/

### Appendix C — Example run log

```
run_01JABC  T-04  builtin  openai/gpt-4.1
10:12:01  run.started     worktree=.ekatools/worktrees/T-04
10:12:02  tool.call       list_dir {"path":"src","depth":2}
10:12:02  tool.result     ok 14 entries
10:12:03  tool.call       read_file {"path":"src/routes/invoices.tsx"}
10:12:03  tool.result     ok 182 lines
10:12:05  tool.call       write_file {"path":"src/components/LineItems.tsx"}
10:12:05  tool.result     ok 186 lines written
10:12:06  tool.call       run_command {"command":"bun test src/components/LineItems.test.tsx"}
10:12:09  command.output  stderr: 1 failing
10:12:09  tool.result     exit 1
10:12:11  tool.call       edit_file {"path":"src/components/LineItems.tsx"}
10:12:11  tool.result     ok
10:12:12  tool.call       run_tests {}
10:12:19  tool.result     exit 0 (7 passed)
10:12:20  tool.call       finish {"summary":"Added line item editor with tests"}
10:12:20  usage.updated   41000 in / 10000 out / $0.62
10:12:20  run.finished     succeeded  +214 −12 in 3 files
```

### Appendix D — Project config example

`.ekatools/project.json`:

```json
{
  "schemaVersion": 1,
  "id": "prj_01JABC",
  "name": "invoice-app",
  "baseBranch": "main",
  "outputLanguage": "en",
  "agent": { "default": "builtin", "fallback": ["opencode"] },
  "model": { "planner": "anthropic/claude-sonnet-4", "executor": "openai/gpt-4.1" },
  "budget": { "tokensPerRun": 200000, "usdPerDay": 10 },
  "policy": {
    "mode": "standard",
    "allow": ["bun install", "bun test", "bun run build", "npm test"],
    "deny": ["sudo", "rm -rf /", "git push --force", "curl * | sh"],
    "requireConfirmation": ["rm -rf node_modules", "git reset --hard"]
  },
  "preview": { "command": null, "port": null, "idleTimeoutMinutes": 60 },
  "deploy": { "provider": "vercel", "buildCommand": "bun run build", "outputDir": "dist" },
  "contextPolicy": "standard"
}
```

### Appendix E — Adapter protocol

An adapter is a module with:

```ts
export const adapter: AgentAdapter = {
  id: 'opencode',
  binary: 'opencode',
  async detect() {
    const version = await probe('opencode', ['--version'])
    return { available: Boolean(version), version }
  },
  buildCommand(input) {
    return {
      cmd: 'opencode',
      args: ['run', buildPrompt(input)],
      cwd: input.worktree,
      env: filterEnv(process.env, { keepModelKeys: true }),
    }
  },
  parse(line) {
    // return RunEvent[] or null
  },
}
```

Requirements: never write outside `cwd`, never assume a TTY, emit parseable output or document that only plain text is available, and exit non-zero on failure. A community adapter can be added without touching the orchestrator.

### Appendix F — CLI reference

| Command | Purpose |
|---|---|
| `eka init` | Create a project |
| `eka plan` | Generate PRD, stack, tasks |
| `eka plan edit <artifact>` | Edit an artifact in `$EDITOR` |
| `eka board` | Print the task board |
| `eka build [taskId]` | Start a run (or the next ready task) |
| `eka build --all` | Run ready tasks sequentially |
| `eka review <taskId>` | Review and approve/reject |
| `eka review <taskId> --request-changes "..."` | Iterate |
| `eka preview start/stop/status` | Manage previews |
| `eka deploy` | Deploy with confirmation |
| `eka deploy history` | List deployments |
| `eka logs <taskId> --follow` | Stream logs |
| `eka graph tasks` | Mermaid task graph |
| `eka export --format md\|json` | Export artifacts |
| `eka config get/set/list/remove-key` | Manage config and keys |
| `eka agents` | List detected agents |
| `eka doctor` | Diagnose environment |
| `eka stats` | Local usage and funnel metrics |
| `eka audit <taskId>` | Print the audit trail |
| `eka task clean/recover` | Worktree maintenance |
| `eka open` | Start server and open the UI |
| `eka db export/vacuum` | Database maintenance |

All commands support `--json` and `--help`. Exit codes: `0` success, `1` user error, `2` system error, `3` cancelled, `4` policy denied.

### Appendix G — Managed `.gitignore` block

```
# >>> ekatools >>>
.ekatools/
# <<< ekatools <<<
```

`eka doctor` warns if `.ekatools/.env.local` or `state.db` is tracked by git.

### Appendix H — Plan change log

| Version | Change |
|---|---|
| 1.0 | Planning-only product: PRD, stack, tasks, export. CLI-first, local-first, BYOK, source-available. |
| 2.0 | Reframed as a build studio: added agent runtime (built-in + adapters), workspace/git isolation, diff approval, live preview, deploy, progress tracking, and visualizations. License unchanged. |
| 2.1 | Relicensed under MIT; added GitHub Actions CI, auto build, Dependabot auto-merge, tag-driven releases, and refreshed the README. |

### Appendix I — Open questions

These are unresolved and should be answered before the phase that depends on them.

| # | Question | Needed by |
|---|---|---|
| Q1 | Should `eka build --all` be allowed to run unattended in v0.1.0, or only sequentially with a prompt? | Phase 3 |
| Q2 | Is `node-pty` needed for any adapter, or do all support non-interactive mode? | Phase 4 |
| Q3 | Should previews install dependencies automatically when `node_modules` is missing? | Phase 5 |
| Q4 | Which provider gets first-class rollback support? | Phase 6 |
| Q5 | Do we ship a Tauri wrapper for `0.2`, or stay browser-only? | Phase 8 |
| Q6 | Should task estimates be model-generated or derived from file counts? | Phase 1 |
| Q7 | How do we handle monorepos with multiple apps in preview? | Phase 5 |
| Q8 | What is the minimum git version we can support without worktree edge cases? | Phase 2 |
