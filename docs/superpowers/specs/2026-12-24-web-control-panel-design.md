# Web control panel design (0.2.0)

## Intent

Give non-technical users one web page to understand and change every ekatools
setting: API keys, custom providers, models, project behavior, safety policy,
preview, and deployment. Every accepted change must be written to disk
immediately; nothing may live only in browser state.

The 0.2.0 release is the control panel release. The other ROADMAP 0.2 items
(PR creation, notifications, project templates, real-provider rollback
hardening) stay as follow-up work so this release stays focused and testable.

## Goals

- Add a settings route (`/settings` and `/p/:projectId/settings`) reachable
  from the project card and the header.
- Explain each setting in plain language with a short "what this does" line
  and show where the value is saved.
- Manage provider API keys (set, remove, test) with masked display only.
- Create, edit, and delete custom OpenAI-compatible providers.
- Edit all fields of `.ekatools/project.json`: basics, models, agent/adapters,
  budget, safety policy, preview, and deploy.
- Auto-save changes: selects, toggles, list edits, and key operations save
  immediately; text/number fields save after a short debounce (`500ms`) or on
  blur, with visible `Saving…` / `Saved to …` / error status.
- Keep existing CLI and API behavior working; no new runtime dependency.

## Non-goals

- No PR creation, notifications, project templates, or rollback changes.
- No provider headers, OAuth, keychain integration, or arbitrary HTTP adapters.
- No migration of deploy environment variables out of the encrypted SQLite
  store; they are secrets and stay encrypted in the database. API keys and
  settings are file-backed as requested.
- No localization; copy stays in simple English, matching the current UI.

## Constraints

- Loopback-only server with existing bearer token + CSRF middleware.
- API keys are never returned in full; only masked values and sources.
- Provider keys continue to live in `.ekatools/.env.local` (mode `0600`,
  gitignored). Existing precedence stays: process env → project `.env.local` →
  `~/.config/ekatools/.env`.
- Project settings stay in `.ekatools/project.json` through the validated
  `projectConfigSchema`.
- Custom provider definitions live in `~/.config/ekatools/providers.json`
  (validated, atomic write, mode `0600` even though it contains no secret).
- Custom provider ids must match `^[a-z0-9][a-z0-9-]*$`, must not collide with
  built-ins, and env keys must match `^[A-Z][A-Z0-9_]*$`.
- Custom providers are OpenAI-compatible: `GET <baseUrl>/models` for validation
  and the AI SDK `createOpenAICompatible` client for calls.
- Strict TypeScript, Biome, existing Vitest suite, docs verification, and CI
  budgets remain green.

## Approaches considered

1. **Dedicated settings page with auto-save (chosen).** A full page with
   section navigation, plain-language guidance, and immediate file writes. Best
   for first-time users and matches "control panel".
2. Settings drawer inside existing views. Faster to ship, but cramped, hard to
   discover, and cannot comfortably hold provider + policy + deploy settings.
3. Bundle all ROADMAP 0.2 features in the same release. Higher risk and
   diffuses focus from the requested control panel.

## Decisions

### Backend and core

- Add a provider registry in `packages/core` that merges built-in specs with
  custom specs loaded from `~/.config/ekatools/providers.json`.
  `parseModelString`, `createLlmClient`, `resolveApiKey`, key status listing,
  doctor, export, CLI `config set-key`, and router auto-pick use the merged
  registry. Built-ins keep their current ids and defaults; custom providers use
  the OpenAI-compatible path and may be auto-picked after built-ins when a key
  is configured (or always when `keyRequired` is false).
- Add CRUD helpers for custom providers with Zod validation in shared, atomic
  writes, and update/delete collision checks. Deleting a custom provider does
  not delete its env key automatically; the UI can still remove the key.
- Extend `ProviderInfo` with `label`, `custom`, `keyRequired`, `baseUrl`, and
  `validatePath` so the UI can render provider cards and test probes without
  hard-coding provider knowledge in the web app.
- Add project-scoped config routes `GET/PUT /api/projects/:id/config` that read
  and write that project's `.ekatools/project.json` and sync the project row
  (`name`, `baseBranch`, `outputLanguage`, `modelDefault`) on PUT. Keep
  `GET/PUT /api/config` for the active root for backward compatibility.
