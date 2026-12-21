# ekatools Phase 3a — Built-in Agent Runtime (core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the built-in agent loop in `packages/core` (+ shared tool schemas): a fixed 9-tool layer jailed to the task worktree, a policy engine with allow/deny/ask classification and secret redaction, and a run orchestrator that persists runs/run_events/tool_calls, emits normalized `RunEvent`s, and enforces step/budget/wall-clock/stuck-loop guards.

**Architecture:** `packages/shared/src/schemas/tools.ts` defines strict Zod schemas for the 9 tools (plan §18.2) plus a discriminated `ToolCall` union and `toolSchemas` record. `packages/core/src/agent/tools.ts` implements the tools with hard limits (200KB read cap, 1MB write cap, depth ≤4 / 500 entries, 100 search matches, 300s command timeout, 1MB output cap, 600s tests) using `Bun.spawn` with arg arrays, always jailing paths to the worktree. `packages/core/src/agent/policy.ts` classifies commands against `defaultProjectConfig` policy lists (F-11), jails paths, enforces timeouts/output caps, and redacts secrets via `export/secret-scan.ts` patterns. `packages/core/src/agent/loop.ts` is the orchestrator: assembles context (task statement + acceptance criteria never trimmed), calls the LLM, executes tool calls under policy, appends observations, detects completion (finish + diff + verification), guards (maxSteps 40/hard 100, budgetTokens, 30min wall clock, stuck-loop after 3 identical calls), compacts context after 60% window, persists run rows/events/tool calls, commits the worktree, and returns summary + diff stat.

**Tech Stack:** Bun 1.5 `Bun.spawn`/`Bun.spawnSync` (arg arrays, never shell interpolation), git CLI via existing `workspace/git.ts` helpers, SQLite via Kysely (runs/run_events/tool_calls tables already exist from migration 1), Zod 4 strict schemas, Vitest 5. No new dependencies.

**Spec:** `plan.md` (§8 F-09/F-11/F-12/F-17, §11 F-11, §18.2, §18.5, §19, §27 risks R1/R2/R3/R4/R10).

## Global Constraints

- Work ONLY in `packages/core` and `packages/shared`. Do not touch `packages/server`, `packages/web`, `packages/cli`.
- No new dependencies. TypeScript strict + `noUncheckedIndexedAccess`. Biome clean (2-space, 100 width). Never log secret values; redact tool/command output before it enters events, DB rows, or summaries.
- All paths jailed to the worktree: resolve + prefix check; reject absolute paths, `..`, NUL bytes, backslashes, and symlinks that escape the worktree.
- `Bun.spawn` with arg arrays only; never build shell strings from user/model input. Process groups: spawn detached, kill `-pid` group on timeout; SIGTERM then SIGKILL after 5s.
- LLM interface: `LlmClient.generateText` already returns `{text, usage, finishReason}`; the loop parses tool calls from the model text as JSON (`{"tool": "...", "input": {...}}` or an array of them) reusing the same JSON-extraction approach as `agent/runner.ts` + `prompts/engine.extractJson`. No signature change needed; `createFakeLlmClient` is scripted via response strings.
- Runs persist: `runs` row (status/prompt/output tokens/steps/exit/error/timestamps), `run_events` rows with strictly increasing per-run `seq` starting at 1, `tool_calls` rows (decision allow/deny/ask/auto, output redacted, exitCode, durationMs). Events also go to an injectable sink `(event: RunEvent) => void`.
- Completion: agent called `finish` + worktree has changes (≥1 file) + verification command (if configured) exits 0. Agent stops without `finish` → one retry prompt asking for final summary/finish; still nothing → `failed` with `no_completion_signal`. finish without changes (and not a no-op task) → `failed` with `no_changes`.
- Guards: `maxSteps` default 40, hard cap 100 (values above 100 clamp to 100); `budgetTokens` default 200k (halt mid-run when exceeded); per-run wall clock 30 minutes; stuck loop = 3 identical (tool, input) calls with identical results → abort `stuck_loop`.
- Context compaction: after 60% of the context window (est. chars/4), tool observations older than the last 5 steps are replaced with one-line summaries; task statement, acceptance criteria, review notes, and the last 5 observations are never compacted.
- Denied commands produce a `tool.denied` event, a `tool_calls` row with `decision: deny`, and an observation back to the model; they never execute.
- `ask` decisions: in Phase 3a the loop has no interactive UI channel, so `ask` is recorded and denied with reason "requires user confirmation" (auto-deny) unless `onAsk` callback approves it. Default `onAsk` denies.
- Coverage floors (70/70/70/60) still apply project-wide; new modules get explicit tests including branch paths.

