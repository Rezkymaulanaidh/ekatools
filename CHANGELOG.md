# Changelog

All notable changes to ekatools are documented here. Versions follow semver;
`0.x` releases may break with notice.

## 0.8.0 — 2027-01-01 (release preparation; prerelease)

No new runtime dependencies. Verification-flow release: project verification
profiles with post-run checks and bounded auto-repair, definition-of-done and
acceptance evidence, parallel execution locks/WIP controls and a merge queue,
monorepo affected-package awareness, planning and review upgrades, GitHub
helpers, git safety tools, and checkpoints.

### Added

- **Schema and project config.** Migration 13 adds `verification_runs`,
  `verification_evidence`, `task_checks`, `review_comments`, `task_locks`,
  `merge_queue`, `checkpoints`, `plan_variants`, and `adrs`, plus task
  `risk`/`complexity` tags. New optional/defaulted `schemaVersion: 1` config
  blocks cover `verification`, `definitionOfDone`, `execution`, `monorepo`,
  and `github`; older configs keep parsing with defaults.
- **Verification profiles, DoD, and acceptance checks.** `eka verify <taskId>`
  resolves configured (`verification.commands`) or detected project checks,
  runs them in the task worktree with bounded timeouts, persists evidence and
  output summaries, maps acceptance criteria to `task_checks`, and evaluates
  `definitionOfDone` (required checks, changed-file limits, coverage delta,
  acceptance-criteria requirement). Board and review summaries surface the
  result; `--list` shows resolved commands.
- **Post-run verification and auto-repair.** Completed task runs can run
  verification automatically (`verification.autoRun`), persist the evidence,
  and feed bounded failure summaries back to the agent for up to
  `verification.autoRepairAttempts` attempts (maximum 5), recording audit
  events for each attempt/outcome.
- **Parallel execution, locks, and merge queue.** Runs acquire expiring
  `task_locks`, enforcement covers `execution.maxWipTasks` and scheduler
  `maxConcurrentTasks`, tasks warn about overlapping files before start, and
  approved merges can use `merge_queue` via `eka queue [taskId] [--run]
  [--strategy]` while failed queue items leave the target branch unchanged.
- **Monorepo awareness.** Detect packages from `monorepo.packages`,
  `package.json` workspaces, `pnpm-workspace.yaml`, or bounded `apps/*`,
  `packages/*`, and `workspaces/*` scans; compute workspace dependencies and
  affected packages/tests; scope agent prompt context; run verification per
  affected package; and expose `eka packages [--task <id>|--changed <files>]`.
  Preview selection also accepts `--app`.
- **Planning upgrades.** Requirement traceability (`eka plan traceability`),
  PRD version diff (`eka plan diff`), saved/comparable/selectable plan variants
  (`eka plan variants`, `variant-save`, `variant-compare`, `variant-pick`),
  Markdown/JSON import (`eka plan import`), task split/merge/dependency editing
  (`eka plan split|merge|depends`), risk/complexity tags (`eka plan tag`), and
  ADR generation/listing/status via `eka plan adr[s]`/`adr-status`.
- **Review upgrades.** Unified/split diff rendering, path/glob filtering, word
  wrapping, stale-diff detection, hunk comparison, saved inline review comments
  (`eka review --comments|--comment|--resolve-comment|--delete-comment` and
  `/api/tasks/:id/comments`), stale comment flags when referenced diff lines
  disappear, and an updated web review surface.
- **GitHub workflow and git safety.** `eka github issue|pr-body|sync-definitions`
  adds issue import, generated PR descriptions, check/review sync definitions,
  and optional `github.autoPullRequest` (off by default) on full approval.
  `eka checkpoint create|list|restore` stores/restores git checkpoints with
  explicit confirmation. `eka task clean-branches|revert|history|compare` and
  `eka runs compare` add branch cleanup, confirmed task revert, task history
  and branch comparison, and model-swap rerun comparison including a `{model}`
  override on `POST /api/tasks/:id/rerun`.

### Changed

- Version bumped to `0.8.0`.
- Dependency updates merged via Dependabot PR #13: `@biomejs/biome` 2.6.12,
  `@ai-sdk/anthropic` 4.0.129, `@ai-sdk/google` 4.0.149,
  `@ai-sdk/openai` 4.0.145, `@ai-sdk/openai-compatible` 3.0.112,
  `ai` 7.1.21, `hono` 5.0.6, and `@tanstack/react-query` 5.108.11.
- README, CLI/API/concepts/contracts/architecture/security docs, roadmap, and
  release checklist updated for the verification flow and new commands.
- Existing `schemaVersion: 1` project configs, `0.7.0` data, and prior commands
  remain compatible; migrations stay backup-backed. Manual/live checks remain
  deferred to `v1.0`.

## 0.7.0 — 2026-12-31 (release preparation; prerelease)

No new runtime dependencies. Reliability and trust release: safer database
migrations, OS keychain storage, doctor fixes, redacted diagnostics, upgrade
checks, contract freeze documentation, and cross-OS CI.

### Added

