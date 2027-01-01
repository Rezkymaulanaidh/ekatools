# Contracts and compatibility

This page defines the interfaces ekatools intends to keep stable through the
`1.0.0` release and afterward. The contracts are already exercised by snapshot
and contract tests so accidental changes fail CI. The `0.x` line may still add
or correct behavior with notice; after `1.0.0` these rules become the
compatibility policy below.

## CLI contract

`eka` is the single entry point. Command names, subcommand paths, documented
flags, and JSON field names in [docs/cli.md](cli.md) are part of the contract.
New commands and optional flags may be added in minor releases.

| Case | Output | Exit code |
|---|---|---|
| Success (human mode) | Human-readable text on stdout | `0` |
| Success (`--json`) | One JSON document on stdout per result; streaming commands may emit one JSON document per line | `0` |
| Command or validation error | Human: `error: <message>` on stderr, followed by an indented remediation line when present. `--json`: one JSON document on stderr | `1` |
| Internal error | Same error shape; message never includes a stack trace | `2` |
| Cancelled by the user | Same error shape | `3` |
| Policy denial | Same error shape | `4` |

With `--json`, stdout contains only machine-readable output. Errors are always
written to stderr and keep this envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Unknown provider \"missing\"",
    "details": { "supportedProviders": ["openai"] },
    "remediation": "Choose a configured provider."
  }
}
```

`code` and `message` are required; `details` and `remediation` are omitted when
absent. `--version` / `-v` prints the bare version followed by a newline and
exits `0` without reading project state or network access.

## HTTP API contract

The HTTP API uses the same codes and the error envelope below. `requestId` is
always present in HTTP responses (and echoed in the `X-Request-Id` header);
`details` and `remediation` are optional; stack traces and underlying internal
messages are never exposed.

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Task T-99 not found",
    "remediation": "List tasks with `eka task list` and use an existing task id.",
    "requestId": "req_abc123"
  }
}
```

Status mapping for the shared error codes:

| HTTP | Error codes |
|---|---|
| 400 | `VALIDATION_ERROR` |
| 401 | `AUTH_MISSING_TOKEN`, `AUTH_INVALID_TOKEN`, `AUTH_MISSING_KEY`, `AUTH_NO_MODEL_CONFIGURED` |
| 403 | `AUTH_CSRF_INVALID`, `EXTERNAL_ORIGIN`, `EXTERNAL_HOST`, `POLICY_DENIED` |
| 404 | `NOT_FOUND` |
| 409 | `CONFLICT_ALREADY_EXISTS`, `CONFLICT_TASK_RUNNING`, `CONFLICT_APPROVAL_CONFLICT`, `CONFLICT_WORKTREE_DIRTY`, `CONFLICT_TASK_NOT_REVIEWABLE`, `CONFLICT_TASK_NOT_RERUNNABLE`, `CONFLICT_CHAT_TURN_ACTIVE`, `CONFLICT_CHAT_TOOL_CALL`, `DATABASE_INCOMPATIBLE` |
| 422 | `POLICY_SECRET_DETECTED`, `AGENT_FAILED`, `LLM_REQUEST_FAILED`, `PLAN_PROMPT_INVALID`, `SANDBOX_UNAVAILABLE` |
| 429 | `BUDGET_EXCEEDED`, `RATE_LIMITED` |
| 500 | `DATABASE_BACKUP_FAILED`, `INTERNAL_ERROR` (and unknown codes) |
| 502 | `SANDBOX_FAILED` |

Deploy- and pull-request-specific codes keep the statuses documented in
[docs/api.md](api.md). Unknown errors are converted to `INTERNAL_ERROR` with the
generic message `Internal error` and a new request id.

## Project config v1

Project configuration lives in `.ekatools/project.json` and is validated by
`projectConfigSchema` from `@ekatools/shared`. The schema is strict: unknown
keys are rejected, and `schemaVersion` must be the literal `1`.

Required persisted keys are `schemaVersion`, `id`, `name`, `baseBranch`,
`outputLanguage`, `agent`, `model`, `budget`, `policy`, `preview`, `deploy`, and
`contextPolicy`. The following keys have safe defaults when omitted from an
existing file:

