import type { ServerNetworkInfo } from "@ekatools/shared";

export interface WebAccessSectionProps {
  network?: ServerNetworkInfo | null;
  loading?: boolean;
  error?: string | null;
}

export function WebAccessSection({
  network,
  loading = false,
  error = null,
}: WebAccessSectionProps) {
  const privateNetwork = network?.mode === "private";
  return (
    <section id="web-access" className="eka-card scroll-mt-24 space-y-4 p-5">
      <div>
        <p className="eka-kicker">Web access</p>
        <h2 className="mt-1 font-display text-2xl font-medium text-ink">
          {privateNetwork
            ? `Private network · ${network.host}`
            : network
              ? `Loopback · ${network.host}`
              : "Loopback"}
        </h2>
        <p className="mt-1 max-w-3xl text-sm leading-relaxed text-muted">
          The studio listens on a local address by default. Web access is read-only here; restart
          ekatools from the CLI to change the host or port.
        </p>
      </div>

      {loading ? (
        <p className="text-xs text-muted" role="status">
          Loading web access…
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-status-danger-border bg-status-danger-bg p-3 text-xs text-status-danger-text"
        >
          {error}
        </p>
      ) : null}

      {network ? (
        <div className="space-y-2 rounded-xl border border-line bg-canvas p-4">
          <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted">
            {network.mode === "private" ? "Private network address" : "Local address"}
          </p>
          <ul className="space-y-1 font-mono text-xs text-ink">
            {network.urls.map((entry) => (
              <li key={entry.url}>{entry.url}</li>
            ))}
          </ul>
          <p className="text-xs text-muted">Port {network.port}</p>
        </div>
      ) : null}

      {privateNetwork ? (
        <div className="rounded-xl border border-status-warn-border bg-status-warn-bg p-3.5 text-xs leading-relaxed text-status-warn-text">
          <p className="font-medium">Trusted networks only</p>
          <p className="mt-1">
            Use this mode only on a trusted Wi-Fi or hotspot. Anyone on the same network with the
            token URL can control the studio. Traffic is plain HTTP. Do not port-forward or expose
            it to the public internet.
          </p>
        </div>
      ) : null}

      <div className="space-y-2 rounded-xl border border-line bg-surface p-4 text-xs leading-relaxed text-muted">
        <p className="font-medium text-ink">Change web access</p>
        <p>
          Stop the server and start it again with the host you want. The token is printed by the
          CLI; this panel never stores or displays it.
        </p>
        <pre className="overflow-x-auto rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] text-ink">
          eka open --host lan
        </pre>
        <p>
          Or set <code>EKATOOLS_HOST</code> to a loopback or private LAN address before running{" "}
          <code>eka open</code>. Restart ekatools after changing the setting.
        </p>
      </div>
    </section>
  );
}