- **Migration safety.** Pending migrations are planned before writing, every
  real migration first creates a `VACUUM INTO` backup under
  `.ekatools/backups/migrations/` (mode `0600`), databases created by a newer
  version fail with `DATABASE_INCOMPATIBLE` plus `details.databaseVersion` /
  `details.supportedVersion`, and legacy schemas are inferred and covered by
  historical migration tests.
- **`eka db migrate [--dry-run]`.** Inspect pending migrations on a disposable
  copy without mutating the real database or WAL sidecars, or apply them with
  backup and report `backupPath`.
- **OS keychain provider keys.** `eka config set-key`, the web settings, and
  deploy secret resolution store provider keys in macOS Keychain (`security`)
  or Linux Secret Service (`secret-tool`) through an injectable backend, with
  graceful `.ekatools/.env.local` (mode `0600`) fallback and an explicit
  fallback reason. `.env.local` keeps only `EKA_KEYCHAIN:<provider>` references
  when the keychain is used; the keychain is disabled under test.
- **`eka doctor` database/permissions checks and safe `--fix`.** Reports schema
  readiness and `.env.local` permissions, migrates with a backup, tightens
  `.env.local` to `0600`, and adds the managed `.ekatools/` `.gitignore` block
  for existing git projects. It never initializes projects or installs tools.
  JSON includes `fixes` when `--fix` ran; human output lists `Applied fixes:`.
- **Redacted diagnostics bundle.** `eka diagnostics [--out <file>]
  [--include-logs] [--json]` writes a local `0600` JSON bundle with version,
  platform, runtime, project/database summaries, doctor checks, and optional
  redacted log tails. It never includes env vars or raw `.env` contents and
  redacts known secrets, tokens, key-like assignments, URL credentials, and
  the absolute home path. Nothing is uploaded.
- **`eka upgrade`.** `eka upgrade --check` compares the installed version with
  the latest GitHub release on `pre-release` (default) or `release`; `eka
  upgrade` delegates to the official `install.sh` after the same check, with
  `--dry-run`, source-checkout refusal, downgrade refusal, and checksum
  verification by the installer. `EKA_CHANNEL` and `EKA_REPOSITORY` override
  the defaults.
- **Contract freeze preparation.** `docs/contracts.md` documents the CLI/JSON
  envelope, HTTP error envelope and status mapping, project config v1,
  plugin API v1 capability boundaries, and deprecation policy, backed by
  snapshot tests in `packages/shared/test/contracts.test.ts`,
  `packages/core/test/plugins/contracts.test.ts`, and
  `packages/cli/test/contracts.test.ts`.
- **Cross-OS CI and WSL docs.** CI adds a native macOS build and
  `scripts/smoke-binary.sh` job; `docs/wsl.md` documents the supported WSL 2
  workflow and limitations.

### Changed

- Version bumped to `0.7.0`.
- README, troubleshooting, security notes, release checklist, and roadmap
  updated for keychain storage, migration safety, doctor fixes, diagnostics,
  upgrades, contracts, and WSL; stale continuous-mode wording now describes
  the single foreground `eka open` studio process.
- Existing `schemaVersion: 1` project configs, JSON envelopes, plugin API v1,
  and upgrade behavior remain compatible. Manual/live checks stay deferred to
  `v1.0`.

## 0.6.0 — 2026-12-30 (release preparation; not published)

No new runtime dependencies. Repairs MCP setup for OpenCode, Claude Code, Codex,
and Cursor; adds opt-in private-LAN studio access; and delivers the 0.6 roadmap
features: module-map export/truncation, monorepo multi-app previews, and a
user-level plugin API for adapters and deploy providers.

### Added

- **MCP installer for real harnesses.** `eka mcp install` configures the
  existing stdio MCP server for `opencode`, `claude`, `codex`, or `cursor`
  (or `--harness all`) in global or project scope. It merges safely into
  existing configuration, creates backups before overwriting, supports
  `--dry-run`, and prefers the `opencode mcp add` CLI when available. OpenCode
  V2 writes `mcp.servers.<name> = { type: "local", command: [...] }`; JSONC
  files without the OpenCode CLI fail safely instead of being rewritten. The
  bare stdio JSON-RPC protocol and all 0.5 MCP tools are unchanged.
- **Opt-in private-LAN studio access.** `eka open --host <host|lan>` (or
  `EKATOOLS_HOST`) can bind to a private LAN IPv4/IPv6 address so a phone on
  the same Wi-Fi or hotspot can use the studio. The default remains loopback;
  public addresses, port forwarding, and TLS are not supported. Exact
  Host/Origin allowlisting applies in private mode while bearer-token, CSRF,
  and SameSite=Strict protections stay in force. Settings shows a read-only
  web-access status with restart instructions and never stores an editable host
  field.
- **Module-map visualization and export.** The Insights module map warns when
  scanning is truncated at the 400-file cap and can copy the Mermaid source or
  download SVG and 2x PNG images. Module scans reject symlink escapes and are
  deterministic.
- **Monorepo multi-app previews.** Configure apps in `project.json`
  `preview.apps` (configured apps replace auto-detection) or let bounded
  auto-detection find up to 20 apps to depth 3. A single app is selected
  automatically; multiple apps require an explicit `appId` (API) or the web app
  selector, otherwise preview start returns `409 PREVIEW_APP_REQUIRED`. Preview
  sessions and logs are keyed per app.
