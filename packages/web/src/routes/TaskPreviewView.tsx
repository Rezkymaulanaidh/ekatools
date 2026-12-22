import { useCallback, useEffect, useRef, useState } from "react";
import { ErrorBanner } from "../components/ErrorBanner";
import { PreviewFrame } from "../components/PreviewFrame";
import { getSessionToken } from "../lib/api";
import { type ConsoleEntry, groupConsoleErrors } from "../lib/preview";
import { usePreview, usePreviews, useStartPreview, useStopPreview } from "../lib/queries";

export interface TaskPreviewViewProps {
  projectId: string;
  taskId: string;
  onNavigate: (path: string) => void;
}

function usePreviewMessages(onEntry: (text: string) => void) {
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; text?: string } | null;
      if (data !== null && data?.type === "preview:console" && typeof data.text === "string") {
        onEntry(data.text);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onEntry]);
}

export function TaskPreviewView({ projectId, taskId, onNavigate }: TaskPreviewViewProps) {
  const tokenPresent = getSessionToken() !== null;
  const previews = usePreviews(taskId);
  const startPreview = useStartPreview(taskId);
  const stopPreview = useStopPreview();

  const [consoleEntries, setConsoleEntries] = useState<ConsoleEntry[]>([]);
  const entryId = useRef(0);
  const [consoleHidden, setConsoleHidden] = useState(false);
  const [showConsole, setShowConsole] = useState(false);

  const onConsoleMessage = useCallback((text: string) => {
    entryId.current += 1;
    const id = entryId.current;
    setConsoleEntries((prev) => [...prev, { id, text, at: new Date().toISOString() }]);
    setConsoleHidden(false);
  }, []);

  // Single message listener for the proxy-injected console capture script.
  // (The capture script itself is injected server-side by the preview proxy;
  // this view only renders what arrives via postMessage.)
  usePreviewMessages(onConsoleMessage);

  const previewList = previews.data?.previews ?? [];
  const active = previewList.find(
    (candidate) => candidate.status !== "stopped" && candidate.status !== "crashed",
  );
  const latest = active ?? previewList[0];
  const detail = usePreview(latest?.id ?? null);
  const preview = detail.data?.preview ?? latest;

  const clearConsole = () => {
    setConsoleEntries([]);
    setConsoleHidden(false);
  };

  const start = async () => {
    await startPreview.mutateAsync({ installFirst: false }).catch(() => {});
  };

  const restart = async () => {
    if (preview === undefined) return;
    await stopPreview.mutateAsync(preview.id).catch(() => {});
    await startPreview.mutateAsync({ installFirst: false }).catch(() => {});
  };

  const stop = async () => {
    if (preview === undefined) return;
    await stopPreview.mutateAsync(preview.id).catch(() => {});
  };

  if (!tokenPresent) {
    return (
      <section className="eka-card mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-2xl font-semibold text-ink">
          Open this studio via <code>eka open</code>
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          The preview view needs the session token printed by the CLI.
        </p>
      </section>
    );
  }

  const groups = groupConsoleErrors(consoleEntries);
  const visibleGroups = consoleHidden ? groups.slice(0, 0) : groups;
  const blankPage = preview?.status === "ready" && consoleEntries.length === 0;

  return (
    <div className="eka-reveal space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/tasks/${taskId}`)}
            className="eka-button eka-button-quiet"
          >
            ← Task
          </button>
          <p className="eka-kicker mt-2">Live preview</p>
          <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-ink">
            {taskId}
          </h1>
        </div>
        <div className="flex flex-wrap gap-2" title="Base-branch preview is not supported yet">
          <button
            type="button"
            disabled
            className="eka-button eka-button-quiet cursor-not-allowed opacity-50"
          >
            Base
          </button>
          <button
            type="button"
            disabled
            className="eka-button eka-button-primary cursor-default opacity-60"
          >
            Task
          </button>
        </div>
      </header>

      {previews.error ? (
        <ErrorBanner error={previews.error} title="Could not load previews" />
      ) : null}
      {detail.error ? <ErrorBanner error={detail.error} title="Could not load preview" /> : null}
      {startPreview.error ? (
        <ErrorBanner error={startPreview.error} title="Could not start preview" />
      ) : null}
      {stopPreview.error ? (
        <ErrorBanner error={stopPreview.error} title="Could not stop preview" />
      ) : null}

      {preview === undefined ? (
        <section className="eka-card p-5">
          <p className="eka-kicker">No preview yet</p>
          <h2 className="mt-1 font-display text-xl font-semibold text-ink">
            Start a preview from the task worktree
          </h2>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">
            Runs the detected dev command from the task worktree and proxies it here. Dependency
            install is explicit and not run automatically.
          </p>
          <button
            type="button"
            onClick={() => void start()}
            disabled={startPreview.isPending}
            className="eka-button eka-button-primary mt-4"
          >
            {startPreview.isPending ? "Starting…" : "Start preview"}
          </button>
        </section>
      ) : (
        <PreviewFrame
          preview={preview}
          consoleEntries={consoleEntries}
          onStop={() => void stop()}
          onRestart={() => void restart()}
          stopPending={stopPreview.isPending}
          restartPending={stopPreview.isPending || startPreview.isPending}
          onOpenConsole={() => setShowConsole(true)}
        />
      )}

      {blankPage ? (
        <section className="eka-card p-4">
          <p className="eka-kicker">Blank page?</p>
          <p className="mt-1 text-sm text-muted">
            The preview is ready but no console messages were captured. Open the browser console in
            the new tab, or check the server log for build errors.
          </p>
        </section>
      ) : null}

      {showConsole ? (
        <section className="eka-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="eka-kicker">Console errors</p>
            <div className="flex gap-2">
              <button type="button" onClick={clearConsole} className="eka-button eka-button-quiet">
                Clear
              </button>
              <button
                type="button"
                onClick={() => setShowConsole(false)}
                className="eka-button eka-button-quiet"
              >
                Hide
              </button>
            </div>
          </div>
          {visibleGroups.length === 0 ? (
            <p className="mt-2 text-xs text-muted">
              No console messages captured. Clearing the panel does not hide new errors.
            </p>
          ) : (
            <ol className="mt-2 space-y-2">
              {visibleGroups.map((group) => (
                <li
                  key={group.file ?? "(unfiled)"}
                  className="rounded-sm border border-line bg-canvas p-2"
                >
                  <p className="break-all font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                    {group.file ?? "unfiled"} · {group.entries.length}
                  </p>
                  <ul className="mt-1 space-y-1">
                    {group.entries.map((entry) => (
                      <li
                        key={entry.id}
                        className="break-all font-mono text-[11px] text-status-danger-text"
                      >
                        {entry.text}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          )}
        </section>
      ) : null}
    </div>
  );
}