## Review Focus

1. **Path jail escapes** — symlinked file inside worktree pointing outside, `a/../../b`, absolute path, NUL byte, Windows-style `..\x`. Every tool and the policy must deny, never touch disk outside worktree. Test in `policy.test.ts` + `tools.test.ts`.
2. **Destructive command patterns** — every deny pattern from `defaultProjectConfig` (`sudo`, `rm -rf /`, `git push --force`, `curl * | sh`), plus confirmation cases (`rm -rf node_modules`, `git reset --hard` → ask) and allow cases (`bun install`, `bun test`, `bun run build`, `npm test`). Also chained commands (`x && rm -rf /`) must be caught segment by segment. Test in `policy.test.ts`.
3. **Secret redaction** — `sk-...`, `ghp_...`, `Bearer ...`, private keys, and known-secret values in tool/command output must be replaced with `[redacted]` before persisting or emitting. Test in `policy.test.ts` and `loop.test.ts`.
4. **Loop determinism** — halt reasons (`budget`, `max_steps`, `wall_clock`, `stuck_loop`, `no_completion_signal`, `no_changes`, `cancelled`) are exact strings; run row + events + tool_calls consistent (seq monotonic, one row per call). Test in `loop.test.ts`.
5. **Context compaction** — acceptance criteria and task statement never trimmed even when compaction triggers; observations older than last 5 steps become one-liners. Test in `loop.test.ts`.

## Tasks

### Task 1: Shared tool schemas (`packages/shared/src/schemas/tools.ts`)

**Files:**
- Create: `packages/shared/src/schemas/tools.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/test/tools-schemas.test.ts`

**Interfaces:**
- `toolNameSchema = z.enum(["read_file","list_dir","search","write_file","edit_file","run_command","run_tests","git_status","finish"])`.
- Safe relative path schema (same rules as `isSafeRelativePath` in workspace schemas: reject absolute, `..`, NUL, backslash, empty; re-exported helper `isSafeToolPath`).
- Strict input schemas:
  - `readFileInputSchema`: `{path, startLine?: int ≥1, endLine?: int ≥1}` with superRefine `endLine >= startLine`.
  - `listDirInputSchema`: `{path (default "."), depth: int 1..4, default 2}`.
  - `searchInputSchema`: `{pattern: nonEmpty ≤200 chars, glob?: string, maxResults: int 1..100 default 50}`.
  - `writeFileInputSchema`: `{path, content: string ≤1_000_000}`.
  - `editFileInputSchema`: `{path, old: nonEmpty string ≤200_000, new: string ≤200_000}`.
  - `runCommandInputSchema`: `{command: nonEmpty string, cwd?: safe relative path, timeout: int 1..300 default 120}`.
  - `runTestsInputSchema`: `{filter?: string ≤200}`.
  - `gitStatusInputSchema`: `{}` (empty strict object).
  - `finishInputSchema`: `{summary: nonEmpty string ≤4000, testsRun: boolean, risks: string[] (each ≤500, max 20)}`.
- `toolInputSchemas` record keyed by tool name; `toolCallSchema = z.strictObject({name: toolNameSchema, input: z.unknown()}).superRefine` validating `input` against the matching schema; `ToolCall = {name, input}` typed via mapped type over the schemas (`ToolCallFor<Name>`), exported `parseToolCall(raw: unknown): ToolCall` throwing `EkaError("VALIDATION_ERROR")` on unknown tool or bad input; `describeToolSchemas(): string` rendering a compact tool list for the system prompt.
- Export from shared index.