- **User-level plugin API.** Plugins can contribute agent adapters and deploy
  providers through modules loaded only from
  `~/.config/ekatools/plugins.json` (or `$EKA_CONFIG_DIR/plugins.json`) and
  `EKATOOLS_PLUGIN_PATHS`; project checkouts and the current directory are
  never auto-loaded. New `eka plugins list` and `eka plugins validate <path>`
  commands inspect and validate modules; `eka doctor`, deploy commands, server
  routes, and project-config validation use the active registry. Errors surface
  as `PLUGIN_CONFIG_INVALID`, `PLUGIN_LOAD_FAILED`, and `PLUGIN_CONFLICT`.
- **Plugin deploy-provider schema support.** Migration v12 accepts custom
  deploy-provider slugs while preserving all existing deployment rows and
  built-in providers.

### Changed

- Version bumped to `0.6.0`.
- Existing project configs (`schemaVersion: 1`), the graph API/CLI, single-app
  previews, built-in adapter and deploy-provider IDs, and 0.5 MCP tools remain
  compatible.

## 0.5.0 — 2026-12-30

No new runtime dependencies. Adds a visual `DESIGN.md` preview, guided custom
planning chat, Markdown and long-form PRDs with compact board digests, and an
`eka mcp` stdio server for external harnesses.

### Added

- **Visual `DESIGN.md` preview.** Settings and the design chooser render a safe
  visual preview from whitelisted CSS custom-property tokens in fenced `css`
  blocks, including Light/Dark theme controls, color swatches, typography,
  buttons, statuses, and spacing/radius samples. Design guides without tokens
  fall back to a plain-text preview; raw HTML is never rendered.
- **Guided custom planning chat.** Each project has a dedicated planning chat
  where the planner asks focused clarifying questions, drafts an editable plan
  prompt, and generates a custom plan from that prompt separately from the
  standard auto-generated plan. Transcripts are bounded and redacted, planning
  sessions are stored per project (migration v11), and chat routes support
  create/get, messages, draft prompt, and reset.
- **Markdown and long-form PRDs.** New PRDs are canonical Markdown artifacts
  with `### R-xx` requirement headings. Long or explicitly detailed custom
  requests use staged outline-then-section generation with no artificial line
  cap, and the full PRD is passed to stack and task planning. Plan shows a PRD
  digest with `Open full PRD` and Markdown editing; Board shows a compact digest
  linking to Plan. Legacy JSON PRDs remain readable and exportable, and stale
  task detection follows requirement IDs.
- **`eka mcp` stdio server.** A minimal newline-delimited JSON-RPC 2.0 MCP
  server exposes inspection tools (`list_projects`, `get_project`,
  `read_artifact`, `get_plan_digest`, `list_tasks`, `get_task`, `get_run`,
  `get_run_events`) and guarded action tools (`generate_plan`, `run_task`,
  `rerun_task`, `cancel_run`). `--read-only` omits and rejects action tools;
  stdout carries protocol messages only. README documents Cursor, Claude Code,
  Codex, and OpenCode setup.

### Changed

- **UI improvements.** Planning and board views surface compact PRD digests
  with full-document access while preserving the existing palette and visual
  system.
- Version bumped to `0.5.0`.
- Cursor auto mode remains deferred to a later release.

## 0.4.4 — 2026-12-29

No new runtime dependencies. Adds project organization, an optional design
guide, live browser-tab vision for chat, rerunnable failed tasks, expanded chat
inspection tools, and navigation and UI improvements.

### Added

- **Project categories and tags.** Every project has one of 11 fixed categories
  and up to 5 normalized tags. The web workspace groups projects by category and
  supports category, tag, and text filtering plus search.
- **Optional `DESIGN.md` design guide.** Add a project-root design guide from
  four built-in templates or import Markdown, preview it as plain text, replace
  or remove it from settings. Planning injects the guide into PRD, stack, and
  task prompts; UI execution reads it from the worktree or project root.
  Existing artifacts are not rewritten when the guide changes.
- **Live AI screen for browser tabs.** Opt-in browser-tab sharing with explicit
  permission, local preview, pulsing LIVE indicator, and Stop control. Frames are
  in-memory JPEG stills (long edge up to 1280 px, about every 1.5 s, 10 s TTL)
  and are never persisted, logged, audited, or exported by ekatools. Project
  settings include an `auto` / `enabled` / `disabled` vision override.
- **Failed task rerun.** Failed tasks whose latest run failed or was interrupted
  can be rerun as a new linked attempt (`parentRunId` plus incremented
  `attempt`) while preserving prior runs, events, and diffs. The board includes a
  dedicated Failed column and rerun actions in board, run, and review views.
- **Expanded read-only chat tools.** Five new approval-gated tools:
  `git_diff`, `git_log`, `project_summary`, `read_artifact`, and `task_details`.
  They are project-scoped, read-only, bounded, and redacted; project-only tools
  fail clearly in workspace chats.
- **Collapsible sidebar and command palette.** The desktop sidebar collapses to a
  persistent icon rail (`ekatools.sidebar.collapsed`), while the mobile drawer is
  unchanged. `Ctrl/Cmd+K` opens a searchable command palette for projects,
  navigation, chat actions, sidebar toggle, and theme switch.

