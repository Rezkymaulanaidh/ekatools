# Web Control Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship ekatools 0.2.0 with a beginner-friendly web control panel that edits every project/system setting and persists each change to disk immediately.

**Architecture:** Extend the shared provider registry in `packages/core` to merge built-in providers with a global custom-provider JSON file, then expose project-scoped config and provider key/custom-provider routes on the Hono server. Add a `/settings` and `/p/:projectId/settings` React route with auto-saving controls and plain-language help.

**Tech Stack:** Bun, TypeScript strict, Hono, Zod, Vitest, React 18, React Query, Tailwind, Vite 6.

**Spec:** `docs/superpowers/specs/2026-12-24-web-control-panel-design.md`

## Global Constraints

- No new runtime dependencies.
- Never return plaintext API keys from any route; only masked statuses.
- All project settings writes go to `.ekatools/project.json`; provider keys go to `.ekatools/.env.local` mode `0600`; custom providers go to `~/.config/ekatools/providers.json` mode `0600`.
- Keep existing `/api/config` and `/api/providers` responses backward-compatible (new `ProviderInfo` fields are additive).
- No subagents; execute natively.
- Version bump to `0.2.0` in root, all `packages/*`, fixtures, and `APP_VERSION`; use `APP_VERSION` in tests.
- Final reports in Indonesian; code/docs in English.

## Review Focus

- Invalid custom provider id/envKey/baseUrl/duplicate id: expect `400 VALIDATION_FAILED`, no file mutation.
- Provider key submitted for unknown provider or custom provider without project: expect clear `404`/`400`, never writes wrong env file.
- Corrupt or unreadable custom providers file: expect safe fallback to built-ins instead of crashing provider listing.
- Concurrent auto-save edits (text debounce + select change): last edit wins and invalidated queries refresh without losing draft on error.
- Provider test failure with echoed secret: response must redact the secret and keep the existing error code/status shape.

---

### Task 1: Core provider registry and custom provider store

**Files:**
- Create: `packages/core/src/config/custom-providers.ts`
- Modify: `packages/core/src/config/secrets.ts`
- Modify: `packages/core/src/llm/providers.ts`
- Modify: `packages/core/src/llm/router.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/config/custom-providers.test.ts`
- Test: `packages/core/test/config/secrets.test.ts`
- Test: `packages/core/test/llm/providers.test.ts`

**Interfaces:**
- Consumes: existing `ProviderSpec`, `PROVIDER_SPECS`, `maskSecret`, env-file helpers.
- Produces:
  - `CustomProviderInput = { id: string; label: string; baseUrl: string; envKey: string; keyRequired: boolean; defaultModels: string[] }`
  - `customProvidersPath(homeDir: string): string`
  - `readCustomProviders(homeDir: string): CustomProviderSpec[]`
  - `writeCustomProviders(homeDir: string, providers: CustomProviderSpec[]): void`
  - `addCustomProvider(homeDir: string, input: CustomProviderInput): CustomProviderSpec`
  - `updateCustomProvider(homeDir: string, id: string, input: CustomProviderInput): CustomProviderSpec`
  - `removeCustomProvider(homeDir: string, id: string): boolean`
  - `getProviderSpecs(homeDir: string): Record<string, ProviderSpec>` (built-ins first, then valid custom entries)
  - `getProviderSpec(id: string, homeDir: string): ProviderSpec | undefined`
  - Existing `resolveApiKey`, `setProviderKey`, `removeProviderKey`, `listProviderKeyStatus` accept optional `homeDir` resolution and custom provider ids.
  - `parseModelString(model, homeDir?)` validates custom ids too; `createLlmClient` builds OpenAI-compatible client for custom providers with `baseUrl` + resolved key.
  - `resolveModelName` auto-picks custom providers after built-ins when `keyRequired === false` or a key resolves.

- [ ] **Step 1: Write failing tests** for custom provider CRUD (file mode `0600`, atomic rewrite, duplicate built-in/id collision, invalid id/envKey/baseUrl rejected, invalid JSON ignored), merged provider statuses, and custom model parsing/client creation.
- [ ] **Step 2: Run tests** (`bun --bun vitest run packages/core/test/config/custom-providers.test.ts packages/core/test/config/secrets.test.ts packages/core/test/llm/providers.test.ts --no-coverage`) and confirm failure.
- [ ] **Step 3: Implement** custom-provider store with Zod validation; refactor `secrets.ts` helpers to resolve spec through `getProviderSpecSpec(id, homeDir)`; update LLM provider/router to consult the merged registry; export new module from `core/src/index.ts`.
- [ ] **Step 4: Run core tests** and confirm pass.
- [ ] **Step 5: Commit** (`feat(core): support custom AI providers`).

### Task 2: Shared provider info and request schemas

