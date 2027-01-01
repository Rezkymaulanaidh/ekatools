# ekatools

[![CI](https://github.com/Rezkymaulanaidh/ekatools/actions/workflows/ci.yml/badge.svg)](https://github.com/Rezkymaulanaidh/ekatools/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Rezkymaulanaidh/ekatools?include_prereleases&label=release)](https://github.com/Rezkymaulanaidh/ekatools/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Bun](https://img.shields.io/badge/Bun-1.5.0-black?logo=bun&logoColor=white)](https://bun.sh)

[**Screenshots**](#screenshots) · [**Quickstart**](#quickstart) · [**Install**](#install) · [**What it does**](#what-it-does) · [**Documentation**](#documentation)

**Local-first, BYOK AI build studio and CLI.** ekatools turns an idea into a
versioned plan (PRD, stack decision, task graph), executes each task with an
agent in an isolated git worktree, and walks you through diff review, live
preview, and deploy. Everything is stored under `.ekatools/` in your project:
there is no account, no telemetry, and no cloud component. Optional local-only
analytics stay in your local SQLite database and never leave the machine. The
only network calls are the model and deploy providers you configure with your
own keys.

```text
idea → plan → build → review → preview → deploy → repeat
```

The full loop is implemented in the `0.8.0` beta (release preparation; tagging
and publication await explicit approval). The 0.8.0 verification-flow release
adds per-project verification profiles, post-run checks with bounded repair
attempts, definition-of-done and acceptance-criteria evidence (`eka verify`),
task locks/WIP limits with a merge queue and conflict warnings (`eka queue`),
monorepo package detection with affected-package checks and scoped context
(`eka packages`), planning upgrades, richer diff review with saved inline
comments, GitHub issue/PR helpers (`eka github`), git safety tools and
checkpoints, and model-swap rerun comparison. It retains the `0.7.0`
reliability work (safe SQLite migrations with backups, OS keychain secrets,
`eka doctor --fix`, redacted diagnostics, `eka upgrade`, and contract tests),
the `0.6.0` MCP installer, opt-in private-LAN studio access, module-map export,
monorepo previews, and user-level plugins; the `0.5.0` visual `DESIGN.md`
preview, guided planning chat, Markdown/long-form PRDs with board digests, and
`eka mcp` stdio server; and the `0.4.x` project organization, chat tools and
live screen, built-in/external adapters, per-hunk review, optional GitHub pull
requests, previews, notifications, deploys with rollback, continuous mode,
Docker sandbox, custom providers, Light/Dark theme, and local-only analytics.
The studio stays loopback-only by default; private-LAN access is explicit
opt-in and never exposed to the public internet. See
[docs/continuous.md](docs/continuous.md), [docs/sandbox.md](docs/sandbox.md),
[docs/security.md](docs/security.md), and [docs/plugins.md](docs/plugins.md).
It preserves the `0.4.1` security hardening for agent policy, path boundaries,
secret redaction, preview proxy isolation, and preview authorization.

## Why ekatools

- **Bring your own key or local model.** Use OpenAI, Anthropic, Google,
  OpenRouter, Groq, Mistral, Ollama, or any custom OpenAI-compatible or
  Anthropic-protocol endpoint; keys stay on your machine.
- **Isolated by default.** Each task runs in its own git worktree and branch,
  so experiments stay off your working tree until you approve them.
- **You stay in control.** Review diffs per hunk, choose merge strategies, and
  enforce command allow/deny/confirm policy before the agent acts.
- **One inspectable workspace.** Plans, runs, previews, deploys, and settings
  are files and SQLite state under `.ekatools/`, editable from the CLI or the
  local web studio.

> Why the name **ekatools**? Read [docs/name.md](docs/name.md).

## Screenshots

<p align="center">
  <img src="docs/screenshots/studio-workspace.png" alt="ekatools workspace with projects grouped by category and filterable by tags" width="100%" />
</p>
<p align="center"><em>Workspace — projects grouped by category, organized with tags, and one click away from every project's plan, board, and settings.</em></p>

### Organize projects

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/studio-workspace-filter.png" alt="Workspace filtered by the Backend / API category and api tag" width="100%" /></td>
    <td width="50%"><img src="docs/screenshots/studio-new-project.png" alt="New project panel with template, category, tags, and design guide choices" width="100%" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Filter by category and tag</strong> — search, category counts, and tag filters combine to narrow the workspace</td>
    <td align="center"><strong>New project</strong> — pick a template, category, tags, and an optional DESIGN.md guide</td>
  </tr>
</table>

### Plan, board, and runs

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/studio-overview.png" alt="ekatools studio overview showing the active Fieldnotes project" width="100%" /></td>
    <td width="50%"><img src="docs/screenshots/studio-plan.png" alt="Plan view with PRD, stack decision, requirements, and task graph" width="100%" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Overview</strong> — active project organization, plan export, local backups, and runtime status at a glance</td>
    <td align="center"><strong>Plan</strong> — versioned PRD, stack decision, requirements, and dependency-aware task graph</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/studio-board.png" alt="Task board with blocked, ready, in-progress, failed, done, and other columns" width="100%" /></td>
    <td width="50%"><img src="docs/screenshots/studio-board-failed.png" alt="Task board scrolled to the Failed column with a Rerun button on the failed task" width="100%" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Board</strong> — dependency-aware columns with stale-task hints and live progress</td>
    <td align="center"><strong>Failed tasks</strong> — a failed card keeps the failed run and offers a one-click <code>Rerun</code></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/studio-run-failed.png" alt="Failed task run log with event timeline and Rerun task action" width="100%" /></td>
    <td width="50%"><img src="docs/screenshots/studio-insights.png" alt="Insights task graph view with completion summary and Mermaid dependency graph" width="100%" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Run log</strong> — failed status, token budget, event timeline, and a linked <code>Rerun task</code> action</td>
    <td align="center"><strong>Insights · Task graph</strong> — completion summary and the dependency graph for the whole plan</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/studio-insights-modules.png" alt="Insights module map with client and server module nodes and edges" width="100%" /></td>
    <td width="50%"><img src="docs/screenshots/studio-insights-progress.png" alt="Insights progress view with task completion and status counts" width="100%" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Module map</strong> — scanned client and server modules with their relationships</td>
    <td align="center"><strong>Progress</strong> — task completion and status distribution at a glance</td>
  </tr>
</table>

### Settings

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/studio-settings.png" alt="Settings control panel with setup steps and provider configuration" width="100%" /></td>
    <td width="50%"><img src="docs/screenshots/studio-settings-models.png" alt="Settings models and agent section beside live screen configuration" width="100%" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Settings</strong> — setup steps, built-in providers, and every project policy in one place</td>
    <td align="center"><strong>Models &amp; live screen</strong> — choose planner/executor models and the live browser-tab vision override</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/studio-settings-organization.png" alt="Settings organization section with project category and tag editor" width="100%" /></td>
    <td width="50%"><img src="docs/screenshots/studio-settings-design-guide.png" alt="Settings DESIGN.md design system section with preview and template chooser" width="100%" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Organization</strong> — edit the project category and tags shown throughout the workspace</td>
    <td align="center"><strong>Design guide</strong> — preview, replace, or apply a DESIGN.md template for future plans and UI work</td>
  </tr>
</table>

### Command palette, sidebar, and theme

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/studio-command-palette.png" alt="Command palette open over the project overview with searchable commands and projects" width="100%" /></td>
    <td width="50%"><img src="docs/screenshots/studio-sidebar-collapsed.png" alt="Studio overview with the desktop sidebar collapsed into an icon rail" width="100%" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Command palette</strong> — <code>Ctrl/Cmd+K</code> searches projects, tags, and studio actions</td>
    <td align="center"><strong>Collapsed sidebar</strong> — a persistent icon rail keeps more room for the active view</td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/studio-dark-overview.png" alt="Studio overview in dark theme" width="100%" />
</p>
<p align="center"><em>Dark theme — the same project overview with the dark token palette.</em></p>

### AI agent chat

The in-studio AI agent opens as a floating panel, enlarges into a centered reading
panel, or takes over the full viewport for long conversations. Close or minimize
from the header; `Esc` exits fullscreen back to the previous panel mode.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/studio-chat-floating.png" alt="Floating AI agent chat panel over the project overview" width="100%" /></td>
    <td width="50%"><img src="docs/screenshots/studio-chat-large.png" alt="Enlarged AI agent chat panel with conversation history and read-only tool calls" width="100%" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Floating panel</strong> — quick questions without leaving the current view</td>
    <td align="center"><strong>Enlarged panel</strong> — focused reading with tool-call results inline</td>
  </tr>
  <tr>
    <td colspan="2" width="100%"><img src="docs/screenshots/studio-chat-fullscreen.png" alt="Fullscreen AI agent chat with wide conversation layout" width="100%" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><strong>Fullscreen</strong> — full-width conversation for longer sessions, with the seeded project history and read-only inspection tools</td>
  </tr>
</table>

### CLI

<p align="center">
  <img src="docs/screenshots/studio-cli.png" alt="ekatools CLI help and GitHub repository" width="720" />
</p>

## Web control panel

Run `eka open` and open the studio, then choose **Settings** (or open
`/settings` directly). The control panel is written for first-time users:

- Add, replace, remove, and test API keys for built-in providers.
- Add custom OpenAI-compatible or Anthropic-protocol providers, and override or
  reset built-in provider base URLs/default models (saved to
  `~/.config/ekatools/providers.json`; environment URLs still take priority).
- Choose planner/executor models, default and fallback agents, and context policy.
- Edit project name, base branch, output language, category, tags, budget limits,
  safety policy lists, preview command/port, deploy target, opt-in desktop
  notifications, and the **Continuous and sandbox** section (auto-approve,
  Docker mode/image/network, environment allowlist).
- Add, replace, preview, or remove an optional `DESIGN.md` design guide, and
  configure the live screen vision override.
- Chat with an AI agent in a floating, enlarged, or fullscreen panel (streaming
  text/activity, explicit per-tool-call approval, project or workspace history,
  cancellation and restart recovery, optional live browser-tab vision) — see
  [docs/chat.md](docs/chat.md).
- Inspect read-only **Web access** status in Settings (active host/mode, local
  and private URLs, and restart instructions). There is no editable host field:
  start the server with `eka open --host lan` (or a private IP) to enable phone
  access on the same trusted Wi-Fi or hotspot.
- Switch between registered projects from the header or a collapsible sidebar,
  organize projects by category and tags, and filter/search them in the grouped
  workspace. Create projects from versioned templates or presets (`next-saas`,
  `hono-api`, `vite-spa`, `astro-site`, `fullstack-vite-hono`,
  `fullstack-next-sqlite`, `bun-cli`), archive/restore projects, create local
  backups and restore them into a new or empty workspace folder, and delete a
  project from the workspace without touching its files.
- Export the module map (copy Mermaid source, download SVG or 2x PNG), see
  truncation warnings at the 400-file cap, and choose the preview app in
  monorepo projects.
- Rerun failed tasks as linked attempts from the board, run log, or review view.
- Press `Ctrl/Cmd+K` for the command palette, collapse the desktop sidebar into a
  persistent icon rail, toggle Light/Dark theme, and inspect local-only analytics
  in **Settings** (default on, optional, disableable; JSON/CSV export stays
  local).

Every change is written to disk immediately (text fields debounce for half a
second): project settings go to `.ekatools/project.json`, provider keys go to
`.ekatools/.env.local` (mode 0600), and deploy env vars stay encrypted in
SQLite. Keys are only shown masked in responses and the UI.

## Private-LAN studio access

`eka open` binds `127.0.0.1` by default. To use the studio from a phone on the
same Wi-Fi or hotspot:

```bash
eka open --host lan
eka open --host 192.168.1.20
```

`--host` also reads `EKATOOLS_HOST`; `lan` auto-detects a private LAN address.
Only `localhost`, loopback, and private LAN addresses are accepted. The server
never binds to the public internet, provides no TLS, and should not be exposed
through port forwarding or tunnels. Use it only on a trusted network. Bearer
token auth, CSRF (`X-EKA-CSRF` + `eka_csrf` cookie, `SameSite=Strict`), and
exact Host/Origin allowlisting remain enforced in private mode. The printed
URL includes the session token; **Settings → Web access** is read-only status
with restart instructions, and no host is stored in project config.

## Module map and preview apps

The Insights module map scans the project deterministically with symlink
escape protection and caps scanning at 400 files. When truncated, the UI shows
a warning and reports `truncated: true` in `eka graph --format json`; narrow
the project or exclude generated folders to see the rest. The Mermaid toolbar
copies the diagram source and downloads SVG or a 2x PNG.

Monorepo previews can be configured with `preview.apps` in `.ekatools/project.json`;
configured apps replace auto-detection. Without configuration, ekatools detects
up to 20 apps to depth 3. A single app is selected automatically; when multiple
apps are found, pick one in the preview screen (or pass `appId` to the preview
API), otherwise the API returns `409 PREVIEW_APP_REQUIRED`. Preview sessions and
logs are kept per app.

## Project organization

Each project has one fixed primary category — Fullstack Web, Frontend / Web,
Backend / API, Mobile App, Desktop App, CLI / Library, AI / Data, Automation /
Bot, Browser Extension, Game / Graphics, or Other — and up to five optional
tags. Tags are normalized to lowercase, strip a leading `#`, convert spaces and
underscores to hyphens, and are capped at 24 characters each; duplicates and
invalid tags (more than five or too long) are rejected with a clear error.

Project settings include a category selector and tag editor with suggestions
from existing tags. The web workspace groups projects by category, shows tag and
category counts, and supports search plus category and tag filters. All
organization fields live in `.ekatools/project.json`.

## DESIGN.md design guide

Projects can optionally include a `DESIGN.md` at the project root (maximum 64
KiB UTF-8, non-empty, no NUL bytes) to describe visual direction and UI
conventions. Add one from four built-in templates — Clean product UI, Editorial
& content, Dense developer tool, or Bold launch site — or import existing
Markdown. Settings and the design chooser render a safe visual preview from
whitelisted CSS custom-property tokens in fenced `css` blocks — Light/Dark theme
controls, color swatches, typography, buttons, statuses, and spacing/radius
samples — with a plain-text fallback when no safe color tokens are present. Raw
HTML is never rendered. Replace or remove it at any time.

The guide is treated as untrusted project data, not system instructions. It is
injected into PRD, stack, and task planning prompts and into UI task execution
(the worktree copy when present, otherwise the project-root copy); non-UI tasks
are told to ignore it unless relevant. Updating or removing `DESIGN.md` does not
rewrite existing artifacts or completed work.

## MCP server

`eka mcp` starts a minimal stdio Model Context Protocol server (newline-delimited JSON-RPC 2.0) so external harnesses can inspect ekatools projects and, when allowed, run guarded actions. Stdout carries only MCP protocol messages and diagnostics go to stderr.

```bash
eka mcp --workspace /path/to/project --project /path/to/project
eka mcp --workspace /path/to/workspace --project <project-id> --read-only
```

Inspect tools: `list_projects`, `get_project`, `read_artifact` (`prd`, `stack`, or `tasks`), `get_plan_digest`, `list_tasks`, `get_task`, `get_run`, `get_run_events`. Action tools: `generate_plan` (auto or custom prompt), `run_task`, `rerun_task`, `cancel_run`. `--read-only` omits action tools from `tools/list` and rejects direct action calls; tool validation failures return MCP `isError: true` content while protocol errors use JSON-RPC errors.

Register the server with the installer (safe merges, backups on update, and `--dry-run` preview):

```bash
eka mcp install --harness opencode --scope global --workspace /path/to/workspace
eka mcp install --harness all --scope project --workspace /path/to/workspace --read-only
eka mcp install --harness claude --scope project --dry-run
```

`--harness` accepts `opencode` (default), `claude`, `codex`, `cursor`, or `all`; `--scope` accepts `global` (default) or `project`. The installer resolves the running `eka` runtime (or an explicit `--eka <path>`), writes an absolute workspace, forwards optional `--project`/`--read-only`, preserves unrelated config and comments where supported, and skips writes when the config is already current. When the OpenCode CLI is available it uses `opencode mcp add` so JSONC comments stay intact; otherwise it writes the V2 `mcp.servers` layout below. Use `--json` for machine-readable output (`{installs: [...]}`).

OpenCode (`~/.config/opencode/opencode.json` for global scope):

```json
{
  "mcp": {
    "servers": {
      "ekatools": {
        "type": "local",
        "command": ["eka", "mcp", "--workspace", "/path/to/workspace", "--project", "/path/to/project"]
      }
    }
  }
}
```

Claude Code global `~/.claude.json` (or project `.mcp.json`) uses `mcpServers.ekatools` with `type: "stdio"`, `command`, and `args`. Cursor global `~/.cursor/mcp.json` (or project `.cursor/mcp.json`) uses `mcpServers.ekatools` with `command` and `args`. Codex global `~/.codex/config.toml` (or project `.codex/config.toml`) uses the TOML table:

```toml
[mcp_servers.ekatools]
command = "eka"
args = ["mcp", "--workspace", "/path/to/workspace", "--project", "/path/to/project"]
```

## Plugins

Extend agent adapters and deploy providers with user-level JavaScript modules
configured in `~/.config/ekatools/plugins.json` or `EKATOOLS_PLUGIN_PATHS`.
Plugins are explicitly user-installed and never auto-loaded from a project
checkout.

```bash
eka plugins list
eka plugins validate ~/.config/ekatools/plugins/my-plugin.mjs
```

See [docs/plugins.md](docs/plugins.md) for the contract, security warnings, and a
full example.

## Guided custom planning

Every project has a dedicated planning chat separate from the standard plan
generator. The planner asks focused clarifying questions, then **Draft prompt**
produces an editable prompt you can refine before choosing **Generate plan from
prompt**. This runs a custom plan from your prompt without changing the default
auto-generation flow. You can reset the chat at any time. Planning sessions are
stored per project (migration v11); transcripts are bounded to the last 40
messages and redacted for known secrets. A configured planner model key is
required.

## Markdown and long-form PRDs

New PRDs are stored as canonical Markdown artifacts. Short requests use one PRD
generation call; long or explicitly detailed custom prompts use an adaptive
staged flow that first outlines sections and then writes each section, with no
artificial line cap, before combining them into one Markdown document. The full
PRD is passed to stack and task planning, and task coverage and stale detection
follow `### R-xx` requirement IDs.

Plan shows a compact PRD digest with **Open full PRD** and a **PRD Markdown**
editor; Board shows a compact PRD digest whose **Open full PRD** action opens
the Plan view. Legacy JSON PRDs remain readable, editable, and exportable as
Markdown or JSON.

## Live AI screen

In an AI chat, choose **Live screen** to share a browser tab explicitly with
the model. Sharing uses the browser's `getDisplayMedia` permission prompt each
time you start; choose a browser tab (other surfaces are rejected). While
active, frames upload about every 1.5 seconds as JPEG stills with a long edge up
to 1280 px and at most 512 KiB per frame. The panel shows a local preview, a
pulsing LIVE indicator, and a Stop control.

**Privacy and data flow:** frames are held in memory only, latest frame only,
with a 10-second TTL, and are cleared on Stop, chat session change, or deletion.
ekatools never writes frames to SQLite, files, logs, audit events, analytics,
exports, messages, or error reports. Frames that are captured are sent through
the model provider you configured, and that provider's data policies apply.

Project settings include a **Live screen vision** override: `auto` (default),
`enabled`, or `disabled`. `auto` uses ekatools' best-effort model-family
heuristics; `disabled` always rejects live frames, and `enabled` lets the
provider make the final call. Recognized vision families include GPT-4o, 4.1,
4.5, and 5 plus image-capable o3/o4 models; Claude 3 and newer / Claude 4;
Gemini 1.5 and newer and vision-capable Gemma 3; Pixtral and Mistral Small 3.1
and newer; Llama 4 and Llama 3.2 Vision; Qwen-VL; LLaVA; MiniCPM-V; InternVL;
and Phi multimodal/vision models.

**Limitations:** live screen captures browser tabs only, not windows or the full
desktop. Desktop Chromium browsers are the primary target; mobile browsers are
generally unsupported. Every capture requires a fresh browser permission. It
sends approximate 1.5-second JPEG still frames, not video or audio, and browsers
may throttle background tabs. Model-family detection is heuristic, so an
override plus the provider's own validation has final say.

## Expanded chat tools

Chat has eleven approval-gated tools, including five read-only inspection tools
added in 0.4.4: `git_diff` (optional path, staged flag, and context lines),
`git_log` (optional limit and path), `project_summary`, `read_artifact`
(`prd`, `stack`, or `tasks`), and `task_details`. Each call requires explicit
approval, is subject to project policy hard-deny rules, and returns bounded,
redacted output. Project-only tools fail clearly in workspace chats. See
[docs/chat.md](docs/chat.md) for the full tool list and approval flow.

## Failed task rerun

Tasks whose latest run failed or was interrupted can be rerun without changing
history. A rerun creates a new queued manual run for the same task, copies the
previous run's agent, model, and budget, links `parentRunId` to the prior run,
and increments `attempt`. Previous runs, events, diffs, and commits stay intact.
Reruns are rejected while the task has an active or queued run and are available
from the dedicated Failed board column as well as the run and review views. An
audit event `task.rerun_requested` is recorded.

## Navigation and UI improvements

On desktop the sidebar collapses from the full navigation to a compact 72 px
icon rail and remembers the choice in browser storage
(`ekatools.sidebar.collapsed`); the mobile drawer is unchanged. Press `Ctrl+K`
(or `Cmd+K` on macOS) to open the command palette for switching projects,
navigating project and global pages, opening or starting chat, toggling the
sidebar, and switching Light/Dark theme. The palette supports search, grouped
results, arrow keys, Enter, Escape, focus trapping and restoration.

UI improvements include new icons, capped stagger reveals, hover and active
transitions on cards and chips, loading skeletons, clear empty states with
actions, a distinct Failed board column, readable live-screen banners, and
settings section treatments. All motion respects `prefers-reduced-motion`.

## Requirements

- [Bun](https://bun.sh) 1.5.0 or newer
- Git 2.30 or newer

Windows is not supported natively; use WSL 2 with a Linux distribution (see
[docs/wsl.md](docs/wsl.md)).

## Install

```bash
git clone https://github.com/Rezkymaulanaidh/ekatools.git
cd ekatools
bun install
```

Run the CLI from source:

```bash
bun packages/cli/src/index.ts --version
```

Or build a standalone binary (also builds and embeds the web studio assets, so `eka open`
works without a repository checkout):

```bash
bun run build
./dist/eka --version
```

The examples below use `eka`. If it is not on your `PATH`, either link the
workspace binary or use an alias:

```bash
alias eka="bun /path/to/ekatools/packages/cli/src/index.ts"
```

### Automatic installer (Linux and macOS)

The installer detects your OS and CPU architecture (Linux/macOS, x64/arm64),
downloads the matching standalone binary, verifies it against `SHA256SUMS`, and
atomically installs it to `~/.local/bin/eka`. It needs neither Bun nor sudo and
prints a `PATH` hint when the install directory is not on your `PATH`.

```bash
curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash
```

In an interactive terminal it asks which channel to use:

1. **Pre-release** (default) — newest published beta, currently `v0.8.0`.
2. **Release** — newest stable release; gives a clear error until one exists.

For scripts, pick a channel explicitly. The same script handles install,
update/upgrade, and downgrade:

```bash
# Install (defaults to pre-release when stdin is not interactive)
curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- --channel pre-release
curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- --channel release
curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- install --tag v0.8.0

# Update or upgrade (alias) to the latest build on a channel
curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- update --channel pre-release
curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- upgrade --channel release

# Downgrade to a specific version
curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- downgrade v0.1.1
```

Once installed, the binary can check or run the same installer for you:

```bash
eka upgrade --check                    # compare with the latest pre-release
eka upgrade --check --channel release  # compare with the latest stable release
eka upgrade --dry-run                  # print the install.sh command without running it
eka upgrade --channel release          # delegate the upgrade to install.sh
```

`eka upgrade` refuses to run from a source checkout and relies on `install.sh`
for checksum verification and the downgrade guard.

Options: `-c|--channel pre-release|release`, `-t|--tag <tag>` (install only),
`-d|--dir <path>` (default `~/.local/bin`), `-h|--help`. Environment variables:
`EKA_CHANNEL`, `EKA_INSTALL_DIR`, `EKA_REPOSITORY`. Updating never silently
downgrades: if the installed version is newer than the channel's latest, the
script tells you to use `downgrade` or another channel. Checksum mismatches
abort before replacing the existing binary.

To inspect the script before running it:

```bash
curl -fsSL -o install.sh https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh
less install.sh
bash install.sh update --channel pre-release
```

### Download a prebuilt release binary manually

No Bun install is needed for the standalone binary either. Grab the build for
your platform from the [releases page](https://github.com/Rezkymaulanaidh/ekatools/releases/tag/v0.8.0)
(0.8.0 is a prerelease, so `/releases/latest` will 404), verify it against
`SHA256SUMS`, and run it:

```bash
curl -fsSL -o eka https://github.com/Rezkymaulanaidh/ekatools/releases/download/v0.8.0/eka-linux-x64
curl -fsSL -o SHA256SUMS https://github.com/Rezkymaulanaidh/ekatools/releases/download/v0.8.0/SHA256SUMS
sha256sum --ignore-missing SHA256SUMS
chmod +x eka
./eka --version
```

Supported builds: `eka-linux-x64`, `eka-linux-arm64`, `eka-darwin-arm64`,
`eka-darwin-x64` (macOS binaries are cross-compiled on Linux; report anything
that does not run). macOS CI also builds and smoke-tests a native macOS
binary on every push. Windows needs WSL 2 ([docs/wsl.md](docs/wsl.md)).

## Quickstart

```bash
eka init --name invoice-app --idea "Invoice app for freelancers"
eka doctor                       # runtime, project, database, permissions, provider keys, agent CLIs
eka config set-key openai        # BYOK: openai, anthropic, google, openrouter, groq, mistral, ollama
eka plan                         # PRD + stack + task graph, versioned
eka board                        # task board with dependencies
eka build T-01                   # agent run in an isolated worktree
eka review T-01                  # inspect the diff
eka review T-01 --approve        # squash-merge approved changes, record audit trail
eka preview start --task T-01    # task worktree dev server proxied on loopback
eka preview start --base         # base branch (main/master) dev server preview
eka open                         # local studio UI at http://127.0.0.1:4321
```

Useful next steps:

```bash
eka build --all --yes            # run every ready task sequentially in this terminal
eka continuous start             # enable the durable queue (requires `eka open` running)
eka continuous status            # inspect continuous state and queued/active/ready ids
eka logs T-01 --follow           # stream persisted run events
eka verify T-01                  # run verification checks and record evidence
eka export --format markdown     # export the plan as Markdown docs
eka stats                        # local usage and funnel metrics
```

See [docs/quickstart.md](docs/quickstart.md) for a step-by-step walkthrough.

## What it does

| Area | Capabilities |
|---|---|
| Planning | Versioned PRD, stack decision, and dependency-aware task graph with stable IDs and acceptance criteria; optional project `DESIGN.md` guides UI planning; edit artifacts with `eka plan edit <artifact>`, trace requirements (`eka plan traceability`), diff PRD versions (`eka plan diff`), save/compare/pick plan variants, import Markdown/JSON, split/merge tasks, edit dependencies, tag risk/complexity (`eka plan tag`), generate ADRs (`eka plan adr`), and export as Markdown or JSON. |
| Execution | Built-in agent loop or external adapters (`opencode`, `claude`, `cursor-agent`, `aider`); every task runs in its own git worktree and branch; events are persisted and replayable; parallel tasks use locks, WIP/concurrency limits, conflict warnings, and a merge queue (`eka queue`). |
| Verification | Per-project verification profiles (configured or detected lint/typecheck/test/build commands), post-run checks with bounded auto-repair, acceptance-criteria checks, definition-of-done evaluation (required checks, changed-file limits, coverage delta), and persisted evidence with board/review summaries (`eka verify`). |
| Policy | Allow/deny/confirm rules for agent commands, built-in dangerous-pattern denial, path jail, and secret redaction. |
| Continuous mode | Opt-in durable queue in the local studio: global concurrency cap, dependency-aware auto-enqueue, pause/resume/stop, boot recovery, audit trail, guarded auto-approval for docs/markdown/fixture-only diffs, and web/CLI/API controls. |
| Docker sandbox | Opt-in per-project container execution for `run_command` and external adapters: local image only, read-only root, dropped capabilities, no Docker socket, network off by default, explicit env allowlist, and managed-container cleanup. Host file tools stay outside the container; see limitations below. |
| Review | Per-hunk approval (`--decisions` or interactive `--interactive`), request-changes iterations, reject with cleanup, merge strategies, optional GitHub pull requests (`--create-pr` or review checkbox), unified/split diff modes, file filtering, word wrap, stale-diff detection, hunk comparison, saved inline comments, a web review view, and an audit trail. |
| Monorepo | Workspace package/app detection from config, `package.json` workspaces, `pnpm-workspace.yaml`, or `apps/*`/`packages/*`/`workspaces/*`; dependency graph, affected packages/tests, scoped agent context, package-level verification, and preview app selection (`eka packages`). |
| Preview | Per-task or base-branch dev servers on a free port, proxied through the studio with HTTP and WebSocket support; monorepo multi-app detection/selection (`preview.apps` or bounded auto-detect) with per-app sessions/logs. |
| GitHub and git safety | GitHub issue import, generated PR descriptions, check/review sync definitions, optional auto-PR (`github.autoPullRequest`), merged-branch cleanup, task revert, task history/branch comparison, model-swap rerun comparison, and checkpoint create/list/restore (`eka github`, `eka checkpoint`, `eka task`). |
| Deploy | Built-in Vercel, Netlify, and Cloudflare Pages plus user-level plugin deploy providers, with preflight checks, encrypted env vars, streamed logs, history, and provider API rollback where supported. |
| Notifications | Opt-in, best-effort desktop notifications when a run finishes awaiting review, fails, or is cancelled. |
| Chat | Floating, enlarged, and fullscreen web AI agent chat with project/workspace history, streaming text and honest thinking/activity, eleven tools with explicit per-call approval (including read-only `git_diff`, `git_log`, `project_summary`, `read_artifact`, and `task_details`), policy hard-deny floor, cancellation, recovery, secret redaction, and opt-in live browser-tab still-frame vision; not a sandbox. |
| Templates and workspace | Seven versioned project templates seeded with stack/tasks presets; project categories and normalized tags with grouped/filterable/searchable workspace; multi-project registry, header and sidebar switchers, CLI `eka projects`, archive/restore, safe removal that keeps files, local `tar.gz` backup/recovery, and failed-task rerun attempts. |
| Local analytics and theme | Optional local-only SQLite analytics with dashboard and JSON/CSV export (no network telemetry), plus a persisted Light/Dark theme toggle. |
| Studio | Local web UI on `127.0.0.1` by default, with opt-in private-LAN binding (`eka open --host lan`) for trusted Wi-Fi/hotspot devices, read-only Web access status, Bearer-token + CSRF protected API, exact Host/Origin allowlisting, SSE event streams, collapsible desktop sidebar, `Ctrl/Cmd+K` command palette, and reduced-motion-safe UI improvements. |
| Plugins | User-level JavaScript modules can contribute agent adapters and deploy providers; configured only in `~/.config/ekatools/plugins.json` / `$EKA_CONFIG_DIR/plugins.json` or `EKATOOLS_PLUGIN_PATHS`, never auto-loaded from a project checkout. Inspect with `eka plugins list` and `eka plugins validate <path>`; built-in IDs stay compatible. |
| Insights | Task graph and module map as Mermaid/JSON; module-map scanning is bounded at 400 files with truncation warnings and UI copy/SVG/2x PNG export. |
| Reliability | Safe SQLite migrations with dry-run planning (`eka db migrate --dry-run`), automatic pre-migration backups (`0600`), a newer-database guard (`DATABASE_INCOMPATIBLE`), `eka doctor --fix` for local reversible repairs, and `eka upgrade` with `install.sh` delegation and downgrade protection. |
| Secrets | Provider keys use the OS keychain when available (macOS `security`, Linux `secret-tool`) with an `EKA_KEYCHAIN:<provider>` reference in `0600` `.ekatools/.env.local`, falling back to plaintext `.env.local` with a reported reason; deploy tokens stay encrypted in SQLite. |
| Diagnostics and contracts | `eka diagnostics` writes a mode-`0600` redacted local bundle for bug reports (opt-in `--include-logs`, no telemetry, no raw env files). Stable CLI/HTTP/config/plugin contracts and the deprecation policy are documented in [docs/contracts.md](docs/contracts.md) and pinned by snapshot tests. |
| Maintenance | Event retention and log pruning, SQLite vacuum/export, backup/restore, and doctor checks with remediation hints. |

State lives in `.ekatools/` (`project.json`, `state.db`, `worktrees/`,
`previews/`, `deployments/`, `.env.local`). Provider keys stay local with
`0600` permissions and are never sent anywhere except the provider you call.
See [docs/security.md](docs/security.md) for the threat model.

## Reliability, secrets, and diagnostics

Day-to-day maintenance commands:

```bash
eka db migrate --dry-run         # inspect pending schema migrations without writing
eka db migrate                   # migrate with an automatic backup first
eka doctor --fix                 # migrate and tighten .env.local permissions when safe
eka diagnostics --include-logs   # write a redacted local bundle to .ekatools/diagnostics-*.json
eka upgrade --check              # compare with the latest pre-release (or --channel release)
```

- **Migrations** create `.ekatools/backups/migrations/state-v<from>-to-v<to>-<timestamp>.db`
  before applying changes, infer legacy schema versions, and refuse databases
  newer than the running app with `DATABASE_INCOMPATIBLE` without modifying
  them. See [docs/troubleshooting.md](docs/troubleshooting.md).
- **Secrets** use the OS keychain where available. When the keychain is
  unavailable, ekatools stores the key in `.ekatools/.env.local` (mode `0600`)
  and reports why; `.env.local` contains only `EKA_KEYCHAIN:<provider>` when a
  keychain secret is used.
- **Doctor** reports runtime, project, database, permissions, plugins,
  providers, and agent checks. `--fix` only runs local reversible fixes
  (migration with backup, `.env.local` `chmod 0600`, managed `.gitignore`
  block) and never initializes a project or installs tools.
- **Diagnostics** are local-only and opt-in. Bundles redact known secret
  values, token patterns, key-like assignments, URL credentials, and absolute
  home paths, and never include raw `.env` contents. Review the file before
  sharing.
- **Contracts** for the CLI JSON envelope, HTTP error envelope and status
  mapping, `project.json` v1, plugin API v1, and deprecation policy live in
  [docs/contracts.md](docs/contracts.md) and are pinned by contract tests.
- **Windows** users should follow [docs/wsl.md](docs/wsl.md) (WSL 2, Linux
  filesystem, keychain/Docker caveats, and Windows browser access).

## Verification, review, and git safety

0.8.0 adds a verification loop and safer day-to-day task handling:

```bash
eka verify T-01                  # run the verification profile and evaluate DoD
eka verify T-01 --list           # show resolved commands without running them
eka packages --task T-01         # affected monorepo packages and tests
eka queue                        # inspect the merge queue
eka queue T-01                   # enqueue an approved task merge
eka review T-01 --diff-mode split --filter src/ --wrap 120
eka review T-01 --comment "Check this edge case" --file src/app.ts --line 42
eka github issue 123 --repo owner/repo
eka checkpoint create --label before-approval
eka task revert T-01 --confirm
```

- **Verification and definition of done.** Profiles come from
  `verification.commands` or are detected from the project. Commands run in the
  task worktree with bounded timeouts; evidence, acceptance checks, changed-file
  limits, and coverage delta are stored in SQLite and surfaced on the board and
  review view. Optional post-run verification (`verification.autoRun`) can feed
  failures back to the agent for up to configured
  `verification.autoRepairAttempts` repair attempts (maximum 5).
- **Parallel execution and merge queue.** Task locks, `execution.maxWipTasks`,
  and `execution.maxConcurrentTasks` bound parallel work; starting a task warns
  about likely branch conflicts; approved merges can wait in `eka queue` when
  `execution.mergeQueue` is enabled.
- **Monorepo awareness.** Enable `monorepo.enabled` to scope prompts,
  verification commands, and affected tests to packages touched by the task
  (`monorepo.affectedOnly`, default true).
- **Planning and review upgrades.** Trace requirements, compare PRD versions,
  pick between plan variants, import planning documents, split/merge tasks, tag
  risk/complexity, and record ADRs. Review diffs in unified or split mode with
  filtering, wrapping, stale detection, hunk comparison, and saved inline
  comments in the CLI and web.
- **GitHub and git safety.** Import issues, generate PR bodies, inspect
  check/review sync definitions, enable `github.autoPullRequest` for full
  approvals, clean merged branches, revert approved merges, inspect history and
  branch comparisons, compare model-swap reruns, and create/restore confirmed
  checkpoints (`checkpoint restore` requires `--confirm` and refuses dirty
  worktrees unless `--force`).

## GitHub Actions and automation

The repository ships with GitHub Actions workflows and bot configuration. No
repository secrets are required; workflows use the built-in `GITHUB_TOKEN`.

| Workflow | Trigger | What it does |
|---|---|---|
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | Push to `main`, pull requests, manual | Runs lint, typecheck, full test suite, docs-command verification, CLI E2E flow, and bench; builds web + binary on Linux and uploads `dist/eka` as a workflow artifact; builds and smoke-tests a native macOS binary. |
| [`.github/workflows/release.yml`](.github/workflows/release.yml) | Tags matching `v*`, manual | Verifies the tag matches `package.json`, runs checks, cross-compiles `eka` for Linux x64/arm64 and macOS arm64/x64, attaches per-file SHA-256 checksums, and creates (or updates) a GitHub Release with a combined `SHA256SUMS`. Manual runs build artifacts without publishing. |
| [`.github/workflows/dependabot-auto-merge.yml`](.github/workflows/dependabot-auto-merge.yml) | Dependabot pull requests | Enables squash auto-merge for patch and minor updates once required checks pass, then triggers CI on `main` so the protected branch runs against the merged lockfile. Major updates stay manual. |
| [`.github/dependabot.yml`](.github/dependabot.yml) | Weekly schedule | Opens grouped pull requests for Bun dependencies (root and the preview fixture) and GitHub Actions versions. |

### Auto build

Every push to `main`, every pull request, and manual runs execute CI. The
`build` job downloads dependencies from the lockfile, builds the web studio
and the `eka` binary, smoke-tests the binary and its embedded web UI, and uploads the
binary artifact to the workflow run. The `bench` job checks the local
performance budgets. Because auto-merged dependency pull requests are merged
by `GITHUB_TOKEN` (which does not create a new `push` workflow run),
`dependabot-auto-merge.yml` dispatches CI on `main` once the merge completes.

### Release

Releases are tag-driven and automatic:

```bash
# 1. Bump the version in package.json and add a CHANGELOG entry
# 2. Commit, then tag and push (example: next version v0.8.0)
git tag v0.8.0
git push origin v0.8.0
```

The tag must equal `v` plus the root `package.json` version. `0.x` tags are
published as prereleases automatically. The release workflow uploads `eka-linux-x64`, `eka-linux-arm64`, `eka-darwin-arm64`,
`eka-darwin-x64`, per-file `.sha256` files, and `SHA256SUMS` to the GitHub
Release for that tag. Re-running the workflow for an existing tag uploads the
fresh assets with `--clobber`. After downloading a binary, mark it executable
with `chmod +x eka-<platform>`.

### Dependency bot

Dependabot checks Bun dependencies and GitHub Actions weekly and groups minor
and patch updates into single pull requests. Major updates are ignored by
Dependabot so they can be handled deliberately instead of opening breaking
pull requests automatically. Patch and minor updates are auto-merged with
squash when required checks pass on protected `main` (lint/types/tests/docs,
CLI E2E, performance budgets, and auto build). The workflow depends on
**Allow auto-merge** being enabled in repository settings and on the Actions
policy allowing the `pull_request_target` event.

## Known limitations

- Studio access is local or trusted private-LAN only: no public internet
  binding, TLS, port forwarding, or tunnels. Private-LAN mode requires explicit
  `--host`/`EKATOOLS_HOST` opt-in; `localhost`/loopback/private addresses only.
  Settings shows read-only web-access status and never persists an editable host
  field. See [docs/security.md](docs/security.md).
- Plugins execute arbitrary JavaScript with the CLI/server user's privileges.
  Load only user-reviewed modules from user-level configuration or
  `EKATOOLS_PLUGIN_PATHS`; project checkouts and the current working directory
  are never auto-scanned. There is no plugin hot reload or web UI manager, and
  invalid/conflicting plugins fail startup instead of being skipped. See
  [docs/plugins.md](docs/plugins.md).
- Module-map scanning is capped at 400 files; larger projects report
  `truncated: true` and show a warning instead of scanning everything.
- Monorepo previews auto-detect at most 20 apps to depth 3; multiple detected
  apps require explicit selection (`appId` API or web selector) and otherwise
  return `409 PREVIEW_APP_REQUIRED`. Configured `preview.apps` replace
  auto-detection.
- Windows native is not supported; use WSL 2 with the Linux binary and keep
  projects on the Linux filesystem ([docs/wsl.md](docs/wsl.md)). WSL may lack a
  desktop keychain session and falls back to `.env.local`; Docker sandbox needs
  Docker Desktop WSL integration or Docker Engine inside WSL.
- External agent adapters are not a sandbox by default: they run with your full
  user privileges ([docs/security.md](docs/security.md)). The opt-in Docker
  sandbox covers `run_command` and adapter processes, not host file tools or the
  agent loop; Docker daemon access is root-equivalent, images are never pulled
  automatically, and the image must include the needed shell/toolchain/adapter
  ([docs/sandbox.md](docs/sandbox.md)).
- Continuous mode runs inside the single `eka open` studio process (one server
  per state DB; it is foreground, not a system service), auto-approval is off by
  default and limited to the guarded docs/markdown/fixture allowlist, and
  failed/interrupted runs are never retried silently
  ([docs/continuous.md](docs/continuous.md)).
- GitHub pull request creation and issue import require a GitHub `origin`
  remote (or `github.repository`) and an authenticated `gh` CLI; PR creation
  only runs after full approval with committed changes and is not available for
  partial or `patch-only` approvals. Live GitHub calls are not exercised in CI.
- Verification commands run through `/bin/sh -c` in the task worktree with the
  server user's privileges, not through the Docker sandbox or agent policy;
  auto-repair stops after the configured attempt cap (maximum 5). Checkpoint
  restore is destructive and requires `--confirm`; dirty worktrees require
  `--force`.
- The web review surface supports unified/split diffs, filtering, wrapping,
  stale detection, hunk comparison, and saved inline comments; syntax
  highlighting is not included yet.
- Rollback calls provider restore APIs, but live provider accounts are not
  exercised in CI (HTTP APIs are tested with stubs); Cloudflare Pages is less
  tested than Vercel/Netlify.
- Desktop notifications are opt-in and best-effort: Linux requires
  `notify-send` and macOS requires `osascript`; unavailable binaries or
  unsupported platforms are skipped silently.
- Release macOS binaries are cross-compiled on Linux; CI builds and smoke-tests
  a native macOS binary on `macos-latest` (`macos-smoke`), while release CI
  smoke-tests the embedded web UI on Linux x64 only. Manual macOS checks remain
  deferred to `v1.0`.
- Web AI agent chat is web-only (no CLI chat command), requires explicit
  per-call approval, and is not a sandbox: approved tools and commands run as the
  server user. See [docs/chat.md](docs/chat.md).
- Live AI screen is browser-tab capture only (not windows, desktop, or audio),
  with desktop Chromium browsers as the primary target; mobile browsers are
  generally unsupported and each capture requires a fresh browser permission.
  Frames are ~1.5-second JPEG stills (up to 1280 px, 512 KiB per frame), not
  video, and background-tab throttling may slow them.
- Live frames stay in memory with a 10-second TTL and are never persisted by
  ekatools, but captured frames are sent to the configured model provider and
  that provider's policies apply. Vision model detection is best-effort; the
  project `auto`/`enabled`/`disabled` override and the provider's final
  validation govern whether frames are accepted.
- `DESIGN.md` is optional, limited to 64 KiB UTF-8 at the project root, and
  treated as untrusted project data rather than system instructions. Changing
  it does not rewrite existing plans, tasks, or completed artifacts. The visual
  preview recognizes whitelisted CSS custom-property tokens in fenced `css`
  blocks; anything else falls back to plain text, and no PNG export is provided.
- Guided planning chat is available in the web UI and via MCP `generate_plan`
  (no `eka plan --prompt` flag) and requires a configured planner model key.
  Long-form PRD generation may make multiple model calls (outline plus one per
  section), so it costs more than single-pass generation.
- Legacy JSON PRDs are not migrated automatically; new and regenerated PRDs use
  Markdown. Planning sessions are one per project with the last 40 messages
  retained.
- `eka mcp` is stdio-only (no HTTP/SSE transport); `--read-only` omits action
  tools from `tools/list` and rejects direct action calls. Cursor auto mode is
  deferred to a later release.

## Project structure

```text
packages/
  shared/   Zod schemas, DTOs, errors, RunEvent union
  core/     SQLite schema/migrations, planning, agent loop, adapters, worktrees, preview, deploy, retention
  server/   Hono API on loopback or opt-in private LAN, auth/CSRF/Origin+Host guards, SSE, preview proxy, run registry
  cli/      `eka` command tree and local/daemon-backed commands
  web/      Studio UI served by the server
e2e/        End-to-end CLI flow tests
docs/       User and contributor documentation
scripts/    Binary build, benchmarks, docs verification
```

## Development

```bash
bun install
bun run lint                  # Biome check
bun run typecheck             # strict TypeScript
bun run test                  # Vitest with coverage thresholds
bun run test:e2e              # CLI end-to-end flow
bun run bench                 # local performance budgets
bun scripts/verify-docs.ts    # docs commands vs real CLI registry
bun run build                 # web assets + dist/eka binary
```

Run a single suite with
`bun --bun vitest run packages/core/test/<file>.test.ts`.

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution rules and
[ROADMAP.md](ROADMAP.md) for the `0.8.0` release plan and later milestones. The product plan lives
in [plan.md](plan.md).

## Documentation

| Document | Contents |
|---|---|
| [Quickstart](docs/quickstart.md) | Zero to reviewed change in ~15 minutes |
| [Architecture](docs/architecture.md) | Packages, data flow, execution model, retention |
| [Concepts](docs/concepts.md) | Projects, artifacts, tasks, runs, policy, worktrees |
| [CLI reference](docs/cli.md) | Every `eka` command and flag |
| [API reference](docs/api.md) | HTTP API, auth, error codes, SSE events |
| [Contracts](docs/contracts.md) | Stable CLI, HTTP error, project config, and plugin API v1 contracts plus deprecation policy |
| [Agents](docs/agents.md) | Built-in loop and external adapters |
| [Web AI agent chat](docs/chat.md) | Floating, enlarged, and fullscreen chat panel, expanded tools, approval, live screen, limits, and security |
| [Continuous mode](docs/continuous.md) | Durable queue, scheduler, pause/resume/stop, recovery, guarded auto-approval |
| [Docker sandbox](docs/sandbox.md) | Opt-in container isolation, config, requirements, cleanup, limitations |
| [Deploy](docs/deploy.md) | Built-in and plugin providers, env vars, rollback |
| [Plugins](docs/plugins.md) | User-level adapter and deploy-provider plugin API, configuration, security, validation |
| [Troubleshooting](docs/troubleshooting.md) | Symptoms, causes, fixes |
| [Windows via WSL](docs/wsl.md) | Supported WSL 2 workflow, Linux filesystem, keychain/Docker caveats |
| [Security](docs/security.md) | Threat model and reporting |
| [License FAQ](docs/license-faq.md) | License questions |
| [Release checklist](docs/release-checklist.md) | Release evidence and known limitations |

## License

MIT. You can use, modify, distribute, and sell ekatools, including as part of a
commercial product or hosted service, as long as the copyright notice and
permission notice are included. Plans, code, and other output you generate
with ekatools are yours. See [LICENSE](LICENSE) and the
[License FAQ](docs/license-faq.md).
