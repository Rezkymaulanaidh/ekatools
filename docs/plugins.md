# Plugins

Plugins let a user add agent adapters and deploy providers without editing
ekatools itself. Built-in adapters (`opencode`, `claude-code`, `cursor`, `aider`)
and built-in deploy providers (`vercel`, `netlify`, `cloudflare`) keep working
unchanged. The compatibility and capability boundaries are summarized in
[docs/contracts.md](contracts.md).

## Security warning

Plugins are executable JavaScript modules. Loading a plugin runs its code in
the ekatools process at startup, with the same filesystem and network access as
the CLI or server.

- Only install plugins you trust and have reviewed.
- Plugins load **only** from explicit user-level configuration or environment
  variables described below. Ekatools never auto-loads plugins from a project
  checkout, the current working directory, or a repository's config files.
- A project can still instruct an agent to run code; treat cloned projects and
  their scripts as untrusted.
- Plugins are loaded once at process start. There is no hot reload, plugin
  marketplace, or web UI plugin manager; restart the CLI/server after changing
  plugin config.
- Invalid, missing, or conflicting plugins fail startup/commands with a clear
  error instead of being silently skipped. Run `eka doctor` or
  `eka plugins list` to inspect configuration.

## Configuration

Plugins are configured in a user-level JSON file:

- `~/.config/ekatools/plugins.json`, or
- `$EKA_CONFIG_DIR/plugins.json` when `EKA_CONFIG_DIR` is set.

```json
{
  "plugins": [
    {
      "name": "my-plugin",
      "path": "~/.config/ekatools/plugins/my-plugin.mjs",
      "enabled": true
    }
  ]
}
```

Each entry requires `name` and `path`; `enabled` defaults to `true`. Paths must
be absolute or start with `~/`. Disabled entries are ignored.

You can also configure modules without a JSON file with the
`EKATOOLS_PLUGIN_PATHS` environment variable: either a colon-separated list of
absolute/`~/` paths or a JSON array of paths. Config-file entries and env paths
are merged in order; duplicate IDs from any source are rejected.

Both sources are user-level. `plugins.json` inside a project or the current
working directory is ignored.

## Plugin module contract

A plugin module exports a plugin object (or a `default`, `plugin`, or
`createPlugin` export; factory functions may be sync or async). The object must
match API version 1:

```js
export default {
  apiVersion: 1,
  name: "my-plugin",
  version: "1.0.0",
  adapters: [
    {
      id: "my-agent",
      binary: "my-agent",
      async detect() {
        return {
          id: "my-agent",
          binary: "my-agent",
          available: true,
          version: "1.0.0",
          flags: [],
          installHint: "Install my-agent and put it on PATH",
        };
      },
      async run(input) {
        // Use input.worktree, input.taskId, input.runId, input.prompt,
        // input.logDir, input.signal, and input.onEvent to report RunEvent
        // values. Return { status, exitCode, durationMs }.
        return { status: "succeeded", exitCode: 0, durationMs: 1 };
      },
    },
  ],
  deployProviders: [
    {
      id: "my-deploy",
      label: "My Deploy",
      cliBinary: "my-deploy",
      tokenEnvKey: "MY_DEPLOY_TOKEN",
      extraConfigKeys: ["MY_DEPLOY_PROJECT"],
      defaultOutputDir: "dist",
      buildArgs: (projectDir) => ["bun", "run", "build"],
      uploadArgs: ({ outputDir, prod }) => [
        outputDir,
        ...(prod ? ["--production"] : ["--preview"]),
      ],
      urlPattern: /https:\/\/[^\s]+\.example\.app/,
      deployIdPattern: /Deployment ID:\s*(\S+)/,
      rollbackConfigKeys: ["MY_DEPLOY_PROJECT"],
      rollbackApi: ({ deploymentId, config }) =>
        `https://api.example.app/projects/${config.MY_DEPLOY_PROJECT}/deployments/${deploymentId}/rollback`,
    },
  ],
};
```

IDs must be lowercase slugs (`a-z`, `0-9`, `_`, `-`; maximum 48 characters).
Plugin IDs cannot collide with built-in IDs or with another plugin. Plugin
adapters must implement `detect` and `run`; deploy providers must implement the
provider spec fields (including functions such as `buildArgs`, `uploadArgs`,
and `rollbackApi`, plus `urlPattern`). Deploy provider `deployIdPattern` is
optional; when omitted, deployments still succeed but the provider deployment
ID is not captured for rollback.

## CLI commands

```bash
eka plugins list
eka plugins list --json
eka plugins validate ~/.config/ekatools/plugins/my-plugin.mjs
eka plugins validate ~/.config/ekatools/plugins/my-plugin.mjs --json
eka doctor
```

`eka plugins list` prints loaded plugins with their path and contributed adapter
and deploy-provider IDs. `eka plugins validate <path>` loads one module and
prints its validated contract and IDs without changing configuration. Both
surface `PLUGIN_CONFIG_INVALID`, `PLUGIN_LOAD_FAILED`, and `PLUGIN_CONFLICT`
errors.

Once a deploy provider plugin is loaded it is available to the CLI, server API,
and provider validation, for example:

```bash
eka deploy --provider my-deploy
```

## Server and API behavior

The server loads configured plugins at startup and uses the same registry for
`/api/adapters`, deploy preflight/deploy/rollback, and project-config validation.
Unknown deploy providers return `VALIDATION_ERROR`; configured plugin load
errors fail server startup with remediation instead of continuing in a partial
state. Plugin adapter IDs can be used as a run's agent, including through
`createProjectRunStarter`.

Deploy provider IDs are validated against the active registry before preflight,
deploy, and project config saves. The database schema accepts custom provider
slugs; built-in providers and existing project configs (`schemaVersion: 1`)
remain valid.
