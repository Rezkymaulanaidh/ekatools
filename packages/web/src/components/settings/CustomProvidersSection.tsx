import type { ProviderInfo } from "@ekatools/shared";
import { type FormEvent, useState } from "react";
import {
  useCreateCustomProviderMutation,
  useDeleteCustomProviderMutation,
  useUpdateCustomProviderMutation,
} from "../../lib/queries";
import {
  type CustomProviderForm,
  type CustomProviderFormErrors,
  type CustomProviderProtocol,
  formatModelList,
  parseCustomModels,
  providerProtocolLabel,
  validateCustomProviderForm,
} from "../../lib/settings";
import { ErrorBanner } from "../ErrorBanner";
import { ProviderCard } from "./ProviderCard";

export interface CustomProvidersSectionProps {
  providers: ProviderInfo[];
  projectId: string | null;
}

const EMPTY_FORM: CustomProviderForm = {
  id: "",
  label: "",
  baseUrl: "",
  envKey: "",
  defaultModels: "",
  protocol: "openai-compatible",
};

export function CustomProvidersSection({ providers, projectId }: CustomProvidersSectionProps) {
  const customProviders = providers.filter((provider) => provider.custom);
  const [form, setForm] = useState<CustomProviderForm>(EMPTY_FORM);
  const [keyRequired, setKeyRequired] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formErrors, setFormErrors] = useState<CustomProviderFormErrors>({});
  const [error, setError] = useState<unknown>(null);
  const [message, setMessage] = useState<string | null>(null);
  const createMutation = useCreateCustomProviderMutation();
  const updateMutation = useUpdateCustomProviderMutation();
  const deleteMutation = useDeleteCustomProviderMutation();

  const busy = createMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  const resetForm = () => {
    setForm(EMPTY_FORM);
    setKeyRequired(true);
    setEditingId(null);
    setFormErrors({});
  };

  const updateField = (field: keyof CustomProviderForm, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  const startEdit = (provider: ProviderInfo) => {
    setEditingId(provider.id);
    setForm({
      id: provider.id,
      label: provider.label,
      baseUrl: provider.baseUrl ?? "",
      envKey: provider.envKey,
      defaultModels: formatModelList(provider.defaultModels),
      protocol: provider.protocol,
    });
    setKeyRequired(provider.keyRequired);
    setFormErrors({});
    setMessage(null);
    setError(null);
    document.getElementById("custom-provider-form")?.scrollIntoView({ behavior: "smooth" });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setMessage(null);
    const errors = validateCustomProviderForm(form);
    setFormErrors(errors);
    if (Object.keys(errors).length > 0) return;

    const input = {
      id: form.id.trim(),
      label: form.label.trim(),
      baseUrl: form.baseUrl.trim(),
      envKey: form.envKey.trim(),
      keyRequired,
      defaultModels: parseCustomModels(form.defaultModels),
      protocol: form.protocol ?? "openai-compatible",
    };

    try {
      if (editingId) {
        await updateMutation.mutateAsync({ providerId: editingId, input });
        setMessage(`Custom provider "${input.label}" updated.`);
      } else {
        await createMutation.mutateAsync(input);
        setMessage(`Custom provider "${input.label}" added.`);
      }
      resetForm();
    } catch (caught) {
      setError(caught);
    }
  };

  const remove = async (provider: ProviderInfo) => {
    if (!window.confirm(`Delete the custom provider "${provider.label}"?`)) return;
    setError(null);
    setMessage(null);
    try {
      await deleteMutation.mutateAsync(provider.id);
      if (editingId === provider.id) resetForm();
      setMessage(`Custom provider "${provider.label}" deleted. Its saved key was left untouched.`);
    } catch (caught) {
      setError(caught);
    }
  };

  return (
    <section id="custom-providers" className="scroll-mt-24 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="eka-kicker">Custom providers</p>
          <h2 className="mt-1 font-display text-2xl text-ink">
            Connect an OpenAI-compatible or Anthropic API
          </h2>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <form
          id="custom-provider-form"
          onSubmit={(event) => void submit(event)}
          className="eka-card scroll-mt-24 space-y-3 p-5"
        >
          <div>
            <p className="eka-kicker">
              {editingId ? "Edit custom provider" : "Add custom provider"}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Choose OpenAI-compatible for services exposing <code>/models</code>, or Anthropic for
              services exposing the Messages API. Settings are saved to
              ~/.config/ekatools/providers.json.
            </p>
          </div>
          <label className="block">
            <span className="eka-kicker block pb-1">Protocol</span>
            <select
              className="eka-input"
              value={form.protocol ?? "openai-compatible"}
              onChange={(event) =>
                updateField("protocol", event.target.value as CustomProviderProtocol)
              }
            >
              <option value="openai-compatible">
                {providerProtocolLabel("openai-compatible")}
              </option>
              <option value="anthropic">{providerProtocolLabel("anthropic")}</option>
            </select>
            {formErrors.protocol ? (
              <span className="mt-1 block text-xs text-status-danger-text">
                {formErrors.protocol}
              </span>
            ) : null}
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="eka-kicker block pb-1">Id</span>
              <input
                className="eka-input font-mono"
                value={form.id}
                disabled={editingId !== null}
                placeholder="my-llm"
                onChange={(event) => updateField("id", event.target.value)}
              />
              {formErrors.id ? (
                <span className="mt-1 block text-xs text-status-danger-text">{formErrors.id}</span>
              ) : null}
            </label>
            <label className="block">
              <span className="eka-kicker block pb-1">Display name</span>
              <input
                className="eka-input"
                value={form.label}
                placeholder="My LLM"
                onChange={(event) => updateField("label", event.target.value)}
              />
              {formErrors.label ? (
                <span className="mt-1 block text-xs text-status-danger-text">
                  {formErrors.label}
                </span>
              ) : null}
            </label>
          </div>
          <label className="block">
            <span className="eka-kicker block pb-1">Base URL</span>
            <input
              className="eka-input font-mono"
              value={form.baseUrl}
              placeholder="https://api.example.com/v1"
              onChange={(event) => updateField("baseUrl", event.target.value)}
            />
            {formErrors.baseUrl ? (
              <span className="mt-1 block text-xs text-status-danger-text">
                {formErrors.baseUrl}
              </span>
            ) : null}
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="eka-kicker block pb-1">Env key name</span>
              <input
                className="eka-input font-mono"
                value={form.envKey}
                placeholder="MY_LLM_API_KEY"
                onChange={(event) => updateField("envKey", event.target.value)}
              />
              {formErrors.envKey ? (
                <span className="mt-1 block text-xs text-status-danger-text">
                  {formErrors.envKey}
                </span>
              ) : null}
            </label>
            <label className="block">
              <span className="eka-kicker block pb-1">Default models</span>
              <input
                className="eka-input font-mono"
                value={form.defaultModels}
                placeholder="model-small, model-large"
                onChange={(event) => updateField("defaultModels", event.target.value)}
              />
              {formErrors.defaultModels ? (
                <span className="mt-1 block text-xs text-status-danger-text">
                  {formErrors.defaultModels}
                </span>
              ) : null}
            </label>
          </div>
          <label className="flex items-start gap-2 text-xs text-ink">
            <input
              type="checkbox"
              checked={keyRequired}
              onChange={(event) => setKeyRequired(event.target.checked)}
              className="mt-0.5"
            />
            <span>Require an API key for this provider.</span>
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="eka-button eka-button--primary" disabled={busy}>
              {editingId ? "Update provider" : "Add provider"}
            </button>
            {editingId ? (
              <button
                type="button"
                className="eka-button eka-button--secondary"
                disabled={busy}
                onClick={resetForm}
              >
                Cancel edit
              </button>
            ) : null}
          </div>
          {message ? (
            <p role="status" className="text-xs font-medium text-accent">
              {message}
            </p>
          ) : null}
          {error ? <ErrorBanner error={error} title="Could not save custom provider" /> : null}
        </form>

        <div className="space-y-3">
          {customProviders.length === 0 ? (
            <div className="rounded-sm border border-dashed border-line bg-canvas p-4 text-xs leading-relaxed text-muted">
              No custom providers yet. Add one with the form, then paste its API key here like any
              other provider.
            </div>
          ) : (
            customProviders.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                projectId={projectId}
                actions={
                  <>
                    <button
                      type="button"
                      className="eka-button eka-button--secondary"
                      disabled={busy}
                      onClick={() => startEdit(provider)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="eka-button eka-button--quiet"
                      disabled={busy}
                      onClick={() => void remove(provider)}
                    >
                      Delete
                    </button>
                  </>
                }
              />
            ))
          )}
        </div>
      </div>
    </section>
  );
}