- [ ] Step 1: Write failing tests: valid inputs parse; unknown fields rejected; unknown tool rejected; bad inputs rejected (depth 5, timeout 301, oversized content, endLine < startLine, unsafe path, NUL); `parseToolCall` round trip; describe lists all 9 tools.
- [ ] Step 2: Run `bun --bun vitest run packages/shared/test/tools-schemas.test.ts` → RED evidence.
- [ ] Step 3: Implement schemas + exports.
- [ ] Step 4: GREEN; commit `feat(shared): add strict tool call schemas for the built-in agent loop`.

### Task 2: Tool implementations (`packages/core/src/agent/tools.ts`)

**Files:**
- Create: `packages/core/src/agent/tools.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/agent/tools.test.ts`

**Interfaces:**
- Reuse `AgentToolResult {ok, summary, output?, exitCode?}` shape from `agent/runner.ts` (move the interface import; keep `runner.ts` exporting it to avoid breaking existing tests — import from runner or duplicate minimal type locally; prefer importing from `./runner`).
- `createAgentTools(opts: {worktree: string; testCommand?: string; signal?: AbortSignal}): AgentTool[]` returning the 9 tools; `getTool(tools, name)` helper.
- Shared helpers: `resolveInsideWorktree(worktree, relPath): string` (throws `EkaError("POLICY_DENIED")` on escape; checks NUL, absolute, `..`, symlink realpath escape via `realpathSync` when path exists), `capOutput(text, limit)` truncating with `\n...[truncated]` marker.
- Tools:
  - `read_file`: read up to 200KB (bytes); numbered lines `N: content`; optional line range; 20 files per step tracked via a per-step counter reset by `beginStep(tools)`; exceeding returns ok:false summary.
  - `list_dir`: depth ≤4 (schema), max 500 entries; respects ignore rules (skip `node_modules`, `.git`, `.ekatools`, hidden dirs by default); tree output with indentation.
  - `search`: recursive scan of text files (skip binaries/ignored dirs), line matches capped at `maxResults` (schema ≤100), output `path:line: text`.
  - `write_file`: content ≤1MB, mkdir parents, create or overwrite.
  - `edit_file`: exact-string replace; if `old` not found → ok:false "old string not found"; replace first occurrence (count 1); diff (`old`→`new`) ≤200KB; writes file.
  - `run_command`: schema timeout ≤300s; `Bun.spawn` arg-array via `/bin/sh -c`? NO — spawn with `["sh","-lc", command]` would shell-interpolate; use `Bun.spawn(["sh","-c", command])` is still a shell but the command string comes from the model and policy already classified it; plan §18.2 says "Spawn in worktree" and F-09 "arg arrays, never shell-interpolate". Decision: run through `/bin/sh -c` because commands are shell lines like `bun test filter`, but the *policy* classifies the string and no variable interpolation from ekatools is ever embedded. Documented deviation: `sh -c` with the raw command string, cwd jailed inside worktree, env minimal, stdout/stderr piped and capped at 1MB, process-group kill on timeout (detached: true, `process.kill(-pid)`), wall clock via AbortSignal.
  - `run_tests`: detect test command (package.json scripts.test → `bun test`/`npm test`/vitest), 600s cap, optional filter appended as arg; reuse run_command plumbing.
  - `git_status`: `git status --porcelain=v1` + `git diff --stat` via runGit in worktree; read-only.
  - `finish`: returns ok with summary; the loop treats it as the completion signal.

- [ ] Step 1: Write failing tests in temp dirs: read numbered content + range + 200KB cap; list_dir depth/entries cap/ignored dirs; search caps and glob; write + overwrite + 1MB cap; edit exact replace + not-found failure; run_command captures stdout/stderr/exit code + timeout kill + output cap; run_tests detection; git_status read-only; all path escapes throw; finish tool ok.
- [ ] Step 2: RED evidence run.
- [ ] Step 3: Implement tools.
- [ ] Step 4: GREEN; commit `feat(core): implement the nine agent tools with worktree jail and limits`.

