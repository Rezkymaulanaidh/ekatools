import {
  type ProjectConfig,
  type ProviderInfo,
  type UpdateConfigRequest,
  VISION_FAMILY_GUIDANCE,
  type VisionOverride,
} from "@ekatools/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { BUILTIN_AGENT_ID, selectAdapters } from "../../lib/adapters";
import { visionOverridePatch, visionOverrideSummary } from "../../lib/live-screen";
import { useAdapters, useUpdateProjectConfigMutation } from "../../lib/queries";
import {
  formatModelList,
  mergeSettingsPatch,
  modelOptionsFromProviders,
  parseCustomModels,
  parseEnvAllowlist,
  parseLineList,
  parseNullableText,
  parsePositiveInt,
  parsePositiveNumber,
} from "../../lib/settings";
import { ErrorBanner } from "../ErrorBanner";
import { CategorySelect } from "../projects/CategorySelect";
import { TagEditor } from "../projects/TagEditor";
import { DesignGuideSection } from "./DesignGuideSection";

export interface ProjectSettingsFormProps {
  projectId: string;
  config: ProjectConfig;
  providers: ProviderInfo[];
  onNavigate: (path: string) => void;
}

type SaveStatus =
  { state: "idle" } | { state: "saving" } | { state: "saved" } | { state: "error"; error: unknown };

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: Field wraps a single form control supplied by the caller.
    <label className="block">
      <span className="eka-label block pb-1">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs leading-relaxed text-muted">{hint}</span> : null}
    </label>
  );
}

const MODEL_HELPER =
  "Use provider/model, for example openai/gpt-4.1. Leave empty to pick automatically.";

