import { useState } from "react";
import {
  type AnalyticsExportFormat,
  analyticsBarPercent,
  downloadAnalyticsExport,
  formatAnalyticsCost,
  formatAnalyticsNumber,
  formatAnalyticsPayload,
  maxDailyEvents,
  maxEventTypeCount,
} from "../../lib/analytics";
import {
  useAnalyticsOverview,
  useClearAnalyticsEventsMutation,
  useSetAnalyticsEnabledMutation,
} from "../../lib/queries";

export function AnalyticsSection() {
  const overviewQuery = useAnalyticsOverview();
  const setEnabled = useSetAnalyticsEnabledMutation();
  const clearEvents = useClearAnalyticsEventsMutation();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [exporting, setExporting] = useState<AnalyticsExportFormat | null>(null);

  const overview = overviewQuery.data;
  const busy = setEnabled.isPending || clearEvents.isPending;
  const maxDay = overview ? maxDailyEvents(overview) : 0;
  const maxType = overview ? maxEventTypeCount(overview) : 0;

  const toggleEnabled = async (enabled: boolean) => {
    setMessage(null);
    setError(null);
    try {
      await setEnabled.mutateAsync(enabled);
      setMessage(
        enabled
          ? "Local analytics collection resumed."
          : "Local analytics collection paused. No new events will be recorded.",
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const runExport = async (format: AnalyticsExportFormat) => {
    setMessage(null);
    setError(null);
    setExporting(format);
    try {
      const filename = await downloadAnalyticsExport(format);
      setMessage(`Exported ${filename} to your local downloads. Nothing was uploaded.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setExporting(null);
    }
  };

  const clearLocalData = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setMessage(null);
    setError(null);
    try {
      const result = await clearEvents.mutateAsync();
      setConfirmClear(false);
      setMessage(
        `Deleted ${result.deleted} local analytics event${result.deleted === 1 ? "" : "s"}.`,
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  return (
    <section id="analytics" className="eka-card scroll-mt-24 space-y-5 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eka-kicker">Local analytics</p>
          <h2 className="mt-1 font-display text-2xl text-ink">Local-only usage analytics</h2>
          <p className="mt-1 max-w-3xl text-sm leading-relaxed text-muted">
            Optional, on by default. Everything is recorded in your local SQLite database only — no
            telemetry, no third-party calls, and no uploads. Export JSON or CSV anytime as evidence
            for self-diagnosis or to share manually on GitHub if you want to build trust.
          </p>
        </div>
        <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-line bg-canvas px-3.5 py-2 text-xs font-medium text-ink">
          <input
            type="checkbox"
            checked={overview?.enabled ?? true}
            disabled={busy || overview === undefined}
            onChange={(event) => void toggleEnabled(event.target.checked)}
          />
          Collect locally
        </label>
      </div>

      {overviewQuery.error ? (
        <p className="rounded-xl border border-status-danger-border bg-status-danger-bg px-3.5 py-2.5 text-sm text-status-danger-text">
          {overviewQuery.error instanceof Error
            ? overviewQuery.error.message
            : "Could not load local analytics."}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-status-danger-border bg-status-danger-bg px-3.5 py-2.5 text-sm text-status-danger-text"
        >
          {error}
        </p>
      ) : null}
      {message ? (
        <p
          role="status"
          className="rounded-xl border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-sm text-status-ok-text"
        >
          {message}
        </p>
      ) : null}

      {!overview && overviewQuery.isLoading ? (
        <p className="text-sm text-muted">Loading local analytics…</p>
      ) : null}

      {overview && !overview.enabled ? (
        <p className="rounded-xl border border-status-warn-border bg-status-warn-bg px-3.5 py-2.5 text-sm text-status-warn-text">
          Collection is paused. Existing local data stays below until you clear it, and exports
          still work.
        </p>
      ) : null}

      {overview ? (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Local events", formatAnalyticsNumber(overview.totals.events)],
              [
                "Runs",
                `${formatAnalyticsNumber(overview.totals.runs)} (${formatAnalyticsNumber(overview.totals.succeededRuns)} ok / ${formatAnalyticsNumber(overview.totals.failedRuns)} failed)`,
              ],
              [
                "Projects",
                `${formatAnalyticsNumber(overview.totals.projects)} active · ${formatAnalyticsNumber(overview.totals.archivedProjects)} archived`,
              ],
              ["Tasks", formatAnalyticsNumber(overview.totals.tasks)],
              [
                "Tokens",
                `${formatAnalyticsNumber(overview.totals.promptTokens)} in · ${formatAnalyticsNumber(overview.totals.outputTokens)} out`,
              ],
              ["Estimated spend", formatAnalyticsCost(overview.totals.costUsd)],
              [
                "Chats",
                `${formatAnalyticsNumber(overview.totals.chatSessions)} sessions · ${formatAnalyticsNumber(overview.totals.chatMessages)} messages`,
              ],
              ["Generated", new Date(overview.generatedAt).toLocaleString()],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-line bg-canvas p-3.5">
                <dt className="eka-label block">{label}</dt>
                <dd className="mt-1 break-words font-mono text-xs text-ink">{value}</dd>
              </div>
            ))}
          </dl>

          <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <article className="rounded-xl border border-line bg-canvas p-4">
              <p className="eka-kicker">Daily activity (last {overview.daily.length} days)</p>
              <div
                className="mt-3 flex h-40 items-end gap-1.5"
                role="img"
                aria-label="Daily local events and runs chart"
              >
                {overview.daily.map((point) => {
                  const total = point.events + point.runs;
                  const height = analyticsBarPercent(total, maxDay);
                  return (
                    <div
                      key={point.day}
                      className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1"
                      title={`${point.day}: ${point.events} events, ${point.runs} runs`}
                    >
                      <span className="font-mono text-[11px] text-muted">{total}</span>
                      <div
                        className="w-full rounded-t-md bg-accent transition-[height] duration-500 ease-[var(--eka-ease)]"
                        style={{ height: `${height}%` }}
                      />
                      <span className="font-mono text-[11px] text-muted">{point.day.slice(5)}</span>
                    </div>
                  );
                })}
              </div>
            </article>

            <article className="rounded-xl border border-line bg-canvas p-4">
              <p className="eka-kicker">Event breakdown</p>
              {overview.eventTypes.length === 0 ? (
                <p className="mt-3 text-xs text-muted">No local events recorded yet.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {overview.eventTypes.map((item) => (
                    <li key={item.type}>
                      <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-muted">
                        <span className="truncate">{item.type}</span>
                        <span>{item.count}</span>
                      </div>
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line/50">
                        <div
                          className="h-1.5 rounded-full bg-accent transition-[width] duration-500 ease-[var(--eka-ease)]"
                          style={{ width: `${analyticsBarPercent(item.count, maxType)}%` }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void runExport("json")}
              disabled={exporting !== null}
              className="eka-button eka-button-primary"
            >
              {exporting === "json" ? "Exporting…" : "Export JSON"}
            </button>
            <button
              type="button"
              onClick={() => void runExport("csv")}
              disabled={exporting !== null}
              className="eka-button eka-button-secondary"
            >
              {exporting === "csv" ? "Exporting…" : "Export CSV"}
            </button>
            <button
              type="button"
              onClick={() => void clearLocalData()}
              disabled={busy || overview.totals.events === 0}
              className="eka-button eka-button-secondary"
            >
              {clearEvents.isPending
                ? "Clearing…"
                : confirmClear
                  ? "Confirm clear local data"
                  : "Clear local data"}
            </button>
            {confirmClear ? (
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                disabled={clearEvents.isPending}
                className="eka-button eka-button-quiet"
              >
                Cancel
              </button>
            ) : null}
          </div>

          <div>
            <p className="eka-kicker">Recent local events</p>
            {overview.recentEvents.length === 0 ? (
              <p className="mt-2 text-xs text-muted">
                Nothing recorded yet. Events appear as you use the studio.
              </p>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full border-collapse text-left font-mono text-[11px]">
                  <thead>
                    <tr className="border-b border-line text-muted">
                      <th className="eka-label py-2 pr-3 font-medium">Time (local)</th>
                      <th className="eka-label py-2 pr-3 font-medium">Event</th>
                      <th className="eka-label py-2 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.recentEvents.map((event) => (
                      <tr key={event.id} className="border-b border-line/60">
                        <td className="py-2 pr-3 text-muted">
                          {new Date(event.createdAt).toLocaleString()}
                        </td>
                        <td className="py-2 pr-3 text-ink">{event.type}</td>
                        <td className="py-2 text-muted">{formatAnalyticsPayload(event.payload)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <p className="text-[11px] leading-relaxed text-muted">
            Stored locally at <code>.ekatools/state.db</code>. Exports are written by your browser
            to your local downloads folder; ekatools never sends them anywhere. Payloads contain
            only short counters, page names, themes, and action types — never prompts, file paths,
            keys, or project contents.
          </p>
        </>
      ) : null}
    </section>
  );
}