### Task 3: Policy engine (`packages/core/src/agent/policy.ts`)

**Files:**
- Create: `packages/core/src/agent/policy.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/agent/policy.test.ts`

**Interfaces:**
- `PolicyDecision {decision: "allow"|"deny"|"ask"; reason: string}` (align with `AgentPolicy` in runner.ts).
- `createPolicy(config: {policy: {allow,deny,requireConfirmation}; knownSecrets?: string[]}): AgentPolicy` — `evaluate(call: {tool, input})`:
  - Non-`run_command`/`run_tests` tools: validate input path(s) against jail (reuse `resolveInsideWorktree`), redact nothing (no output yet) → allow (finish/read/etc. always allowed).
  - `run_command`: split on `&&`, `||`, `;`, `|` and newlines into segments; each segment trimmed and matched:
    - deny patterns from config (`sudo`, `rm -rf /`, `git push --force`, `curl * | sh` with wildcard) → deny with reason naming the pattern.
    - deny built-ins regardless of config: `sudo`, `rm -rf /` (root or `$HOME`), `git push --force`/`-f`, `curl … | sh`/`bash`, `wget … | sh`, `mkfs`, `dd of=/dev/`, `chmod -R 777 /`, `:(){:|:&};:`, env-var exfiltration of `*_TOKEN`/`*_KEY` via `printenv`/`echo $KEY`.
    - requireConfirmation patterns (`rm -rf node_modules`, `git reset --hard`) → ask.
    - allowlist match (`bun install`, `bun test`, `bun run build`, `npm test`) → allow.
    - otherwise: standard mode default allow for non-matching commands? NO — plan F-11: allowlist/denylist; default for unlisted = deny in `strict` mode, allow with reason "not in lists" in `standard`, allow in `permissive`. Accept a `mode` (default "standard").
  - timeout > 300 → deny; `run_tests` timeout handled in tools (600s cap).
- `redactSecrets(text, knownSecrets?)`: replace secret-pattern matches (reuse `SECRET_PATTERNS` logic from `export/secret-scan.ts` — export the patterns or a `redactSecrets` from there; prefer adding `redactSecrets` to secret-scan and reusing) with `[redacted]`; also replace known secret values.
- Every deny reason is safe to log (never includes secret values).

- [ ] Step 1: Failing tests: every deny pattern (sudo, rm -rf /, git push --force, curl|sh, wget|sh, chained `bun test && rm -rf /`), confirmation (rm -rf node_modules, git reset --hard → ask), allow (bun install/test/run build/npm test), path escapes (../outside, absolute, NUL, symlink escape), timeout >300 deny, unknown command in strict vs standard mode, secret redaction (sk-, ghp_, Bearer, private key, known value), redaction applied to command output in tool results.
- [ ] Step 2: RED run.
- [ ] Step 3: Implement.
- [ ] Step 4: GREEN; commit `feat(core): add agent tool policy with command classification, path jail and secret redaction`.

### Task 4: Run orchestrator (`packages/core/src/agent/loop.ts`)

**Files:**
- Create: `packages/core/src/agent/loop.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/agent/loop.test.ts`

