import type { PreviewApp } from "@ekatools/shared";

export interface PreviewAppSelectorProps {
  apps: PreviewApp[];
  selectedAppId?: string;
  onSelect?: (appId: string) => void;
  loading?: boolean;
  error?: string | null;
}

export function PreviewAppSelector({
  apps,
  selectedAppId = "",
  onSelect,
  loading = false,
  error = null,
}: PreviewAppSelectorProps) {
  if (apps.length === 0) {
    if (error) {
      return (
        <p role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      );
    }
    return loading ? <p className="text-xs text-muted">Detecting preview apps…</p> : null;
  }

  if (apps.length === 1 && apps[0] !== undefined) {
    const app = apps[0];
    return (
      <section
        data-preview-app-selector="single"
        className="eka-card flex flex-wrap items-center gap-x-3 gap-y-1 p-3.5 text-xs"
      >
        <span className="eka-kicker">Preview app</span>
        <span className="font-medium text-ink">{app.label}</span>
        <span className="font-mono text-[11px] text-muted">
          {app.dir} · {app.framework}
        </span>
        {error ? (
          <p role="alert" className="w-full text-status-danger-text">
            {error}
          </p>
        ) : null}
      </section>
    );
  }

  const missingSelection = selectedAppId.length === 0;
  return (
    <section data-preview-app-selector="multiple" className="eka-card space-y-2 p-3.5 text-xs">
      <label htmlFor="preview-app-select" className="eka-kicker block">
        Preview app
      </label>
      <select
        id="preview-app-select"
        value={selectedAppId}
        onChange={(event) => onSelect?.(event.target.value)}
        disabled={loading}
        className="eka-input max-w-sm"
      >
        <option value="" disabled>
          Choose an app…
        </option>
        {apps.map((app) => (
          <option key={app.id} value={app.id}>
            {app.label} ({app.dir})
          </option>
        ))}
      </select>
      {missingSelection ? (
        <p role="alert" className="text-status-warn-text">
          Choose a preview app before starting.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-status-danger-text">
          {error}
        </p>
      ) : null}
    </section>
  );
}