- Add provider key routes: `PUT /api/providers/:id/key` (body `{ key }`) and
  `DELETE /api/providers/:id/key`. Provider routes (`GET /api/providers`,
  `POST /api/providers/:id/test`, key set/remove) accept an optional
  `?projectId=` query so they resolve and write the selected project's root;
  without it they use the server's project root. Key writes return the
  refreshed masked provider list. Never accept a key in a URL.
- Add custom provider routes: `POST /api/providers/custom`,
  `PUT /api/providers/custom/:id`, `DELETE /api/providers/custom/:id`.
  `GET /api/providers` and `POST /api/providers/:id/test` work for built-in and
  custom providers. For custom providers the test uses
  `GET <baseUrl>/models` with `Authorization: Bearer <key>` when a key is
  present, with the same 5s timeout and secret redaction as built-ins.
- `~/.config/ekatools/providers.json` shape:
  `{ "schemaVersion": 1, "providers": [{ "id", "label", "baseUrl",
  "envKey", "keyRequired", "defaultModels" }] }`. `validatePath` is fixed to
  `/models`; custom providers always use bearer auth and the
  OpenAI-compatible client.
- Provider key setting/removal validates the provider exists in the merged
  registry and returns a clear error for unknown ids.

### Web control panel

- Add `SettingsView` and routes `/settings` and `/p/:projectId/settings`.
  Without a project id, load the first project if one exists; show provider
  settings regardless so a user can configure keys before creating a project.
- Add a Settings button to the active project card and a header link when a
  project is known, alongside the existing navigation.
- Sections:
  1. **Start here** — health/version, checklist for a usable setup (provider
     key present, model chosen, test connection), and links to the relevant
     sections.
  2. **AI providers** — built-in and custom provider cards with configured
     state, source badge, masked key, set/replace key input, remove project key,
     test connection, and a "Where saved" note (`Project .ekatools/.env.local`).
  3. **Custom providers** — form for id, label, base URL, env key, default
     models, key required; edit/delete actions with confirmation; persisted to
     `~/.config/ekatools/providers.json`.
  4. **Models & agent** — planner/executor model inputs with suggestions from
     configured provider default models; agent default/fallback from detected
     adapters plus built-in; adapter availability and isolation acknowledgement
     action.
  5. **Project** — name, base branch, output language, context policy.
  6. **Budget** — tokens per run, USD per day, with plain-language labels.
  7. **Safety policy** — mode plus allow/deny/require-confirmation list editors.
  8. **Preview** — command, port, idle timeout minutes.
  9. **Deploy** — provider, build command, output directory, and a link to the
     existing deploy screen for environment variables.
- Use small shared form primitives in `packages/web/src/components/`:
  auto-save text/number field, auto-save select/toggle, string-list editor,
  save-status line, and provider key form. Keep behavior deterministic and
  testable via pure helpers in `packages/web/src/lib/settings.ts`.
- Cache invalidation after every mutation refreshes config, project, projects,
  providers, and adapters as relevant. On API error keep the user's draft,
  show `ErrorBanner`, and do not claim it was saved.
- Explain sensitive behavior: env vars override project keys; deploy env vars
  stay encrypted in SQLite; keys are never shown again in full.

## Open questions

None. Details left to implementation: exact layout spacing, copy wording, and
whether a section is expanded by default on narrow screens. These do not change
behavior or data contracts.

## Verification

- Core tests for custom provider file parsing/validation/CRUD, merged registry,
  custom provider model parsing, key resolution, and OpenAI-compatible client
  construction.
- Server tests for provider key set/remove, custom provider CRUD, custom
  provider test probe, project-scoped config writes syncing the DB row, and
  validation errors.
- Web tests for route parsing, settings helpers, provider form validation, and
  model suggestion building.
- Update `docs/api.md`, `docs/quickstart.md`, `docs/cli.md` (custom providers
  and web flow), `docs/security.md` (provider file), `docs/deploy.md` if needed,
  `README.md`, `CHANGELOG.md`, and `ROADMAP.md` for 0.2.0. Pass
  `bun scripts/verify-docs.ts`.
- Run lint, typecheck, full tests, E2E, web build, and binary version check.