**Files:**
- Modify: `packages/shared/src/types.ts`
- Modify: `packages/shared/src/schemas/api.ts`
- Test: existing server/core tests cover schema parsing; add schema assertions to `packages/server/test/providers.test.ts` or a new `packages/shared/test` only if pattern exists.

**Interfaces:**
- Produces `ProviderInfo` fields: `label: string`, `custom: boolean`, `keyRequired: boolean`, `baseUrl: string`, `validatePath: string` added to existing fields.
- Produces `customProviderInputSchema` (`strictObject` matching `CustomProviderInput` with id/envKey regexes, URL validation, label 1–80, defaultModels string array), `setProviderKeyRequestSchema = strictObject({ key: z.string().trim().min(1) })`, `providerTestRequestSchema = strictObject({ baseUrl: z.string().url().optional(), apiKey: z.string().min(1).optional() }).partial()` only if needed; otherwise testing uses stored key.
- Update `updateConfigRequestSchema` only if missing fields needed by control panel (all existing project fields already present).

- [ ] **Step 1: Update shared types/schemas** preserving existing exported names and shapes.
- [ ] **Step 2: Run typecheck** and fix all consumers of `ProviderInfo` and provider spec changes.
- [ ] **Step 3: Commit** (`feat(shared): extend provider and settings schemas`).

### Task 3: Server provider key/custom routes and project-scoped config

**Files:**
- Modify: `packages/server/src/routes/providers.ts`
- Modify: `packages/server/src/routes/config.ts`
- Modify: `packages/server/src/routes/projects.ts` (if helper reuse needed)
- Modify: `packages/server/src/routes/context.ts` (only if context needs nothing new; `homeDir` already exists)
- Test: `packages/server/test/providers.test.ts`
- Test: `packages/server/test/config.test.ts` (create)
- Test: `packages/server/test/helpers.ts` (extend env/home isolation only if needed)

**Interfaces:**
- Consumes `getProviderSpecs`, custom CRUD, `setProviderKey`, `removeProviderKey`, `listProviderKeyStatus`, `requireProjectById`.
- Produces:
  - `GET /api/providers?projectId=<id>` lists built-ins + custom with selected project root.
  - `PUT /api/providers/:id/key` body `{key}` → writes project `.env.local`, returns `{ provider: <masked ProviderInfo>, providers: ProviderInfo[] }` or existing simple `{masked}`? Use `{ provider, providers }`; document exact shape.
  - `DELETE /api/providers/:id/key` → removes from project `.env.local`, returns `{ removed: boolean, providers: ProviderInfo[] }`.
  - `POST /api/providers/custom` body `CustomProviderInput` → `201 { provider: ProviderInfo, providers: ProviderInfo[] }`.
  - `PUT /api/providers/custom/:id` → `200 { provider, providers }`.
  - `DELETE /api/providers/custom/:id` → `200 { removed: true }`; `404` unknown.
  - `POST /api/providers/:id/test` supports custom and optional `?projectId=`.
  - `GET/PUT /api/projects/:id/config` reads/writes project's configured root and syncs DB row (`name`, `baseBranch`, `outputLanguage`, `modelDefault`) after write; returns `{ config }`.
- All validation errors use existing error helper shape (`VALIDATION_FAILED`, status 400); unknown provider `404 NOT_FOUND`; missing key test `401 AUTH_MISSING_KEY`.
- Provider test for custom: GET `<baseUrl>/models` with `Authorization: Bearer <key>` when key present; redact secret in failures; 5s timeout preserved.

- [ ] **Step 1: Write failing route tests** covering masked listing (8 providers after one custom), key set/remove writes/removes `.env.local` with mode `0600`, never leaks plaintext, custom CRUD persists file, duplicate/collision rejected, custom test request URL/header and redaction, project config PUT updates `.ekatools/project.json` and DB project row, `/api/config` backward compatibility.
- [ ] **Step 2: Run server tests** and confirm failure.
- [ ] **Step 3: Implement routes** and register order so `/custom` does not collide with `/:id` (place custom routes before parameterized id routes).
- [ ] **Step 4: Run server tests** and confirm pass.
- [ ] **Step 5: Commit** (`feat(server): add provider keys, custom providers, and project config routes`).

### Task 4: Web settings API hooks, helpers, and routing

**Files:**
- Modify: `packages/web/src/lib/queries.ts`
- Create: `packages/web/src/lib/settings.ts` (pure helpers: route/query key/labels/validation/draft formatting)
- Modify: `packages/web/src/app.tsx`
- Modify: `packages/web/src/components/Layout.tsx`
- Modify: `packages/web/src/routes/ProjectOverview.tsx`
- Test: `packages/web/test/settings.test.ts`

