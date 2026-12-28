# Web AI agent chat

The studio includes a floating, enlarged, and fullscreen AI agent chat available
from the web UI. It is web-only: there is no `eka chat` CLI command.

## Opening and arranging the panel

Click **AI agent chat** in the bottom-right corner to open the panel; the
launcher hides while the panel is open and returns when it closes. Drag the
floating header to move it, use the header keyboard controls (Arrow keys; Shift
for a larger step) to nudge it, and use the reset-position control to return it
to the corner. Use the header controls to enlarge the panel to a centered
reading size, switch to fullscreen, or minimize it to the header (floating
mode). Fullscreen locks page scrolling and `Esc` (or the exit-fullscreen control)
returns to the previous panel mode; minimize, drag, and keyboard movement apply
in floating mode. The panel position and minimized state are stored in browser-local
storage. On narrow screens the panel uses an inset bottom sheet. Fetches and
event streams are aborted and cleared when you switch projects or close the
panel, so conversations never mix between projects.

## Project and workspace history

Chat history is scoped:

- With a project selected, the panel loads that project's sessions from
  `GET /api/chat/sessions?projectId=<id>`.
- On the projects overview or with no project selected, the panel uses
  workspace sessions (`projectId` absent or empty).

**New chat** creates a session titled `New chat` (up to 80 characters when
titled explicitly). Sessions are listed newest-first.

Sessions can be archived and restored from the archived chats row; **Export**
downloads a JSON bundle (session metadata, messages, and tool calls) and
**Import** accepts a bundle into the current scope with remapped ids. Streaming
messages are imported as errors and pending tool calls as cancelled. A single
session or an individual message can be deleted with a two-click confirmation;
destructive chat actions are refused while a turn is active
(`CONFLICT_CHAT_TURN_ACTIVE`).

## Model and provider requirements

Chat uses the project's executor model configuration. If no model/provider is
configured, the panel shows `AUTH_NO_MODEL_CONFIGURED` with a Settings action.
If the provider key is missing, it shows `AUTH_MISSING_KEY` with the same
remediation. Open **Settings** to add a provider key and choose the model.
Workspace chat uses the workspace project's configuration.

## Streaming text and activity

Turns stream over server-sent events (SSE) using an authenticated `fetch` with
the `Authorization: Bearer` token (not bare `EventSource`), then parse frames
manually. Assistant text is rendered as plain text with preserved whitespace,
never injected as HTML. While a turn is active, the panel shows:
- **Thinking…** and any provider reasoning/thinking deltas in a collapsible
  **Thinking / Activity** section. Providers that do not expose reasoning are
  labeled honestly; the panel never invents thinking text.
- **Waiting for approval** when a tool call is pending.
- **Running <tool>** while an approved tool executes.

If the stream drops during an active turn, reconnect: the server sends a
snapshot first, then events after the snapshot. Late deltas after a terminal
event are ignored. The composer disables **Send** while a turn is active and
shows **Stop**.

## Tools and approval

Chat exposes six tools: `read_file`, `list_dir`, `search_files`, `write_file`,
`edit_file`, and `run_command`. Tool calls are executed one at a time and each
call requires an explicit per-call decision in the UI: **Approve** or **Deny**.
There is no approve-all and no remembered approval. The arguments shown when a
call is created are immutable: the server records the exact validated input and
does not let a later decision change it. Decisions apply to pending calls only;
a duplicate decision or a stale call after restart returns
`CONFLICT_CHAT_TOOL_CALL`.

Approved commands pass through the project policy. The built-in hard-deny
floor cannot be overridden by project policy: `sudo`, destructive `rm -rf` on
`/` or home, force push, piping `curl`/`wget` into a shell, `mkfs`, `dd` to a
device, recursive `chmod 777 /`, fork bombs, and printing secret environment
variables are always denied. The policy also screens compound command segments
split on `&&`, `||`, `;`, `|`, and newlines. Denied calls are shown with the
reason and recorded.

Each tool card shows the tool name, target summary (path/query/command), and the
command/cwd when relevant. Calls that target outside the project (or workspace
chat, where there is no project root) carry an **Outside project** badge.
Risk warnings from confirm/deny policy are shown inline.

## Security and limits

There is no sandbox. Approved tools and commands run on this machine with the
server user's permissions. File tools still use path validation where
applicable, but chat is not a security boundary. Tool output, file reads, and
writes are bounded:
- maximum 8 model steps per turn and 40 messages of context per model request
- `read_file` and `write_file` limit: 200,000 bytes
- `list_dir`: depth 2, at most 200 entries
- `search_files`: at most 20,000 files and 100 matches
- `run_command`: default 60 s timeout, maximum 300 s
- tool output is capped at 32,000 bytes
- user message limit: 20,000 characters

Command and tool output is redacted for known secrets before storage and
returned text is capped. Request and session sizes are validated by strict
schemas.

## Cancellation and restart recovery

**Stop** calls `POST /api/chat/sessions/:id/cancel`, aborts the active turn, and
cancels a running command process. On server start, interrupted streaming
messages and active turns are recovered deterministically: unfinished streaming
messages are marked interrupted/error (as appropriate), pending decisions stay
actionable only if still valid, and stale calls return
`CONFLICT_CHAT_TOOL_CALL` once resolved or after restart when they can no
longer be decided. Archive, delete, and import actions return
`CONFLICT_CHAT_TURN_ACTIVE` while a turn is active.

## Audit behavior

For project sessions, chat tool activity also writes project audit events
(approval, denial, execution, and failure) scoped to that project. Workspace
sessions have no project audit target; their tool-call rows remain in the
workspace database tables under the session. Sessions and messages are stored
in SQLite under `.ekatools/state.db` (`chat_sessions`, `chat_messages`,
`chat_tool_calls`); deleting a project cascades its chat rows.

## Current limitations

- Web UI only; no CLI chat command.
- No approve-all, remembered approvals, or batch tool approval.
- No attachments, voice input, or background execution when the panel/browser
  is closed.
- No new provider integration: chat uses the existing configured LLM client.
- Workspace chat has no project root, so every tool path is **Outside project**.
