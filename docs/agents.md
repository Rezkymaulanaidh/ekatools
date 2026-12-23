# Agents

ekatools runs tasks with an agent. The built-in loop is the default; external agent CLIs work through adapters. Either way the task runs inside an isolated git worktree and every action is subject to the policy layer.

## Built-in agent

The built-in loop reads the task (title, description, acceptance criteria, file hints), runs a plan-act-verify cycle, and emits events (`tool.call`, `tool.result`, `command.output`, `usage.updated`) that are persisted and streamed. It stops on step limit, token budget, command timeout, or a repeated-identical-tool-call detector.

Model selection: `--model` on `eka build`, or the project config, or `EKA_MODEL`, then the first configured provider.

## External agent adapters

`eka adapters` lists detected adapters. Each adapter requires its own CLI on `PATH`:

| Adapter | Binary | Install hint |
|---|---|---|
| `opencode` | `opencode` | `npm i -g opencode-ai` |
| `claude` | `claude` | `npm i -g @anthropic-ai/claude-code` |
| `cursor-agent` | `cursor-agent` | `curl https://cursor.com/install -fsS \| bash` |
| `aider` | `aider` | `python -m pip install aider-install && aider-install` |

`eka doctor` checks each binary and its version. `eka build T-01 --agent opencode` starts the run through that adapter.

### Isolation and acknowledgment

External agents are separate processes with their own permission models; ekatools cannot enforce the built-in policy layer on them the same way. The first time you start an external-agent run, the server requires an explicit acknowledgment, stored per project. The API equivalent is `POST /api/projects/:id/adapter-ack` with `{acknowledged: true}`. See [docs/security.md](security.md) for the threat model.

### Adapter runs

Adapter runs behave like built-in runs for everything downstream: status, events (mapped to the common `RunEvent` stream), logs (`eka logs <runId>`), diff review (`eka review <taskId>`), and audit (`eka audit <taskId>`). Cancellation (`POST /api/runs/:id/cancel`) terminates the adapter process.

## Environment

Adapter binaries are resolved from `PATH` of the server process. When starting the daemon in a different environment, make sure the binaries are reachable there, or use `EKA_DAEMON_URL` + `EKA_SESSION_TOKEN` against an already-running daemon.