### Changed

- **UI improvements.** Added icon coverage, restrained loading skeletons, empty
  states with clear actions, staggered card reveals, active chip and card hover
  transitions, a distinct Failed board column, readable live-screen status
  banners, and settings section treatments, with reduced-motion fallbacks.
- Version bumped to `0.4.4`.

## 0.4.3 — 2026-12-28

No new runtime dependencies. Focused on web UI improvements and a clearer AI
chat workspace.

### Changed

- **UI improvements.** Reworked the web studio for a calmer, more legible
  workspace: warm neutral light/dark palettes with an evergreen accent, clearer
  typographic hierarchy, roomier spacing, consistent buttons, inputs, cards,
  tabs, badges, and status treatments, a responsive sidebar with a mobile
  drawer, subtle reveal and hover motion, and reduced-motion support.
- **Polished project views.** Project overview, plan, task board, insights,
  task review and run logs, live preview, deploy, and settings now share the
  same visual system, with cleaner empty states, clearer progress and bar
  charts, and less visual noise.
- Version bumped to `0.4.3`.

### Added

- **Fullscreen and enlarged AI chat.** The chat agent panel can be enlarged to
  a centered panel or opened fullscreen from its header, with labeled tooltip
  controls, Escape to exit fullscreen, body scroll locking, and a launcher that
  only shows while chat is closed.

### Fixed

- Chat messages and tool calls recorded in the same millisecond now keep their
  original insertion order instead of being reordered by random ids.

## 0.4.2 — 2026-12-28

No new runtime dependencies. Adds provider protocol/endpoint controls, project
and chat lifecycle management, local-only analytics, and theming.

### Added

- **Custom provider protocols.** Custom providers can use
  `openai-compatible` (default) or `anthropic`. Anthropic-protocol custom
  providers call `<baseUrl>/messages` with `x-api-key` and
  `anthropic-version` headers instead of OpenAI-compatible `/models`.
- **Editable built-in provider endpoints and models.** Settings can override the
  base URL and default models for built-in providers, persisted in
  `~/.config/ekatools/providers.json` (mode `0600`). Environment variables such
  as `OPENAI_BASE_URL` remain highest priority; reset-to-default and connection
  tests use the effective URL.
- **Project archive, restore, and backups.** Archived projects are hidden from
  the active list while files, chats, and data are kept and restorable. Delete
  removes only the workspace registration; source files stay untouched. Local
  `tar.gz` backups under `<workspace>/.ekatools/backups/` carry a manifest and
  exclude `.git`, `node_modules`, `dist`, `.env.local`, worktrees, previews,
  backups, and export output. Restore validates archive entry names (rejecting
  absolute paths, `..`, and links), requires a new/empty target inside the
  workspace, refuses registered project ids, and records the restored project
  as active.
- **Chat session and message management.** Sessions can be archived, restored,
  deleted, and exported/imported as JSON bundles that preserve messages and tool
  calls while remapping ids. Individual messages can be deleted. Session and
  message deletion use two-click confirmation and are blocked while a turn is
  active (`CONFLICT_CHAT_TURN_ACTIVE`).
- **Local-only analytics.** Optional, enabled by default, stored only in local
  SQLite (`analytics_events`, migration v9). The Settings dashboard shows totals,
  daily activity, and event-type breakdown; events can be exported locally as
  JSON or CSV for evidence/self-diagnosis, cleared, or disabled completely. No
  telemetry or uploads are sent anywhere. Payloads are whitelisted event types
  with bounded scalar fields only (no prompts, paths, keys, or file contents).
- **Light/Dark theme.** Header toggle persists the preference in browser storage
  (`eka_theme`), applies `data-theme` before render, and uses RGB CSS-variable
  palettes for all Tailwind opacity modifiers and status colors.
- **Disabled Custom UI (soon) item** in project navigation.
- **Three project templates:** `fullstack-vite-hono`,
  `fullstack-next-sqlite`, and `bun-cli`, each with runnable local scaffolds,
  schema-valid stack decisions, and 3–4 preset tasks.

### Changed

- Schema migrations v7 (project archive), v8 (chat archive), and v9 (local
  analytics events).
- Version bumped to `0.4.2` and published as a prerelease; documentation and
  release checklist updated.
- Footer copy now says **Local-only analytics** to match the opt-out local
  analytics panel.

### Fixed

- Built-in provider overrides no longer shadow environment variables such as
  `OPENAI_BASE_URL`; environment variables keep highest priority and connection
  tests probe the effective URL.
- Backup restore validates archive entries, target emptiness/location, and
  registered project ids before extraction; dismissing the confirmation dialog
  now aborts the restore.
- Chat archive and deletion actions are guarded while an agent turn is active
  so running sessions cannot be corrupted mid-turn.
- Local analytics kill switch stops new event writes, and payloads remain
  bounded to whitelisted scalar fields without prompts, paths, keys, or file
  contents.

## 0.4.1 — 2026-12-28

Security hardening prerelease addressing all 17 `ai-scan/*` code-scanning
findings reported against `0.4.0`. No runtime dependencies changed.