- `category`: `"other"`; `tags`: `[]`
- `preview.apps`: `[]`
- `continuous`: `{ "enabled": false, "autoApprove": false }`
- `liveScreen`: `{ "visionOverride": "auto" }`
- `sandbox`: `{ "mode": "none", "image": "", "network": "none", "envAllowlist": [] }`
- `verification`: `{ "enabled": true, "commands": [], "autoRun": true, "autoRepairAttempts": 0, "timeoutSeconds": 600 }`
- `definitionOfDone`: `{ "requiredChecks": ["lint", "typecheck", "test"], "maxChangedFiles": null, "minCoverageDelta": null, "requireAcceptanceCriteria": true, "enforceOnApproval": true }`
- `execution`: `{ "maxConcurrentTasks": 2, "maxWipTasks": 3, "lockTtlMinutes": 120, "mergeQueue": true }`
- `monorepo`: `{ "enabled": false, "autoDetect": true, "affectedOnly": true, "packages": [] }`
- `github`: `{ "repository": null, "autoPullRequest": false, "syncChecks": true, "syncReviewComments": true, "issueImport": true }`

`notifications` and `adapterIsolationAck` are optional. `defaultProjectConfig`
supplies the baseline values used for new projects: `baseBranch: "main"`,
`outputLanguage: "en"`, built-in agent with `opencode` fallback, no model
override, `200000` tokens per run, `10` USD per day, the standard command
policy, preview timeout `60` minutes, the `vercel` deploy provider, and
`contextPolicy: "standard"`.

Every field accepted by `schemaVersion: 1` remains readable on the `1.x` line;
new fields must be optional with defaults so older `project.json` files keep
parsing. Stored secrets are never part of this file.

## Plugin API v1

Plugins are user-level JavaScript modules loaded only at process start. The
public runtime surface is exported from `@ekatools/core`:

- `ekatoolsPluginSchema`, `parseEkatoolsPlugin`, `pluginsConfigSchema`,
  `PLUGIN_ID_PATTERN`
- `loadPluginFile`, `loadConfiguredPlugins`, `resolveConfiguredPluginSources`,
  `pluginConfigPath`
- `PluginRegistry`, `createBuiltinRegistry`, `createDefaultRegistry`

A plugin exports an object with `apiVersion: 1`, `name`, `version`, and
optional `adapters` / `deployProviders` arrays. The schema is strict: extra
top-level fields are rejected, as are malformed contributions. Adapter IDs and
deploy-provider IDs are lowercase slugs (`a-z`, `0-9`, `_`, `-`; at most 48
characters) and must be unique within the plugin and across built-ins and other
plugins.

- Adapter fields: `id`, `binary`, `detect`, `run`.
- Deploy-provider fields: `id`, `label`, `cliBinary`, `tokenEnvKey`,
  `extraConfigKeys`, `defaultOutputDir`, `buildArgs`, `uploadArgs`,
  `urlPattern` (a `RegExp`), `rollbackConfigKeys`, `rollbackApi`; optional
  `statusApi` and `deployIdPattern`.

Plugin configuration (`~/.config/ekatools/plugins.json` or
`$EKA_CONFIG_DIR/plugins.json`) is a strict `{ "plugins": [...] }` object whose
entries have `name`, `path`, and optional `enabled` (default `true`). Paths
must be absolute or start with `~/`. `EKATOOLS_PLUGIN_PATHS` can add the same
kind of explicit user-level paths.

**Capability boundaries:** plugins are trusted executable code in the same
process with the user's filesystem, network, and process privileges. There is
no sandbox, permission manifest, hot reload, remote marketplace, or automatic
loading from a project checkout. Contributions are limited to adapters and
deploy providers; plugins cannot add CLI commands, HTTP routes, or arbitrary UI
widgets through the v1 contract. Review plugins before enabling them; see
[docs/plugins.md](plugins.md) and [docs/security.md](security.md).

## Deprecation and versioning policy

- Before `1.0.0`, `0.x` releases may break a documented contract with an
  explanation in `CHANGELOG.md` and release notes. Prefer additive changes and
  keep migration guidance.
- Starting at `1.0.0`, semantic versioning applies to the CLI, HTTP API,
  project config schema, and plugin API. Additive, backward-compatible changes
  ship in minor or patch releases; breaking changes require a major release.
- Deprecated CLI flags/commands, JSON fields, error codes, config fields, or
  plugin fields are announced in `CHANGELOG.md` and docs with a replacement and
  remain accepted for at least one minor release where feasible before removal
  in the next major version.
- Security fixes may be expedited with clear release notes even when they
  tighten validation; unsafe behavior is never preserved for compatibility.
- Release tags use `vMAJOR.MINOR.PATCH` and must match the root `package.json`
  version, the workspace package versions, and `APP_VERSION` in
  `packages/shared/src/constants.ts`.
