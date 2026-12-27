# Continuous mode

Continuous mode lets the local studio server keep a project's ready tasks
moving through a durable run queue without a terminal loop. It is opt-in per
project: the default configuration keeps `continuous.enabled` and
`continuous.autoApprove` set to `false`, and manual `eka build` behavior is
unchanged.

The scheduler runs inside the single-loopback studio server started by
`eka open`. It is not a separate daemon, does not run across multiple server
processes, and only touches the local SQLite database and project files.

## Project configuration

```json
{
  "continuous": {
    "enabled": false,
    "autoApprove": false
  }
}
```

- `continuous.enabled` is written by the start/resume/stop actions. Pause keeps
  it `true` and records a separate paused flag in SQLite, so the scheduler can
  distinguish a paused project from a stopped one.
- `continuous.autoApprove` is an opt-in setting (off by default) and is synced
  to the `projects.auto_approve` database column when project config is saved.
- Project config also accepts `sandbox` for opt-in Docker execution; see
  [docs/sandbox.md](sandbox.md).

The web settings form includes **Continuous and sandbox** for these fields, and
the board header plus the project header expose Start, Pause, Resume, and Stop
controls.

## Control surfaces

### CLI

```bash
eka continuous status
eka continuous start
eka continuous pause
eka continuous resume
eka continuous stop
```

The commands resolve the current project from `.ekatools/project.json` and call
the running studio daemon (`EKA_DAEMON_URL` and `EKA_SESSION_TOKEN`). They fail
with `DAEMON_NOT_RUNNING` when the daemon is unavailable. Human output prints
state, project id, enabled/paused/auto-approve flags, and active/queued/ready
counts; `--json` prints `{status}` with the status DTO below.

### API

| Method | Path | Effect |
|---|---|---|
| GET | `/api/projects/:id/continuous` | Read scheduler status for a project |
| POST | `/api/projects/:id/continuous/start` | Enable continuous mode, clear paused, preflight Docker if configured, and tick |
| POST | `/api/projects/:id/continuous/pause` | Pause automatic continuous dispatch; active runs continue and queued continuous runs wait |
| POST | `/api/projects/:id/continuous/resume` | Clear paused, enable continuous mode, and tick |
| POST | `/api/projects/:id/continuous/stop` | Disable continuous mode and cancel queued continuous runs |

All endpoints require the normal bearer token; POST requests also require
`X-EKA-CSRF` matching the `eka_csrf` cookie. All return `{status}`:

```json
{
  "projectId": "prj_abc",
  "state": "running",
  "enabled": true,
  "paused": false,
  "autoApprove": false,
  "maxConcurrentRuns": 2,
  "activeRunIds": ["run_1"],
  "queuedRunIds": ["run_2"],
  "readyTaskIds": ["T-03"]
}
```

`state` maps as follows: disabled -> `stopped`; enabled and paused -> `paused`;
enabled and not paused -> `running`. `activeRunIds` and `queuedRunIds` are
filtered to the project's tasks. Unknown project ids return `404 NOT_FOUND`.

Starting a project whose sandbox mode is `docker` runs the sandbox preflight
first. Missing Docker/daemon/image returns `422 SANDBOX_UNAVAILABLE` and records
a `continuous.sandbox_preflight_failed` audit event; the project is not enabled.

## Queue and scheduling semantics

Every run has a `queueSource` of `manual` or `continuous` and, when cancelled, a
`cancelReason` of `user` or `continuous_stop`. Manual `POST /api/tasks/:id/run`
requests also enter this queue so the concurrency cap is global.

The serialized scheduler ticks after queueing, run completion, cancellation,
approval, config changes, and on a periodic interval. A tick performs these
steps in order for all registered projects:

1. For each project with continuous mode enabled, promote ready tasks using the
   normal dependency rules.
2. For each enabled project with `autoApprove` enabled, check review-ready
   successful runs for guarded auto-approval.
3. For each enabled project that is not paused, enqueue eligible `ready` tasks
   with no active/queued run.
4. Dispatch queued runs oldest-first while the number of active runs is below
   `maxConcurrentRuns`, skipping continuous runs for disabled or paused projects
   and tasks already active in memory.

`maxConcurrentRuns` defaults to `2`. Set `EKA_MAX_CONCURRENT_RUNS` to an integer
from `1` to `16` when starting the server; invalid values are ignored and fall
back to `2`.

- A queued task stays `ready` until dispatch starts the run; then the task
  becomes `running`. The task does not enter `review` until a run finishes and
  succeeds.
- Manual queued runs still dispatch while a project is paused or even after
  continuous mode is stopped, as long as a global slot is free. Pausing or
  stopping only holds/cancels `continuous`-sourced work.
- No task is queued twice: the scheduler checks for an existing queued or
  running run and the API returns `409 CONFLICT_TASK_RUNNING` for a task that is
  active or queued.

### Pause, resume, and stop