### Fixed

- **Agent policy:** normalize shell quoting and backslashes before built-in
  deny and confirmation matching, closing quoted-command bypasses such as
  `s'udo'`, `"rm" -rf /`, and `curl ... | 'sh'`. Strict allowlist patterns now
  match whole command names at argument boundaries: `bun install` allows
  `bun install left-pad` but not `bun installer`.
- **Agent path and command tools:** reject dangling symlinks and symlink
  escapes at every path component for file reads and writes; cap streamed
  `run_command` stdout/stderr at 1 MiB; shell-quote `run_tests` filters and
  reject NUL bytes.
- **Agent loop secret redaction:** recursively redact known secrets from tool
  inputs, outputs, observations, file-hint contents, finish summaries,
  persisted tool calls, and dedupe keys.
- **Chat boundaries and secrets:** collect known secrets from the process
  environment, project `.ekatools/.env.local`, and user
  `~/.config/ekatools/.env`; resolve chat file and command-cwd scope with real
  paths so symlinks cannot escape the project.
- **Exports:** redact full PEM private-key blocks through `END` or EOF; reject
  output paths that traverse symlinks outside the project root.
- **Deploy and preview logs:** add streaming secret redaction across chunk
  boundaries for deploy and preview logs, flushing before failure reporting,
  log parsing, URL checks, and process stop.
- **Preview authorization and proxy isolation:** validate auto-detected or
  stored preview commands and `pre`/`post` lifecycle scripts from
  `package.json`, including flags before `run`, and require confirmation for
  dangerous commands. Strip the studio `token` query parameter,
  `eka_session`/`eka_csrf` cookies, and `X-EKA-CSRF` header before forwarding
  HTTP or WebSocket traffic to the preview upstream.
- **Preview iframe isolation:** remove `allow-same-origin` from the preview
  iframe sandbox and set `referrerpolicy="no-referrer"`.
- **Preview SSE stability:** ignore heartbeat enqueues after the event stream
  closes instead of raising an unhandled error.

### Changed

- Version bumped to `0.4.1` and published as a prerelease; documentation
  updated for the security release.

## 0.4.0 — 2026-12-27

### Added

- Persistent continuous mode for the local studio server: a durable run queue
  in SQLite, scheduler ticks that promote ready tasks, enqueue eligible work,
  and dispatch oldest-first under a global concurrency cap (`EKA_MAX_CONCURRENT_RUNS`,
  1–16, default 2). Manual runs enter the same queue with `queueSource: "manual"`.
- Continuous start, pause, resume, and stop controls in the web header/board, the
  API (`GET/POST /api/projects/:id/continuous[/start|pause|resume|stop]`), and
  CLI (`eka continuous status|start|pause|resume|stop`, with `--json`). Stop
  disables continuous mode and cancels queued continuous runs with
  `cancelReason: "continuous_stop"`; active runs and manual queued runs are not
  cancelled. Boot reconciliation marks persisted running runs as `interrupted`
  and their tasks `failed`, while queued runs survive.
- Guarded opt-in auto-approval (`continuous.autoApprove`, off by default): once
  per successful review-ready run, using the normal full squash approval path
  only when every changed path is allowlisted (`docs/**`, `*.md`, test fixture
  directories) and none match hard exclusions (`package.json`, lockfiles,
  `.github/**`/CI config, `.env*`, root YAML). Skipped/failed outcomes stay in
  review and are audited.
- Opt-in per-project Docker sandbox (`sandbox.mode: "docker"`, default `"none"`)
  for `run_command` tool calls and external adapter processes: locally existing
  image only (never auto-pulled), `network` `none` (default) or `bridge`,
  explicit `envAllowlist` names only, read-only container root, dropped
  capabilities, no Docker socket, worktree/git mounts, ephemeral containers with
  cleanup on exit/abort/boot sweep. Missing Docker/daemon/image returns
  `SANDBOX_UNAVAILABLE`; host file tools and model loop stay outside the
  container. See `docs/sandbox.md` for requirements and limitations.
- Continuous and sandbox settings section in the web settings form, queued run
  state/cancel support in the task run view and SSE stream (queued snapshot
  comment then live events), `SANDBOX_UNAVAILABLE`/`SANDBOX_FAILED` errors, and
  durable `queueSource`/`cancelReason` run fields.
- Audit events for continuous start/pause/resume/stop, auto-enqueue, guarded
  auto-approval/skip, queue cancellation, boot reconciliation, and sandbox
  preflight/cleanup failures.
- Documentation for continuous mode (`docs/continuous.md`), Docker sandbox
  (`docs/sandbox.md`), CLI/API/troubleshooting/security/concepts updates, and
  0.4.0 release-checklist evidence.

### Changed

- Run creation is durable and queue-capable (`POST /api/tasks/:id/run` may
  return `queued` or `running`); `CONFLICT_TASK_RUNNING` covers active or queued
  runs, and cancelling a queued run persists a terminal `run.cancelled` event
  without signalling a process.
- Project config schema gains validated `continuous` and `sandbox` sections;
  config updates merge partial nested patches, sync `continuous.autoApprove` to
  the project row, and trigger a scheduler tick. SQLite migration v6 adds queue,
  cancellation, and budget fields plus continuous paused state.