**Interfaces:**
- `RunAgentInput {db; project: ProjectRow; task: TaskDto; runId: string; worktree: string; llm: LlmClient; policy: AgentPolicy; tools: AgentTool[]; budget: {tokens: number; steps: number}; contextWindowChars?: number; verificationCommand?: string; reviewNotes?: string[]; signal?: AbortSignal; onEvent?: (e: RunEvent) => void; onAsk?: (call) => Promise<boolean>; now?: () => Date}`.
- `RunAgentResult {status: "succeeded"|"failed"|"cancelled"; reason?: string; summary: string; diffStat: DiffStat; usage: {promptTokens, outputTokens}; steps: number; haltReason?: "budget"|"max_steps"|"wall_clock"|"stuck_loop"|"no_completion_signal"|"no_changes"|"verification_failed"|"cancelled"}`.
- `runAgentLoop(input): Promise<RunAgentResult>`:
  1. Insert run row status running; emit `run.started`.
  2. Assemble context: task statement (title+description) + acceptance criteria (never trimmed) + review notes + project conventions (from project config conventions setting if present; else stack summary from detection + repo map via list_dir depth 2) + task filesHint contents (capped) + recent tool observations.
  3. Loop per step: build prompt (context + observation log), `llm.generateText`, parse tool calls (JSON object or array; reuse extraction similar to prompts/engine); no tool calls and no finish → count as final-text; if agent stops without finish → one retry ("provide finish or continue"); if still no finish → fail `no_completion_signal`.
  4. For each call: validate schema (invalid → schema-error observation, one repair), policy.evaluate; deny → `tool.denied` event + tool_calls row + denial observation; ask → onAsk (default deny) then same path; allow → execute tool, emit `tool.call`/`tool.result`, persist tool_calls row, append observation (redacted, capped).
  5. finish call → mark finishSeen, record summary; loop exits after the step; then check worktree diff (computeTaskDiff-style: git status/diff stat in worktree); no changes → fail `no_changes` (unless task marked noOp); verificationCommand configured → run it in worktree (300s cap), non-zero → fail `verification_failed`; else commit worktree changes (`git add -A` + commit message `feat: <taskId> <title>` via runGit) and emit `run.finished` with diffStat.
  6. Guards after each step: budgetTokens exceeded → emit `budget.warning` then fail `budget`; steps > maxSteps → `max_steps`; wall clock > 30min → `wall_clock`; signal aborted → cancel kill children, `cancelled`; stuck loop detection: same (tool, JSON input, result summary) 3 consecutive times → `stuck_loop`.
  7. Compaction: after each step, if estimated context chars > 60% of contextWindowChars (default 200_000*4), replace observations older than the last 5 steps with one-line summaries; never trim task statement, acceptance criteria, review notes.
  8. Update run row: status, prompt/output tokens (sum of usage), steps, exit code, error, finished_at. All events get seq from a monotonic per-run counter persisted via run_events rows.

- [ ] Step 1: Failing tests with scripted FakeLlmClient + temp git repo + worktree: happy path (write_file → finish → commit exists, diffStat>0, run row succeeded, events seq 1..N, tool_calls rows); finish without changes → `no_changes`; no finish → retry then `no_completion_signal`; budget halt (usage budget 5 tokens); step limit halt (maxSteps 2); stuck loop (3 identical read_file calls → `stuck_loop`); denied command (`rm -rf /` → tool.denied event, no execution); context compaction (small contextWindowChars → old observations summarized, acceptance criteria still present in final prompt); cancellation via AbortSignal mid-run → `cancelled` and run row cancelled; verification failure → `verification_failed`; onAsk deny path.
- [ ] Step 2: RED run.
- [ ] Step 3: Implement loop.
- [ ] Step 4: GREEN; commit `feat(core): add built-in agent run orchestrator with guards, persistence and events`.

### Task 5: Wire exports + full verification

**Files:**
- Modify: `packages/core/src/index.ts` (export agent modules)
- Test: full suites.

- [ ] Step 1: Add exports `./agent/tools`, `./agent/policy`, `./agent/loop` (runner.ts already exported? check — it is not in index; add it too for coherence).
- [ ] Step 2: `bun --bun vitest run packages/core packages/shared` green.
- [ ] Step 3: `bun run typecheck` exit 0.
- [ ] Step 4: `bun run lint` 0 errors.

## Verification Gate

- `bun --bun vitest run packages/core packages/shared` green.
- `bun run typecheck` exit 0.
- `bun run lint` 0 errors.
- RED evidence recorded per task (failing test output before implementation).
- Report files created/modified, test counts, deviations. Do NOT commit to main; commits are per-task as listed (branch work is the controller's call).