- **Pause** sets the project's paused flag. Active runs keep running, queued
  continuous runs stay queued, and no new automatic tasks are enqueued. The
  project status becomes `paused`.
- **Resume** clears paused and enables continuous mode, then ticks so waiting
  continuous runs and newly ready tasks proceed.
- **Stop** disables continuous mode, clears paused, and cancels every queued run
  for the project with `queueSource = "continuous"`. Each cancelled run gets a
  persisted terminal `run.cancelled` event with reason `continuous_stop`,
  `status = "cancelled"`, `startedAt = null`, and a
  `continuous.queue_cancelled` audit event. Active runs keep running and may be
  cancelled individually. Manual queued runs are not cancelled.

### No silent retry

A task is automatically enqueued only when it has no prior runs, or when every
prior run is a queued continuous run that was cancelled by **Stop**
(`queueSource = "continuous"`, `cancelReason = "continuous_stop"`, never
started). Tasks with any started run, failed/interrupted run, user-cancelled run,
or individually cancelled queued run are not auto-enqueued again; retry them
explicitly with the API, CLI, or web UI. This avoids cancel/requeue loops and
crash-restart loops.

### Boot reconciliation

Before the scheduler starts ticking, server startup reconciles persisted state:

- Every run left `running` is marked `interrupted`; its task moves to `failed`
  and a `continuous.boot_reconciled` audit event is recorded. Interrupted tasks
  are never retried silently.
- Queued runs remain queued. Manual queued runs dispatch after boot; continuous
  queued runs dispatch only for enabled, unpaused projects, still respecting the
  global concurrency cap.

## Guarded auto-approval

Auto-approval is disabled by default and only runs when both
`continuous.enabled` and `continuous.autoApprove` are true. The scheduler checks
a task in `review` at most once per successful latest run. Auto-approval uses
the normal full approval path with `squash` merge strategy, so partial,
conflicted, or failed approvals never merge.

Every changed path in the diff must be allowlisted, and hard exclusions win
over the allowlist:

| Allowlist | Hard exclusions (always refused) |
|---|---|
| `docs/**` | `package.json` |
| any file ending in `.md` | `bun.lock`, `bun.lockb`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock` |
| `tests/fixtures/**`, `test/fixtures/**` | `.github/**`, `.circleci/**`, `.gitlab-ci.yml`, `.travis.yml`, root `*.yml` / `*.yaml` |
| `__fixtures__/**` | `.env`, `.env.*`, and paths outside the allowlist |

Paths are URL-decoded before checking; absolute paths, Windows drive paths,
backslashes, NUL bytes, empty segments, `.` or `..` traversal are rejected.
All changed paths must pass, including both sides of a rename.

Outcomes are audited with task/run context: `continuous.auto_approved`
(including merge SHA and files), `continuous.auto_approve_skipped` with reason
`empty_diff` or `disallowed_files`, and `continuous.auto_approve_failed` with
stage `diff` or `approve` and an error code. Skipped or failed tasks stay in
`review` for manual review.

## Queued runs and streaming

`POST /api/tasks/:id/run` accepts manual work and returns `202` with the actual
`status` (`queued` or `running`) and an `eventsUrl`. Cancelling a queued run via
`POST /api/runs/:id/cancel` persists a terminal `run.cancelled` event with reason
`user`, marks the run `cancelled` (`startedAt = null`), records a
`continuous.queue_cancelled` audit event, and never emits a process signal.
Cancelling an active run uses the existing abort path.

`GET /api/runs/:id/events` stays open for queued runs. It sends an SSE comment
snapshot first:

```text
: snapshot {"runId":"run_abc","status":"queued"}
```

It then polls persisted/active state and switches to live events when the run
starts, without duplicating or losing events. Reply on reconnect with
`Last-Event-ID` or `lastEventId`; normal terminal events close the stream. The
web task run view renders the **Queued** label, a waiting-in-queue state, and a
cancel action while the run is queued or running.

## Audit events

Continuous operations append project audit events with project, task, and run
ids where applicable:

- `continuous.started`, `continuous.paused`, `continuous.resumed`,
  `continuous.stopped`
- `continuous.auto_enqueued`
- `continuous.queue_cancelled` (reason `continuous_stop` or `user`)
- `continuous.boot_reconciled`
- `continuous.run_start_failed`
- `continuous.auto_approved`, `continuous.auto_approve_skipped`,
  `continuous.auto_approve_failed`
- `continuous.sandbox_preflight_failed`,
  `continuous.sandbox_cleanup_failed`

## Comparison with `eka build --all`

`eka build --all --yes` remains a foreground, sequential CLI helper for the
current terminal session. It does not use or require continuous mode, does not
survive the terminal exiting, and does not enforce the server-wide scheduler
queue. Use continuous mode from the running studio for durable background work,
pause/resume/stop controls, guarded auto-approval, and a global concurrency cap.
