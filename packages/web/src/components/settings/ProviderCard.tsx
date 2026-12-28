import type { ProviderInfo } from "@ekatools/shared";
import { type ReactNode, useState } from "react";
import {
  useRemoveProviderKeyMutation,
  useResetBuiltinProviderConfigMutation,
  useSetProviderKeyMutation,
  useTestProviderMutation,
  useUpdateBuiltinProviderConfigMutation,
} from "../../lib/queries";
import {
  formatModelList,
  parseCustomModels,
  providerProtocolLabel,
  providerSourceLabel,
} from "../../lib/settings";
import { ErrorBanner } from "../ErrorBanner";

export interface ProviderCardProps {
  provider: ProviderInfo;
  projectId: string | null;
  actions?: ReactNode;
}

export function ProviderCard({ provider, projectId, actions }: ProviderCardProps) {
  const [key, setKey] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [editingConfig, setEditingConfig] = useState(false);
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? "");
  const [models, setModels] = useState(formatModelList(provider.defaultModels));
  const setKeyMutation = useSetProviderKeyMutation(projectId);
  const removeKeyMutation = useRemoveProviderKeyMutation(projectId);
  const testMutation = useTestProviderMutation(projectId);
  const updateConfigMutation = useUpdateBuiltinProviderConfigMutation();
  const resetConfigMutation = useResetBuiltinProviderConfigMutation();

  const busy =
    setKeyMutation.isPending ||
    removeKeyMutation.isPending ||
    testMutation.isPending ||
    updateConfigMutation.isPending ||
    resetConfigMutation.isPending;
  const keyRequired = provider.keyRequired;

  const startConfigEdit = () => {
    setBaseUrl(provider.baseUrl ?? "");
    setModels(formatModelList(provider.defaultModels));
    setEditingConfig(true);
    setError(null);
    setMessage(null);
  };

  const saveConfig = async () => {
    setError(null);
    setMessage(null);
    const trimmedUrl = baseUrl.trim();
    const parsedModels = parseCustomModels(models);
    if (!trimmedUrl || parsedModels.length === 0) {
      setError(new Error("Enter a base URL and at least one default model."));
      return;
    }
    try {
      await updateConfigMutation.mutateAsync({
        providerId: provider.id,
        input: { baseUrl: trimmedUrl, defaultModels: parsedModels },
      });
      setEditingConfig(false);
      setMessage("Provider defaults updated.");
    } catch (caught) {
      setError(caught);
    }
  };

  const resetConfig = async () => {
    if (!window.confirm(`Reset ${provider.label} to its built-in defaults?`)) return;
    setError(null);
    setMessage(null);
    try {
      await resetConfigMutation.mutateAsync(provider.id);
      setBaseUrl(provider.baseUrl ?? "");
      setModels(formatModelList(provider.defaultModels));
      setEditingConfig(false);
      setMessage("Provider defaults reset.");
    } catch (caught) {
      setError(caught);
    }
  };

  const saveKey = async () => {
    if (!key.trim()) return;
    setError(null);
    setMessage(null);
    try {
      await setKeyMutation.mutateAsync({ providerId: provider.id, key: key.trim() });
      setKey("");
      setMessage("Key saved to .ekatools/.env.local.");
    } catch (caught) {
      setError(caught);
    }
  };

  const removeKey = async () => {
    if (!window.confirm(`Remove the saved ${provider.label} key from this project?`)) return;
    setError(null);
    setMessage(null);
    try {
      const result = await removeKeyMutation.mutateAsync(provider.id);
      setMessage(result.removed ? "Project key removed." : "There was no project key to remove.");
    } catch (caught) {
      setError(caught);
    }
  };

  const testConnection = async () => {
    setError(null);
    setMessage(null);
    try {
      await testMutation.mutateAsync(provider.id);
      setMessage("Connection works.");
    } catch (caught) {
      setError(caught);
    }
  };

  return (
    <div id={`provider-${provider.id}`} className="rounded-sm border border-line bg-canvas p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-lg text-ink">{provider.label}</h3>
            <span className="eka-chip">{provider.configured ? "configured" : "not set"}</span>
            {provider.custom ? <span className="eka-chip">custom</span> : null}
            <span className="eka-chip">{providerProtocolLabel(provider.protocol)}</span>
            {provider.overridden ? <span className="eka-chip">custom default</span> : null}
            {keyRequired ? null : <span className="eka-chip">key optional</span>}
          </div>
          <p className="mt-1 font-mono text-[11px] text-muted">{provider.id}</p>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>

      <dl className="mt-3 grid gap-1.5 text-xs sm:grid-cols-2">
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Env key</dt>
          <dd className="font-mono text-ink">{provider.envKey}</dd>
        </div>
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
            Saved key
          </dt>
          <dd className="font-mono text-ink">{provider.masked ?? "Not set"}</dd>
        </div>
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Source</dt>
          <dd className="text-ink">{providerSourceLabel(provider.source)}</dd>
        </div>
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Base URL</dt>
          <dd className="break-all font-mono text-ink">{provider.baseUrl ?? "Provider default"}</dd>
        </div>
      </dl>

      {!provider.custom ? (
        <div className="mt-3">
          {editingConfig ? (
            <div className="space-y-3 rounded-sm border border-line bg-surface p-3">
              <label className="block">
                <span className="eka-kicker block pb-1">Base URL</span>
                <input
                  className="eka-input font-mono"
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
              </label>
              <label className="block">
                <span className="eka-kicker block pb-1">Default models</span>
                <input
                  className="eka-input font-mono"
                  value={models}
                  onChange={(event) => setModels(event.target.value)}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="eka-button eka-button--primary"
                  disabled={busy}
                  onClick={() => void saveConfig()}
                >
                  Save defaults
                </button>
                <button
                  type="button"
                  className="eka-button eka-button--secondary"
                  disabled={busy}
                  onClick={() => setEditingConfig(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="eka-button eka-button--secondary"
                disabled={busy}
                onClick={startConfigEdit}
              >
                Edit endpoint
              </button>
              {provider.overridden ? (
                <button
                  type="button"
                  className="eka-button eka-button--quiet"
                  disabled={busy}
                  onClick={() => void resetConfig()}
                >
                  Reset to default
                </button>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      {provider.source === "env" ? (
        <p className="mt-3 rounded-sm border border-status-warn-border bg-status-warn-bg px-2.5 py-2 text-xs text-status-warn-text">
          This key comes from an environment variable and wins over project keys. Unset the variable
          first if you want a key saved here to take effect.
        </p>
      ) : null}
      {provider.source === "user" ? (
        <p className="mt-3 text-xs text-muted">
          This key comes from ~/.config/ekatools/.env. Saving a key here overrides it for this
          project.
        </p>
      ) : null}

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="block flex-1">
          <span className="eka-kicker block pb-1">
            {keyRequired ? "API key or token" : "API key or token (optional)"}
          </span>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(event) => setKey(event.target.value)}
            placeholder={
              provider.configured ? "Enter a new key to replace it" : "Paste the key here"
            }
            className="eka-input font-mono"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="eka-button eka-button--primary"
            disabled={busy || key.trim().length === 0}
            onClick={() => void saveKey()}
          >
            Save key
          </button>
          <button
            type="button"
            className="eka-button eka-button--secondary"
            disabled={busy}
            onClick={() => void testConnection()}
          >
            Test connection
          </button>
          {provider.source === "project" ? (
            <button
              type="button"
              className="eka-button eka-button--quiet"
              disabled={busy}
              onClick={() => void removeKey()}
            >
              Remove key
            </button>
          ) : null}
        </div>
      </div>

      {message ? (
        <p role="status" className="mt-2 text-xs font-medium text-accent">
          {message}
        </p>
      ) : null}
      {error ? (
        <div className="mt-3">
          <ErrorBanner error={error} title="Provider request failed" />
        </div>
      ) : null}
    </div>
  );
}