**Interfaces:**
- Produces route kind `{ name: "settings"; projectId: string | null }`; `parseRoute("/settings")` and `parseRoute("/p/p1/settings")`.
- Produces hooks:
  - `useProviders(projectId?: string)`
  - `useSetProviderKeyMutation(projectId?: string)`
  - `useRemoveProviderKeyMutation(projectId?: string)`
  - `useCreateCustomProviderMutation()`, `useUpdateCustomProviderMutation()`, `useDeleteCustomProviderMutation()`
  - `useTestProviderMutation(projectId?: string)`
  - `useProjectConfig(projectId: string)`, `useUpdateProjectConfigMutation(projectId: string)`
  - Keep `useConfig` / `useUpdateConfigMutation` for existing consumers.
- Produces pure helpers for parsing provider errors, custom provider form validation, and settings section metadata; unit-tested in `web/test/settings.test.ts`.

- [ ] **Step 1: Write failing web helper tests** for settings route parsing/helpers.
- [ ] **Step 2: Implement helpers/routing/hooks**, add Settings buttons in header and project card; keep existing routes working.
- [ ] **Step 3: Run web tests and typecheck**.
- [ ] **Step 4: Commit** (`feat(web): add control panel routes and data hooks`).

### Task 5: Web control panel UI

**Files:**
- Create: `packages/web/src/routes/SettingsView.tsx`
- Create: `packages/web/src/components/settings/` components as needed (keep focused: could keep in one/two files if ~400 lines)
- Modify: `packages/web/src/styles/index.css` only for small utilities if existing classes insufficient
- Test: extend `packages/web/test/settings.test.ts` for any pure view-model helpers (e.g. provider display copy, masked key hint, config patch builders)
- Modify: `packages/web/src/app.tsx` render SettingsView

**Interfaces:**
- SettingsView reads `useProjects`, selects route project id or first project, and shows:
  1. Start here onboarding card (what ekatools does, 3 steps, session token hint).
  2. AI providers: per-provider status chip, label, envKey, baseUrl, masked key, key input + Save key + Remove key, Test connection; supports no-project state for provider keys (hides project write when no project? show notice to create a project for project-scoped key storage; allow viewing/testing? Keep key writes disabled with clear explanation if no project selected).
  3. Custom providers: add/edit/delete form (label, id, base URL, env key name, key required toggle, default models comma list, help text explaining OpenAI-compatible `/models`).
  4. Models & agent: default model, planner/executor, fallback list, agent default, context policy.
  5. Project: name, base branch, output language.
  6. Budget: tokens per run, USD per day, with plain-language hint.
  7. Safety policy: mode select, allow/deny/require-confirmation textarea or list editor, with examples and warning.
  8. Preview: command, port, idle timeout minutes.
  9. Deploy: provider select + link/button to existing Deploy route for encrypted env vars; note env vars are stored encrypted in SQLite, not in plaintext files.
- Auto-save behavior:
  - text/number changes update local draft immediately, debounce 500ms or save on blur; select/toggle/list actions save immediately.
  - show `Saving…`, `Saved`, or error banner with retry; keep draft on failure.
  - invalidate `config`, `project-config`, `project`, `projects`, `providers`, `adapters` after successful relevant mutations.
  - never display plaintext key after save; clear input on success.
- Beginner-friendly copy uses plain language and short helper text per field.

- [ ] **Step 1: Write failing pure helper tests** for config patch builders/list parsing and error/draft helpers.
- [ ] **Step 2: Implement SettingsView and components** using existing visual system (`.eka-card`, `.eka-button`, `.eka-chip`, `.eka-kicker`).
- [ ] **Step 3: Run web tests, typecheck, lint, build web**.
- [ ] **Step 4: Commit** (`feat(web): build beginner-friendly control panel`).

### Task 6: Docs, version 0.2.0, release notes, verification

**Files:**
- Modify: `package.json`, `packages/*/package.json`, `test-fixtures/*/package.json`, `packages/shared/src/constants.ts`, `bun.lock` via install
- Modify: `CHANGELOG.md`, `README.md`, `ROADMAP.md`, `docs/api.md`, `docs/security.md`, `docs/cli.md` if needed, `docs/release-checklist.md` if stale, `plan.md` only if contradicting
- Test: full suite

**Interfaces:**
- Controlled by user: version bump, docs updates, final verification and report.

- [ ] **Step 1: Update docs** for settings routes, new APIs, custom provider file location/security, 0.2.0 scope, and changelog.
- [ ] **Step 2: Bump version** to `0.2.0` across manifests and `APP_VERSION`; run `bun install` to refresh lockfile.
- [ ] **Step 3: Run full verification**: `bun run lint`, `bun run typecheck`, `bun --bun vitest run --coverage`, `bun run test:e2e` if feasible, `bun run build:web`, `bun scripts/verify-docs.ts`, `bunx biome check`.
- [ ] **Step 4: Commit** (`chore(release): 0.2.0 with web control panel`), leave tagging/pushing to user unless asked.