- Existing worktree, chat approval, policy hard-deny floor, single-project
  workspace, and foreground `eka build --all` behavior remain unchanged. Version
  bumped to `0.4.0` and published as a prerelease.

## 0.3.1 — 2026-12-25

### Added

- Floating web AI agent chat panel with draggable/minimizable/resettable
  position, project and workspace session history, streaming text and honest
  thinking/activity display, reconnect snapshots, explicit per-call tool
  approval, and cancellation.
- Streaming LLM/tool loop with sequential tool calls (`read_file`, `list_dir`,
  `search_files`, `write_file`, `edit_file`, `run_command`), immutable validated
  arguments, bounded context/output, secret redaction, and restart recovery.
- Chat persistence (`chat_sessions`, `chat_messages`, `chat_tool_calls`) and
  approval API/SSE routes: sessions list/create/get, messages, per-call
  decision, cancel, and events, with `CONFLICT_CHAT_TURN_ACTIVE` and
  `CONFLICT_CHAT_TOOL_CALL` errors.
- Chat security controls: project policy evaluation for commands, a
  non-overridable built-in deny floor for dangerous commands and secret
  printing, outside-project badges/risk warnings, and project audit events or
  workspace tool-call rows.
- Versioned project templates and presets (`next-saas`, `hono-api`, `vite-spa`,
  `astro-site`) exposed via `eka init --template`, `POST /api/projects`, and the
  web create-project form; validation happens before filesystem writes,
  scaffolding never overwrites existing files, and presets seed stack/tasks
  artifacts and task rows for the new project only.
- Multi-project workspace registry backed by the workspace state DB, with each
  project keeping its own `.ekatools/project.json` and local state DB for
  standalone CLI use; global header project switcher, `eka projects list/add`
  and confirmed `remove`, and **Remove from workspace** after confirmation
  without deleting project files.
- Documentation for chat, templates, multi-project workspace, API/troubleshooting
  updates, and refreshed CLI/roadmap/release-checklist coverage.

### Changed

- Project-scoped server routes, runs, previews, deployments, providers, exports,
  planning/artifact updates, and chat sessions resolve the owning project's root
  path/config in multi-project workspaces while preserving standalone
  single-project behavior.
- `DELETE /api/projects/:id` removes the project from the workspace registry
  only; files and local state stay on disk.
- Version bumped to `0.3.1` and published as a prerelease.

## 0.3.0 — 2026-12-25

### Added

- GitHub pull request creation after full task approval, optionally from the
  approval flow (`createPullRequest`/`pullRequest` on `POST
  /api/tasks/:id/approve`, `eka review <taskId> --approve --create-pr`, or the
  review screen checkbox) or standalone via `POST
  /api/tasks/:id/pull-request`. Pushes the task branch to `origin` and uses the
  authenticated `gh` CLI, reuses an existing open PR, stores PR metadata in
  settings, and records `pull_request.created` in the audit trail. Requires a
  GitHub `origin`, committed changes, full approval (no partial or `patch-only`
  approval), and `gh` on `PATH`; failures leave the task unmerged.
- Opt-in desktop notifications (`notifications.desktop`, default `false`):
  completed runs awaiting review, failed runs, and cancelled runs notify via
  `notify-send` on Linux or `osascript` on macOS. Best-effort only; unsupported
  platforms and missing binaries are skipped silently. Messages are sanitized
  and truncated, with no diffs or secrets.
- Settings section and config API support for `notifications.desktop`.

### Changed

- Rollback now calls provider restore APIs instead of re-deploying: Vercel
  project rollback, Netlify deploy restore, and Cloudflare Pages deployment
  rollback. It requires a ready deployment with a provider id, the provider
  token, and provider target config (`VERCEL_PROJECT_ID`, `NETLIFY_SITE_ID`, or
  `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_PROJECT_NAME`), verifies project
  ownership, holds the deploy lock, propagates provider failures, audits
  `deployment.rolled_back`, and records a new deployment row with `rollback_of`
  instead of deleting history. Secrets are redacted from errors.
- Added rollback error codes (`DEPLOY_INVALID_STATE`,
  `DEPLOY_ROLLBACK_CONFIG_MISSING`, `DEPLOY_ROLLBACK_UNSUPPORTED`,
  `DEPLOY_ROLLBACK_FAILED`) with explicit HTTP statuses.
- Server rollback adapters resolve the deployment's own project instead of
  assuming the default project.

### Fixed

- Pull request creation validates `gh pr list` JSON before parsing, rejects
  malformed output, and fails safely if `gh` exits non-zero.

## 0.2.2 — 2026-12-24

### Added

- Base-branch preview: the studio preview screen now has a working Base branch /
  Task worktree toggle that runs the project's detected dev command from the
  checked-out base branch (`main`/`master`), proxied through the same preview
  server and console capture as task previews.
- `POST /api/projects/:id/preview/start` starts a base-branch preview with the
  same command-confirmation and error handling as task previews; `GET
  /api/previews?taskId=base` lists it. The preview manager now filters lists by
  task id.