export function ProjectSettingsForm({
  projectId,
  config,
  providers,
  onNavigate,
}: ProjectSettingsFormProps) {
  const [draft, setDraft] = useState<ProjectConfig>(config);
  const [status, setStatus] = useState<SaveStatus>({ state: "idle" });
  const [tokensText, setTokensText] = useState(String(config.budget.tokensPerRun));
  const [usdText, setUsdText] = useState(String(config.budget.usdPerDay));
  const [idleText, setIdleText] = useState(String(config.preview.idleTimeoutMinutes));
  const [portText, setPortText] = useState(
    config.preview.port === null ? "" : String(config.preview.port),
  );
  const [fallbackText, setFallbackText] = useState(formatModelList(config.agent.fallback));
  const [allowText, setAllowText] = useState(config.policy.allow.join("\n"));
  const [denyText, setDenyText] = useState(config.policy.deny.join("\n"));
  const [requireText, setRequireText] = useState(config.policy.requireConfirmation.join("\n"));
  const [envAllowlistText, setEnvAllowlistText] = useState(config.sandbox.envAllowlist.join("\n"));
  const executorModel = draft.model.executor?.trim() || null;
  const liveScreenSummary = visionOverrideSummary(executorModel, draft.liveScreen.visionOverride);

  const pendingRef = useRef<UpdateConfigRequest | null>(null);
  const failedRef = useRef<UpdateConfigRequest | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);
  const mutation = useUpdateProjectConfigMutation(projectId);
  const adaptersQuery = useAdapters();
  const adapters = adaptersQuery.data?.adapters ?? [];
  const { available } = selectAdapters(adapters);
  const agentChoices = Array.from(
    new Set([BUILTIN_AGENT_ID, ...available.map((adapter) => adapter.id), draft.agent.default]),
  );
  const modelOptions = modelOptionsFromProviders(providers);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  async function saveNow() {
    if (inFlightRef.current) return;
    const patch = pendingRef.current;
    if (patch === null) return;
    pendingRef.current = null;
    inFlightRef.current = true;
    setStatus({ state: "saving" });
    try {
      await mutation.mutateAsync(patch);
      failedRef.current = null;
      setStatus({ state: "saved" });
    } catch (caught) {
      const combined =
        pendingRef.current === null ? patch : mergeSettingsPatch(patch, pendingRef.current);
      pendingRef.current = null;
      failedRef.current = combined;
      setStatus({ state: "error", error: caught });
    } finally {
      inFlightRef.current = false;
      if (pendingRef.current !== null && failedRef.current === null) void saveNow();
    }
  }

  function queuePatch(patch: UpdateConfigRequest, immediate = false) {
    const mergedWithFailed = failedRef.current
      ? mergeSettingsPatch(failedRef.current, patch)
      : patch;
    failedRef.current = null;
    pendingRef.current = pendingRef.current
      ? mergeSettingsPatch(pendingRef.current, mergedWithFailed)
      : mergedWithFailed;
    setStatus({ state: "saving" });
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (immediate) {
      void saveNow();
    } else {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void saveNow();
      }, 500);
    }
  }

  function flush() {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (pendingRef.current !== null) void saveNow();
  }

  function retry() {
    if (failedRef.current === null) return;
    pendingRef.current = failedRef.current;
    failedRef.current = null;
    setStatus({ state: "saving" });
    void saveNow();
  }

  const tokensInvalid = parsePositiveInt(tokensText) === null;
  const usdInvalid = parsePositiveNumber(usdText) === null;
  const idleInvalid = parsePositiveInt(idleText) === null;
  const portInvalid = portText.trim().length > 0 && parsePositiveInt(portText) === null;
  const parsedEnvAllowlist = parseEnvAllowlist(envAllowlistText);
  const sandboxImageInvalid =
    draft.sandbox.mode === "docker" && draft.sandbox.image.trim().length === 0;
  const sandboxError =
    parsedEnvAllowlist.error ??
    (sandboxImageInvalid ? "Image is required when sandbox mode is Docker." : null);

  const updateText = (apply: () => void, patch: UpdateConfigRequest, immediate = false) => {
    apply();
    queuePatch(patch, immediate);
  };

  const commitSandbox = (
    nextSandbox: ProjectConfig["sandbox"],
    parsedEnv = parsedEnvAllowlist,
    immediate = true,
  ) => {
    setDraft((current) => ({ ...current, sandbox: nextSandbox }));
    if (parsedEnv.error !== null) return;
    const image = nextSandbox.image.trim();
    if (nextSandbox.mode === "docker" && image.length === 0) return;
    queuePatch(
      {
        sandbox: {
          mode: nextSandbox.mode,
          image,
          network: nextSandbox.network,
          envAllowlist: parsedEnv.values,
        },
      },
      immediate,
    );
  };

  return (
    <div id="project-settings" className="scroll-mt-24 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3.5">
        <div>
          <p className="eka-kicker">Project settings</p>
          <p className="mt-1 text-xs text-muted">
            Changes save automatically to .ekatools/project.json for this project.
          </p>
        </div>
        <SaveIndicator status={status} onRetry={retry} />
      </div>

      <datalist id="eka-model-options">
        {modelOptions.map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>

      <section
        id="models-agent"
        className="eka-card eka-settings-section scroll-mt-24 space-y-3 p-5"
      >
        <div>
          <p className="eka-kicker">Models &amp; agent</p>
          <h2 className="mt-1 font-display text-2xl text-ink">Choose how work gets done</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Leave models empty and ekatools will use the first AI provider that has a key.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Planner model" hint={MODEL_HELPER}>
            <input
              className="eka-input font-mono"
              list="eka-model-options"
              value={draft.model.planner ?? ""}
              placeholder="auto"
              onChange={(event) => {
                const value = parseNullableText(event.target.value);
                updateText(
                  () =>
                    setDraft((current) => ({
                      ...current,
                      model: { ...current.model, planner: value },
                    })),
                  { model: { planner: value } },
                );
              }}
              onBlur={flush}
            />
          </Field>
          <Field label="Executor model" hint={MODEL_HELPER}>
            <input
              className="eka-input font-mono"
              list="eka-model-options"
              value={draft.model.executor ?? ""}
              placeholder="auto"
              onChange={(event) => {
                const value = parseNullableText(event.target.value);
                updateText(
                  () =>
                    setDraft((current) => ({
                      ...current,
                      model: { ...current.model, executor: value },
                    })),
                  { model: { executor: value } },
                );
              }}
              onBlur={flush}
            />
          </Field>
          <Field
            label="Default agent"
            hint="Built-in uses the local model client. External adapters run their own CLI; keep them isolated."
          >
            <select
              className="eka-select"
              value={draft.agent.default}
              onChange={(event) => {
                const value = event.target.value;
                updateText(
                  () =>
                    setDraft((current) => ({
                      ...current,
                      agent: { ...current.agent, default: value },
                    })),
                  { agent: { default: value } },
                  true,
                );
              }}
            >
              {agentChoices.map((id) => (
                <option key={id} value={id}>
                  {id === BUILTIN_AGENT_ID ? "Built-in agent" : id}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Context policy" hint="How much project context is sent to the model.">
            <select
              className="eka-select"
              value={draft.contextPolicy}
              onChange={(event) => {
                const value = event.target.value as ProjectConfig["contextPolicy"];
                updateText(
                  () => setDraft((current) => ({ ...current, contextPolicy: value })),
                  { contextPolicy: value },
                  true,
                );
              }}
            >
              <option value="minimal">Minimal — smallest prompts</option>
              <option value="standard">Standard — balanced (default)</option>
              <option value="full">Full — most context</option>
            </select>
          </Field>
        </div>
        <Field
          label="Fallback agents"
          hint="One agent id per line or separated by commas. Used when the default agent is unavailable."
        >
          <textarea
            className="eka-textarea font-mono"
            value={fallbackText}
            onChange={(event) => {
              const value = event.target.value;
              setFallbackText(value);
              queuePatch({ agent: { fallback: parseCustomModels(value) } });
            }}
            onBlur={flush}
          />
        </Field>
      </section>

      <section
        id="live-screen"
        className="eka-card eka-settings-section eka-settings-feature scroll-mt-24 space-y-4 p-5"
      >
        <div>
          <p className="eka-kicker">Live screen</p>
          <h2 className="mt-1 font-display text-2xl text-ink">Shared tab vision</h2>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            Let the chat assistant see a browser tab you explicitly share. Frames stay in memory and
            are never saved, logged, audited, or exported.
          </p>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-line bg-canvas p-3.5">
            <p className="eka-label">Executor model</p>
            <p className="mt-1 break-words font-mono text-xs text-ink">
              {executorModel ?? "Auto — first configured model"}
            </p>
            <p className="mt-1.5 text-xs text-muted">
              {liveScreenSummary.supported
                ? `Frames can be sent (${liveScreenSummary.reason.replaceAll("_", " ")}).`
                : "Frames are not currently enabled."}
            </p>
          </div>
          <Field
            label="Vision support override"
            hint="Auto uses model-capability detection. Enable only when a custom model accepts image input."
          >
            <select
              className="eka-select"
              value={draft.liveScreen.visionOverride}
              onChange={(event) => {
                const value = event.target.value as VisionOverride;
                updateText(
                  () =>
                    setDraft((current) => ({
                      ...current,
                      liveScreen: { visionOverride: value },
                    })),
                  visionOverridePatch(value),
                  true,
                );
              }}
            >
              <option value="auto">Auto — detect from model name</option>
              <option value="enabled">Enabled — send frames anyway</option>
              <option value="disabled">Disabled — hide live screen</option>
            </select>
          </Field>
        </div>
        {liveScreenSummary.warning ? (
          <div className="rounded-xl border border-status-warn-border bg-status-warn-bg px-3.5 py-2.5 text-xs leading-relaxed text-status-warn-text">
            {liveScreenSummary.warning}
          </div>
        ) : null}
        <div className="rounded-xl border border-line bg-canvas p-3.5">
          <p className="eka-label">Recognized vision-capable model families</p>
          <ul className="mt-2 grid gap-1.5 text-xs text-muted sm:grid-cols-2">
            {VISION_FAMILY_GUIDANCE.map((entry) => (
              <li key={entry.family}>
                <span className="font-medium text-ink">{entry.family}</span>: {entry.models}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs leading-relaxed text-muted">
          Live screen works only in browsers that support tab capture. The selected AI provider
          receives fresh JPEG frames while sharing is active. Frames are not saved by ekatools.
        </p>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section id="project" className="eka-card eka-settings-section scroll-mt-24 space-y-3 p-5">
          <div>
            <p className="eka-kicker">Project</p>
            <h2 className="mt-1 font-display text-2xl text-ink">Name and language</h2>
          </div>
          <Field label="Project name">
            <input
              className="eka-input"
              value={draft.name}
              onChange={(event) => {
                const value = event.target.value;
                setDraft((current) => ({ ...current, name: value }));
                if (value.trim().length > 0) queuePatch({ name: value.trim() });
              }}
              onBlur={flush}
            />
          </Field>
          <Field label="Base branch" hint="Git branch that tasks and worktrees start from.">
            <input
              className="eka-input font-mono"
              value={draft.baseBranch}
              onChange={(event) => {
                const value = event.target.value;
                setDraft((current) => ({ ...current, baseBranch: value }));
                if (value.trim().length > 0) queuePatch({ baseBranch: value.trim() });
              }}
              onBlur={flush}
            />
          </Field>
          <Field label="Output language" hint="Language for plans, tasks, and generated docs.">
            <select
              className="eka-select"
              value={draft.outputLanguage}
              onChange={(event) => {
                const value = event.target.value as ProjectConfig["outputLanguage"];
                updateText(
                  () => setDraft((current) => ({ ...current, outputLanguage: value })),
                  { outputLanguage: value },
                  true,
                );
              }}
            >
              <option value="en">English</option>
              <option value="id">Indonesian</option>
              <option value="auto">Auto</option>
            </select>
          </Field>
        </section>

        <section
          id="organization"
          className="eka-card eka-settings-section eka-settings-feature scroll-mt-24 space-y-3 p-5"
        >
          <div>
            <p className="eka-kicker">Organization</p>
            <h2 className="mt-1 font-display text-xl font-medium text-ink">Category and tags</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Group this project in the workspace and make it easier to filter and search.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <CategorySelect
              id="project-category-setting"
              value={draft.category}
              onChange={(value) => {
                setDraft((current) => ({ ...current, category: value }));
                queuePatch({ category: value });
              }}
            />
            <TagEditor
              id="project-tags-setting"
              tags={draft.tags}
              onChange={(tags) => {
                setDraft((current) => ({ ...current, tags }));
                queuePatch({ tags });
              }}
            />
          </div>
        </section>

        <DesignGuideSection projectId={projectId} />

        <section id="budget" className="eka-card eka-settings-section scroll-mt-24 space-y-3 p-5">
          <div>
            <p className="eka-kicker">Budget</p>
            <h2 className="mt-1 font-display text-2xl text-ink">Keep spending predictable</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Limits are checked before a run starts. A run stops when either limit is reached.
            </p>
          </div>
          <Field label="Tokens per run" hint="Maximum tokens a single task run may use.">
            <input
              type="number"
              min={1}
              className="eka-input font-mono"
              value={tokensText}
              onChange={(event) => {
                const value = event.target.value;
                setTokensText(value);
                const parsed = parsePositiveInt(value);
                if (parsed !== null) queuePatch({ budget: { tokensPerRun: parsed } });
              }}
              onBlur={flush}
            />
            {tokensInvalid ? (
              <span className="mt-1 block text-xs text-status-danger-text">
                Enter a positive whole number.
              </span>
            ) : null}
          </Field>
          <Field
            label="USD per day"
            hint="Daily spending cap across runs. Use a small number while testing."
          >
            <input
              type="number"
              min={0.01}
              step="0.01"
              className="eka-input font-mono"
              value={usdText}
              onChange={(event) => {
                const value = event.target.value;
                setUsdText(value);
                const parsed = parsePositiveNumber(value);
                if (parsed !== null) queuePatch({ budget: { usdPerDay: parsed } });
              }}
              onBlur={flush}
            />
            {usdInvalid ? (
              <span className="mt-1 block text-xs text-status-danger-text">
                Enter a number greater than 0.
              </span>
            ) : null}
          </Field>
        </section>
      </div>

      <section id="safety" className="eka-card eka-settings-section scroll-mt-24 space-y-3 p-5">
        <div>
          <p className="eka-kicker">Safety policy</p>
          <h2 className="mt-1 font-display text-2xl text-ink">Allow, block, or ask first</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Policy mode sets the default strictness. Put one command pattern per line.
          </p>
        </div>
        <Field label="Mode" hint="Strict blocks more actions; permissive asks less often.">
          <select
            className="eka-select"
            value={draft.policy.mode}
            onChange={(event) => {
              const value = event.target.value as ProjectConfig["policy"]["mode"];
              updateText(
                () =>
                  setDraft((current) => ({
                    ...current,
                    policy: { ...current.policy, mode: value },
                  })),
                { policy: { mode: value } },
                true,
              );
            }}
          >
            <option value="strict">Strict — safest</option>
            <option value="standard">Standard — recommended</option>
            <option value="permissive">Permissive — trusts the agent more</option>
          </select>
        </Field>
        <div className="grid gap-3 lg:grid-cols-3">
          <Field label="Allow" hint="Commands that may run without asking. Example: bun test">
            <textarea
              className="eka-textarea font-mono"
              value={allowText}
              onChange={(event) => {
                const value = event.target.value;
                setAllowText(value);
                queuePatch({ policy: { allow: parseLineList(value) } });
              }}
              onBlur={flush}
            />
          </Field>
          <Field label="Deny" hint="Commands that are always blocked. Example: sudo">
            <textarea
              className="eka-textarea font-mono"
              value={denyText}
              onChange={(event) => {
                const value = event.target.value;
                setDenyText(value);
                queuePatch({ policy: { deny: parseLineList(value) } });
              }}
              onBlur={flush}
            />
          </Field>
          <Field
            label="Require confirmation"
            hint="Commands that pause and ask you first. Example: git reset --hard"
          >
            <textarea
              className="eka-textarea font-mono"
              value={requireText}
              onChange={(event) => {
                const value = event.target.value;
                setRequireText(value);
                queuePatch({ policy: { requireConfirmation: parseLineList(value) } });
              }}
              onBlur={flush}
            />
          </Field>
        </div>
      </section>

      <section
        id="continuous-sandbox"
        className="eka-card eka-settings-section scroll-mt-24 space-y-4 p-5"
      >
        <div>
          <p className="eka-kicker">Continuous and sandbox</p>
          <h2 className="mt-1 font-display text-2xl text-ink">Guarded continuous builds</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Continuous mode runs ready tasks in the background. Auto-approve is limited to docs,
            Markdown files, and configured fixture directories. Docker sandboxing is opt-in and
            requires a pre-pulled local image; ekatools never pulls images automatically.
          </p>
        </div>
        <label className="flex items-start gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={draft.continuous.autoApprove}
            onChange={(event) => {
              const autoApprove = event.target.checked;
              updateText(
                () =>
                  setDraft((current) => ({
                    ...current,
                    continuous: { ...current.continuous, autoApprove },
                  })),
                { continuous: { ...draft.continuous, autoApprove } },
                true,
              );
            }}
          />
          <span>
            Auto-approve guarded changes
            <span className="block text-xs leading-relaxed text-muted">
              Only applies while continuous mode is enabled for this project. Sensitive files such
              as package manifests, lockfiles, CI workflows, and env files are always excluded.
            </span>
          </span>
        </label>
        <div className="grid gap-3 md:grid-cols-2">
          <Field
            label="Sandbox mode"
            hint="Docker runs command and adapter execution in an ephemeral container with no network by default."
          >
            <select
              className="eka-select"
              value={draft.sandbox.mode}
              onChange={(event) => {
                const mode = event.target.value as ProjectConfig["sandbox"]["mode"];
                commitSandbox({ ...draft.sandbox, mode });
              }}
            >
              <option value="none">None — run on host</option>
              <option value="docker">Docker — isolated container</option>
            </select>
          </Field>
          <Field label="Network" hint="Keep disabled unless commands truly need network access.">
            <select
              className="eka-select"
              value={draft.sandbox.network}
              onChange={(event) => {
                const network = event.target.value as ProjectConfig["sandbox"]["network"];
                commitSandbox({ ...draft.sandbox, network });
              }}
            >
              <option value="none">None</option>
              <option value="bridge">Bridge</option>
            </select>
          </Field>
        </div>
        <Field
          label="Docker image"
          hint="Required when sandbox mode is Docker. Example: oven/bun:1 or node:20. The image must already exist locally."
        >
          <input
            className="eka-input font-mono"
            value={draft.sandbox.image}
            placeholder="oven/bun:1"
            onChange={(event) => {
              const image = event.target.value;
              commitSandbox({ ...draft.sandbox, image }, parsedEnvAllowlist, false);
            }}
            onBlur={flush}
          />
        </Field>
        <Field
          label="Environment allowlist"
          hint="Comma, whitespace, or newline separated variable names. EKA_* variables are always blocked; host API keys are never forwarded automatically."
        >
          <textarea
            className="eka-textarea font-mono"
            value={envAllowlistText}
            placeholder={"OPENAI_API_KEY\nGITHUB_TOKEN"}
            onChange={(event) => {
              const value = event.target.value;
              setEnvAllowlistText(value);
              const parsed = parseEnvAllowlist(value);
              commitSandbox(
                {
                  ...draft.sandbox,
                  image: draft.sandbox.image.trim(),
                  envAllowlist: parsed.values,
                },
                parsed,
                false,
              );
            }}
            onBlur={flush}
          />
        </Field>
        {sandboxError ? (
          <p role="alert" className="text-xs text-status-danger-text">
            {sandboxError}
          </p>
        ) : null}
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section id="preview" className="eka-card eka-settings-section scroll-mt-24 space-y-3 p-5">
          <div>
            <p className="eka-kicker">Preview</p>
            <h2 className="mt-1 font-display text-2xl text-ink">Local app preview</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Leave command and port empty to let ekatools detect the dev server.
            </p>
          </div>
          <Field label="Preview command" hint="Optional. Example: bun run dev">
            <input
              className="eka-input font-mono"
              value={draft.preview.command ?? ""}
              onChange={(event) => {
                const value = parseNullableText(event.target.value);
                updateText(
                  () =>
                    setDraft((current) => ({
                      ...current,
                      preview: { ...current.preview, command: value },
                    })),
                  { preview: { command: value } },
                );
              }}
              onBlur={flush}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Port" hint="Optional. Empty means auto-detect.">
              <input
                type="number"
                min={1}
                className="eka-input font-mono"
                value={portText}
                placeholder="auto"
                onChange={(event) => {
                  const value = event.target.value;
                  setPortText(value);
                  const trimmed = value.trim();
                  if (trimmed.length === 0) {
                    setDraft((current) => ({
                      ...current,
                      preview: { ...current.preview, port: null },
                    }));
                    queuePatch({ preview: { port: null } });
                    return;
                  }
                  const parsed = parsePositiveInt(value);
                  if (parsed !== null) {
                    setDraft((current) => ({
                      ...current,
                      preview: { ...current.preview, port: parsed },
                    }));
                    queuePatch({ preview: { port: parsed } });
                  }
                }}
                onBlur={flush}
              />
              {portInvalid ? (
                <span className="mt-1 block text-xs text-status-danger-text">
                  Enter a positive whole number or leave empty.
                </span>
              ) : null}
            </Field>
            <Field label="Idle timeout (minutes)" hint="Stop preview after this many idle minutes.">
              <input
                type="number"
                min={1}
                className="eka-input font-mono"
                value={idleText}
                onChange={(event) => {
                  const value = event.target.value;
                  setIdleText(value);
                  const parsed = parsePositiveInt(value);
                  if (parsed !== null) queuePatch({ preview: { idleTimeoutMinutes: parsed } });
                }}
                onBlur={flush}
              />
              {idleInvalid ? (
                <span className="mt-1 block text-xs text-status-danger-text">
                  Enter a positive whole number.
                </span>
              ) : null}
            </Field>
          </div>
        </section>

        <section
          id="notifications"
          className="eka-card eka-settings-section scroll-mt-24 space-y-3 p-5"
        >
          <div>
            <p className="eka-kicker">Notifications</p>
            <h2 className="mt-1 font-display text-2xl text-ink">Desktop alerts</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Best-effort system notifications when a run finishes, fails, or awaits review. They
              never include secrets or full diffs.
            </p>
          </div>
          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={draft.notifications?.desktop === true}
              onChange={(event) => {
                const value = event.target.checked;
                updateText(
                  () =>
                    setDraft((current) => ({
                      ...current,
                      notifications: { desktop: value },
                    })),
                  { notifications: { desktop: value } },
                  true,
                );
              }}
            />
            <span>
              Enable desktop notifications
              <span className="mt-1 block text-xs text-muted">
                Uses notify-send on Linux and osascript on macOS. Silently skipped when unavailable.
              </span>
            </span>
          </label>
        </section>

        <section id="deploy" className="eka-card eka-settings-section scroll-mt-24 space-y-3 p-5">
          <div>
            <p className="eka-kicker">Deploy</p>
            <h2 className="mt-1 font-display text-2xl text-ink">Deploy target</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Deploy tokens and environment variables are stored encrypted in SQLite, not in a
              plaintext file. Manage them on the Deploy screen.
            </p>
          </div>
          <Field label="Provider">
            <select
              className="eka-select"
              value={draft.deploy.provider ?? ""}
              onChange={(event) => {
                const raw = event.target.value;
                const value =
                  raw === "" ? null : (raw as NonNullable<ProjectConfig["deploy"]["provider"]>);
                updateText(
                  () =>
                    setDraft((current) => ({
                      ...current,
                      deploy: { ...current.deploy, provider: value },
                    })),
                  { deploy: { provider: value } },
                  true,
                );
              }}
            >
              <option value="">None</option>
              <option value="vercel">Vercel</option>
              <option value="netlify">Netlify</option>
              <option value="cloudflare">Cloudflare</option>
            </select>
          </Field>
          <Field label="Build command" hint="Optional. Leave empty to use the detected default.">
            <input
              className="eka-input font-mono"
              value={draft.deploy.buildCommand ?? ""}
              onChange={(event) => {
                const value = parseNullableText(event.target.value);
                updateText(
                  () =>
                    setDraft((current) => ({
                      ...current,
                      deploy: { ...current.deploy, buildCommand: value },
                    })),
                  { deploy: { buildCommand: value } },
                );
              }}
              onBlur={flush}
            />
          </Field>
          <Field label="Output directory" hint="Optional. Example: dist">
            <input
              className="eka-input font-mono"
              value={draft.deploy.outputDir ?? ""}
              onChange={(event) => {
                const value = parseNullableText(event.target.value);
                updateText(
                  () =>
                    setDraft((current) => ({
                      ...current,
                      deploy: { ...current.deploy, outputDir: value },
                    })),
                  { deploy: { outputDir: value } },
                );
              }}
              onBlur={flush}
            />
          </Field>
          <button
            type="button"
            className="eka-button eka-button-secondary"
            onClick={() => onNavigate(`/p/${encodeURIComponent(projectId)}/deploy`)}
          >
            Manage deploy secrets
          </button>
        </section>
      </div>
    </div>
  );
}

function SaveIndicator({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  if (status.state === "idle") return null;
  if (status.state === "saving") {
    return <span className="eka-chip">Saving…</span>;
  }
  if (status.state === "saved") {
    return <span className="eka-chip text-accent">Saved to .ekatools/project.json</span>;
  }
  return (
    <div className="flex flex-col items-end gap-2">
      <ErrorBanner error={status.error} title="Could not save changes" />
      <button type="button" className="eka-button eka-button-secondary" onClick={onRetry}>
        Retry save
      </button>
    </div>
  );
}
