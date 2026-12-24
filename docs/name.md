# Why "ekatools"? — The Meaning Behind the Name

## The word *eka*

The name **ekatools** comes from **eka**, a word in **Dayak Ngaju** — an indigenous language of the Dayak people of Central Kalimantan (*Kalimantan Tengah*), Indonesia.

In Dayak Ngaju, **eka** means **wadah** (container) or **tempat** (place) — a place or receptacle that holds something, and more broadly a container.

Combined with **tools**, the name means:

> **a place / container for tools** — where ideas and the instruments to build them are held together.

## Where the project came from

ekatools started from a simple idea:

- Existing planning tools (like paid, closed-source PRD generators) stop at a document and lock users into a cloud account, subscription, and vendor-owned API keys.
- Coding agents are strong inside an existing repository, but rarely start from a structured product plan or enforce an isolated, reviewable execution loop.
- Developers want a **free, local-first, BYOK (Bring Your Own Key)** alternative: CLI-first, opened via a local web studio on localhost, with all project state kept on their own machine.

Originally planned as a planning-only tool (PRD, stack recommendation, task breakdown), it evolved into a full **local-first AI build studio**:

**idea → plan → build → review → preview → deploy**

## How "eka" maps to the tool

- **`.ekatools/` is the on-disk container** — plans, logs, previews, deployments, and isolated git worktrees live in one folder inside the user's repository.
- **Structured data is the planning container** — PRDs, stack decisions, dependency-ordered task graphs, and acceptance criteria are stored as structured data with stable IDs, not scattered prose.
- **The local studio is the loop container** — planning, execution, diff review, live preview, and deployment in one place.
- **The user's machine is the ultimate container** — local-first: state stays on disk, keys stay in local config, and nothing leaves except the model calls and deploys you explicitly configure.
- **`eka` is the short CLI handle** — short, easy to type, and a small echo of the word itself.

## A container, not a lock-in

A *container* holds your work; it does not own it:

- **BYOK** — bring your own provider key or use local Ollama.
- **Local-first** — no account, no cloud sync, no telemetry.
- **Human-in-the-loop** — tasks execute in isolated git worktrees; changes require diff approval before merge.
- **Portable outputs** — export plans as Markdown/JSON and hand tasks to external coding agents (OpenCode, Claude Code, Cursor Agent, Aider).
- **Free to use** — free for any purpose, including commercial projects built with it. No paid tiers, no paywall, and the tool itself is not for sale (optional voluntary donations may be added later).

## One-sentence summary

**ekatools is a local-first container for ideas, plans, and the tools that turn them into working software — named after *eka*, the Dayak Ngaju word for a place or container that holds.**