- CLI support: `eka preview start --base [--project <projectId>] [--install]`
  starts a preview from the base branch. Without `--project`, the project id is
  read from `.ekatools/project.json`.
- The roadmap and product plan now share one sequence: 0.3 covers PR creation,
  desktop notifications, and real-provider rollback/deploy hardening; templates
  and multi-project support follow in 0.3.x.

### Fixed

- Preview list queries now honor the `taskId` filter, keeping task and base-branch previews isolated.

### Changed

- Documentation covers base-branch previews in the README, CLI docs, concepts,
  API reference, and release checklist.

## 0.2.1 — 2026-12-24

### Added

- Automatic `install.sh` for Linux and macOS: detects OS and CPU architecture,
  prompts for the pre-release or release channel, verifies `SHA256SUMS`, and
  supports install, update/upgrade, and downgrade with explicit versions.

### Fixed

- Standalone release binaries now embed the built web studio (`packages/web/dist`),
  so `eka open` serves the UI from any project without a repository checkout.
  Every release matrix job builds the web assets and compiles through
  `scripts/build-binary.ts`.
- CI and release builds smoke-test the embedded UI by starting `eka open` and
  fetching the served page and JavaScript asset.

## 0.2.0 — 2026-12-24

### Added

- Web control panel at `/settings` and `/p/:projectId/settings`, with plain-language
  onboarding and auto-saving sections for provider keys, custom providers, models
  and agent, project metadata, budget, safety policy, preview, and deploy target.
- Project-scoped config API (`GET/PUT /api/projects/:id/config`) that writes
  `.ekatools/project.json` and syncs the project row.
- Provider key API (`PUT/DELETE /api/providers/:id/key`) that writes/removes keys
  in `.ekatools/.env.local` (mode 0600) and never returns plaintext.
- Custom OpenAI-compatible providers stored in `~/.config/ekatools/providers.json`
  (mode 0600) with CRUD API, model routing, key resolution, connection tests, and
  CLI/doctor/export support.
- Provider list/test routes now accept `?projectId=` and expose label, custom,
  keyRequired, baseUrl, and validatePath metadata.

### Changed

- Provider registry in `packages/core` is dynamic (built-ins plus custom) and
  shared by the CLI, server, router, doctor, and export paths.
- Documentation now covers the control panel, new API endpoints, custom provider
  storage, and 0.2.0 scope.

## 0.1.1 — 2026-12-23

Security and automation release. No product behavior changes.

### Security

- Upgraded the web build from Vite 5.4.21 to Vite 6.4.6, fixing the critical
  `__vite-browser-external` RCE advisory (GHSA-p4f5-76q4-ffq7) and other vite
  advisories. The preview test fixture also runs vite 6.4.6, so its HMR tests
  execute in CI instead of being skipped.

### CI

- Dependabot now also covers the preview fixture (`/test-fixtures/vite-app`)
  with the `bun` ecosystem, fixing the failed `npm_and_yarn` scan; all 28
  Dependabot alerts are resolved.
- Dependabot auto-merge is idempotent and triggers CI on `main` after a merged
  dependency PR, so protected-branch checks run against the updated lockfile.

### Fixed

- Version constants and tests now read from a single `APP_VERSION` source, so
  a release bump no longer breaks the CLI, doctor, or health tests.

## Unreleased

### Changed

- Relicensed ekatools under the MIT License, replacing the custom
  source-available license; all package manifests now declare `MIT`.
- Rewrote `README.md` with requirements, install/build paths, quickstart,
  automation details, project layout, and development commands.
- Aligned the documented Bun requirement to 1.5.0 in the doctor command,
  quickstart, and CLI reference.
- Upgraded the web build from Vite 5.4.21 to Vite 6.4.6 (fixes the critical
  `__vite-browser-external` RCE advisory GHSA-p4f5-76q4-ffq7 and other vite
  advisories); the preview test fixture also moved to vite 6.4.6 so its
  HMR/preview tests run in CI instead of being skipped.
- Documented the actual automation in the release checklist: hosted tag run
  evidence for v0.1.0, release assets, Linux x64 binary install test, and the
  measured coverage floors (lines 90.67%, statements 88.33%, functions 88.71%,
  branches 73.57%).

### CI

- Added an auto-build CI workflow covering lint, typecheck, tests, docs
  verification, CLI E2E, performance budgets, and binary artifact upload.
- Added tag-driven releases that verify the tag against `package.json`,
  cross-compile Linux x64/arm64 and macOS arm64/x64 binaries, upload
  checksums, and create or update the GitHub Release.
- Added Dependabot configuration for Bun and GitHub Actions plus safe
  auto-merge for patch and minor updates.

### Fixed

- GitHub Actions pinned to current majors (`actions/checkout@v7`,
  `actions/upload-artifact@v7`, `actions/download-artifact@v8`,
  `dependabot/fetch-metadata@v3`) and Dependabot ignores semver-major
  dependency updates, so major bumps are handled deliberately.
- Dependabot auto-merge is idempotent and, after a merged dependency pull
  request, re-triggers CI on `main` so protected-branch checks run against the
  updated lockfile; the release job checks out the repository before
  publishing.
