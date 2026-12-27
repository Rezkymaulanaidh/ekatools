# Docker sandbox

The Docker sandbox is an opt-in, per-project execution boundary for task runs.
The default is `sandbox.mode: "none"`, which keeps the existing host behavior.
With `sandbox.mode: "docker"`, built-in `run_command` tool calls and supported
external adapter CLIs execute inside ephemeral Docker containers.

Docker applies to **task run command and adapter process execution only**. The
host agent loop, built-in file tools, model API calls, previews, deploys, web
chat tools, and the studio server itself stay on the host. See
[Limitations](#limitations-and-threat-model) before relying on it for untrusted
code.

## Configuration

Project config (`project.json`) accepts:

```json
{
  "sandbox": {
    "mode": "docker",
    "image": "oven/bun:1",
    "network": "none",
    "envAllowlist": ["OPENAI_API_KEY"]
  }
}
```

| Field | Values | Default | Notes |
|---|---|---|---|
| `mode` | `none`, `docker` | `none` | `docker` runs commands/adapters in containers |
| `image` | non-empty string, max 200 chars | `""` | Required when mode is `docker`; must already exist locally |
| `network` | `none`, `bridge` | `none` | `bridge` opts into container networking when needed |
| `envAllowlist` | up to 32 uppercase env names | `[]` | Pattern `^[A-Z][A-Z0-9_]*$`, unique, `EKA_*` rejected |

Config validation rejects Docker mode without an image, unknown network modes,
invalid env names, duplicate names, and `EKA_*` allowlist entries. Names, never
values, are stored in config.

Set it from the web UI under **Settings → Continuous and sandbox**, through
`PUT /api/projects/:id/config`, or from the CLI:

```bash
eka config set sandbox.mode docker
eka config set sandbox.image '"oven/bun:1"'
eka config set sandbox.network none
```

The CLI parses values as JSON when possible, so quote a plain image string so
it remains a JSON string. Saving config triggers a scheduler tick and syncs
`continuous.autoApprove` as usual.

## Requirements

- Docker CLI installed and the daemon reachable (`docker info` must succeed).
- The configured image already present locally. ekatools **never pulls images
  automatically**. Pull or build it yourself, for example:

```bash
docker pull oven/bun:1
```

- The image must contain the project's shell and toolchain (`/bin/sh`, git, and
  the runtime/package manager the task commands need).
- For external adapters in Docker mode, the image must also contain the adapter
  binary (for example `opencode` or `claude`). Host binary lookup is skipped for
  Docker runs.
- If an adapter or command needs model/provider access, provide the needed
  credentials through `envAllowlist` and, when required, `network: "bridge"`.
  Docker's default network mode is `none`, so host loopback services are not
  reachable even with bridge networking unless published separately.

Preflight checks run before a continuous project starts and again before a run
starts. If Docker is missing/unreachable or the image is not local, the request
or run fails clearly with `422 SANDBOX_UNAVAILABLE`; there is no silent fallback
to host execution. `details.reason` is `missing_image`, `docker_unavailable`, or
`image_missing`. Continuous start records a
`continuous.sandbox_preflight_failed` audit event.

## Container execution details

Each command or adapter process is launched through an ephemeral
`docker run --rm` container with these settings:

- **Filesystem:** the task worktree is bind-mounted read-write at the same
  absolute host path. The worktree's git dir is mounted read-write and a
  separate shared git common dir is mounted read-only at their host paths, so
  the worktree `.git` file and read-only git inspection work without exposing
  the rest of the repository read-write. The container root is read-only;
  `/tmp` and `/tmp/eka-home` are writable tmpfs mounts. `HOME` is
  `/tmp/eka-home` and the workdir is the worktree path.
- **Identity and isolation:** `--user <host uid>:<host gid>`, `--cap-drop ALL`,
  `--security-opt no-new-privileges`, no privileged mode, and no Docker socket
  mount.
- **Network:** `--network none` by default, or `--network bridge` when selected.
  No ports are published.
- **Environment:** the host environment is not inherited. The container gets
  `HOME`, internal `EKA_TASK_ID`, `EKA_RUN_ID`, and `EKA_WORKTREE` values for
  identification, plus only variables named in `envAllowlist` that exist on the
  host. `PATH`, `HOME`, and any `EKA_*` names are never forwarded from the host,
  even if listed. Provider keys and other host secrets are not passed unless
  the user explicitly names them in `envAllowlist`. Values are not persisted in
  config or logged.
- **Labels and cleanup:** containers carry `eka.managed=true`, `eka.run=<runId>`,
  and `eka.workspace=<project root>`. On normal exit `--rm` removes them; on
  abort/kill ekatools calls `docker rm -f` for the container and awaits cleanup
  in the run's `finally` path. On server boot the scheduler sweeps managed
  containers for projects configured with Docker mode; cleanup failures are
  audited as `continuous.sandbox_cleanup_failed`.

If Docker or the configured image becomes unavailable, the run fails rather
than falling back to host execution. Unexpected sandbox process failures are
surfaced as errors (the shared error mapping reserves `SANDBOX_FAILED` for
HTTP 502); command output, timeout, and abort behavior otherwise follow the
normal run rules.

## What stays outside the container

- The host agent loop and built-in file tools (`read_file`, `list_dir`,
  `search_files`, `write_file`, `edit_file`) remain on the host. They keep the
  existing worktree path jail and symlink/traversal checks, but they are **not**
  inside the Docker boundary.
- Model API calls are made by the host loop outside the container; only
  commands/adapters that themselves call the network are affected by container
  networking.
- Previews, deploy commands, web chat tools, desktop notifications, and the
  studio server run on the host.
- Git diff/commit after an adapter exits still happens on the host; adapters
  are expected not to commit.

## Limitations and threat model

Docker sandboxing reduces what model-generated commands and adapter processes
can reach, but it is **not a multi-tenant security boundary**:

- **Docker daemon access is root-equivalent on the host.** Anyone who can use
  the Docker CLI/socket can generally escalate to host root. The sandbox avoids
  mounting the Docker socket into containers, but the `docker` CLI itself and
  the daemon remain part of the host trust boundary.
- **Not a whole-agent sandbox.** Host file tools still read and write through
  the host path jail. A malicious repository plus an unguarded host-side tool
  path or the Docker daemon/image supply chain can escape the intended
  boundary. Use trusted images and review what the agent reads.
- **No automatic image updates or pulls.** Pulling is manual, so image content
  and provenance are your responsibility.
- **Network is off by default, not a data-loss firewall.** If you opt into
  `network: "bridge"`, container processes can make outbound connections.
- **Image tooling is your responsibility.** A missing shell, git, toolchain, or
  adapter binary inside the image surfaces as a run failure; ekatools does not
  install tools into the image.
- **Single local server.** Continuous scheduling and sandbox cleanup assume the
  loopback, single-process, single-writer SQLite studio. Running multiple server
  processes against the same state is unsupported.
- **Default tests do not require Docker.** Docker integration tests are opt-in
  with `EKA_DOCKER_TESTS=1`; normal test runs use fake process/Docker runners.

See [docs/security.md](security.md) for the broader threat model and
[docs/continuous.md](continuous.md) for scheduling and auto-approval rules.