- Server shares one SQLite connection with the preview manager and starter, and
  closes it once on shutdown.
- Run routes scope every read/write to the active project, update run and task
  status atomically, synthesize terminal events, and close SSE streams when a
  run ends.
- Event persistence is owned by a single layer (the server registry or the
  CLI), avoiding duplicate inserts; preseeded run rows are upserted.
- Deploy preflight now fails fast on missing tokens, missing CLI binaries,
  missing env vars and concurrent deployments; rollback sends auth.
- Project deletion removes only the registry entry; env var deletion verifies
  project ownership; previews forward `envOptIn`.
- Adapters emit exactly one terminal event and strip more secret environment
  variables from child processes.

### Added

- CLI parity commands: `plan edit`, `build [taskId] --all`, `logs <task|run>`,
  `graph tasks`, `preview status`, `deploy history`, `agents`, `stats`, and
  `db vacuum/export/prune`.
- Retention (§13.4): old run events compact into `runs.summary` (pinned runs
  are kept) and old logs are pruned to 200 MB per project.
- `docs/architecture.md`, `CONTRIBUTING.md`, `ROADMAP.md`, issue templates,
  and an E2E CLI workflow.

## 0.1.0 — 2026-12-22

First beta release. ekatools turns an idea into a versioned plan, executes
tasks with an agent in isolated git worktrees, and walks you through review,
preview, and deploy. All state lives under `.ekatools/` in your project. No
telemetry, no account, no cloud component.

### Added

- **Planning.** `eka init` creates a project and detects your stack; `eka plan`
  generates a PRD, a stack decision, and a dependency-ordered task list from
  one sentence. Every artifact is versioned, editable, and exportable as
  Markdown or JSON (`eka export`). Works with OpenAI, Anthropic, Google,
  OpenRouter, Groq, Mistral, and a local Ollama.
- **Execution.** Each task gets its own git branch and worktree
  (`eka task start`). The built-in agent loop reads, writes, and runs commands
  under a tool policy with budget and step guards; external agents
  (`opencode`, `claude`, `cursor-agent`, `aider`) run through adapters with the
  same event stream. Every step is logged and replayable (`eka logs`, `eka
  runs`).
- **Review.** `eka review` shows the diff with per-hunk decisions. Approve
  everything, a subset of hunks, request changes, or reject. Approval is
  idempotent and recorded with a merge SHA.
- **Preview.** `eka preview` starts the dev server for a task worktree on a
  free port and proxies it (HTTP and WebSocket) inside the studio, so you can
  click through the change before approving it.
- **Deploy.** `eka deploy` ships the built app to Vercel, Netlify, or
  Cloudflare Pages with preflight checks, streamed logs, and explicit
  confirmation. `eka deploy rollback` restores a previous deployment; ekatools
  never deletes a deployment record.
- **CLI.** `eka` covers the full loop with stable `--json` output and
  documented exit codes (`docs/cli.md`). `eka doctor` checks your runtime,
  project, provider keys, agent CLIs, and deploy tokens with remediation hints.
- **API and web studio.** A loopback-only API (`docs/api.md`) mirrors every
  CLI action, with SSE event streams. The web studio shows the task board,
  run timeline, diff review, previews, and deploy history, plus task-graph and
  module-map diagrams (`eka graph`).

### Security

- The studio server binds to `127.0.0.1` only, requires a per-session token,
  and rejects foreign origins and CSRF-less mutations.
- The built-in agent denies destructive commands (`rm -rf /`, `sudo`,
  `curl | sh`, force pushes) and path escapes by default; every denial is
  logged. Policy is editable per project.
- Secrets are redacted from run logs, events, and exports; exports abort if a
  known secret appears. API keys are stored locally with `0600` permissions and
  shown masked everywhere.
- Deploy tokens are injected into the deploy child process only, never into
  agent runs, and never logged.
- See `docs/security.md` for the threat model and limitations.

### Known limitations

- External agent adapters are not a sandbox: they run with your full user
  privileges.
- Previews run from a task worktree only; a base-branch preview toggle is not
  available yet.
- Windows native is not supported; use WSL.
- Rollback is P1: it uses the provider API and has only been tested against
  stub CLIs, not real provider accounts.
- Cloudflare Pages is P1 per plan.md §8: the adapter is shipped and tested
  against stub CLIs, but is less tested than Vercel and Netlify.
- Desktop notifications (F-29) are not implemented.

### Migration notes

- **From a `0.0.x` dev build:** run `eka doctor` first, then start `eka open`
  as usual. The SQLite database migrates automatically on boot; your projects,
  tasks, runs, and approvals are preserved. A schema-version mismatch with a
  newer build is detected and left untouched (no downgrade).
- **From 0.1.0-beta tags:** no action needed; the schema is current.
- Deployment history gains a `rollback_of` column automatically; existing
  rows keep `rollback_of = NULL`.

### Release communication

- Demo: run `eka init`, `eka plan`, `eka build T-01`, `eka review T-01`,
  `eka preview start --task T-01`, and `eka open` in an existing project; see
  the Quickstart in `README.md`.
- Full acceptance evidence: `docs/release-checklist.md`.
- License: MIT. See `LICENSE` and `docs/license-faq.md`.
