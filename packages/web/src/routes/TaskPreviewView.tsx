import { useCallback, useEffect, useRef, useState } from "react";
import { ErrorBanner } from "../components/ErrorBanner";
import { Icon } from "../components/Icon";
import { PreviewAppSelector } from "../components/PreviewAppSelector";
import { PreviewFrame } from "../components/PreviewFrame";
import { getSessionToken } from "../lib/api";
import { type ConsoleEntry, groupConsoleErrors } from "../lib/preview";
import { previewStartPayload } from "../lib/preview-apps";
import {
  usePreview,
  usePreviewApps,
  usePreviews,
  useStartBasePreview,
  useStartPreview,
  useStopPreview,
} from "../lib/queries";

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
  const [source, setSource] = useState<"base" | "task">("task");
  const isBase = source === "base";
  const previews = usePreviews(isBase ? "base" : taskId);
  const appsQuery = usePreviewApps(projectId, isBase ? undefined : taskId);
  const apps = appsQuery.data?.apps ?? [];
  const [appChoice, setAppChoice] = useState("");
  const selectedAppId =
    apps.find((app) => app.id === appChoice)?.id ?? (apps.length === 1 ? (apps[0]?.id ?? "") : "");
  const startPreview = useStartPreview(taskId);
  const startBasePreview = useStartBasePreview(projectId);
  const stopPreview = useStopPreview();
  const startPending = isBase ? startBasePreview.isPending : startPreview.isPending;
  const startError = isBase ? startBasePreview.error : startPreview.error;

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
    if (apps.length > 1 && selectedAppId.length === 0) return;
    const payload = previewStartPayload(selectedAppId);
    if (isBase) {
      await startBasePreview.mutateAsync(payload).catch(() => {});
      return;
    }
    await startPreview.mutateAsync(payload).catch(() => {});
  };

  const restart = async () => {
    if (preview === undefined) return;
    await stopPreview.mutateAsync(preview.id).catch(() => {});
    await start();
  };

  const selectSource = (next: "base" | "task") => {
    if (next === source) return;
    setSource(next);
    setAppChoice("");
    setConsoleEntries([]);
    setShowConsole(false);
  };

  const stop = async () => {
    if (preview === undefined) return;
    await stopPreview.mutateAsync(preview.id).catch(() => {});
  };

  if (!tokenPresent) {
    return (
      <section className="eka-card mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-2xl font-medium text-ink">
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
            className="eka-button eka-button-quiet -ml-2.5"
          >
            <Icon name="arrow-left" size={15} />
            Task
          </button>
          <p className="eka-kicker mt-3">Live preview</p>
          <h1 className="mt-1 font-display text-3xl font-medium text-ink">{taskId}</h1>
        </div>
        <fieldset className="m-0 inline-flex min-w-0 gap-1 rounded-xl border border-line bg-surface p-1">
          <legend className="sr-only">Preview source</legend>
          <button
            type="button"
            onClick={() => selectSource("base")}
            aria-pressed={isBase}
            className="eka-tab border-transparent bg-transparent px-3 py-1.5 shadow-none"
          >
            Base branch
          </button>
          <button
            type="button"
            onClick={() => selectSource("task")}
            aria-pressed={!isBase}
            className="eka-tab border-transparent bg-transparent px-3 py-1.5 shadow-none"
          >
            Task worktree
          </button>
        </fieldset>
      </header>

      {previews.error ? (
        <ErrorBanner error={previews.error} title="Could not load previews" />
      ) : null}
      {detail.error ? <ErrorBanner error={detail.error} title="Could not load preview" /> : null}
      {startError ? <ErrorBanner error={startError} title="Could not start preview" /> : null}
      {stopPreview.error ? (
        <ErrorBanner error={stopPreview.error} title="Could not stop preview" />
      ) : null}

      <PreviewAppSelector
        apps={apps}
        selectedAppId={selectedAppId}
        onSelect={setAppChoice}
        loading={appsQuery.isLoading}
        error={
          appsQuery.error
            ? appsQuery.error instanceof Error
              ? appsQuery.error.message
              : String(appsQuery.error)
            : null
        }
      />

      {preview === undefined ? (
        <section className="eka-card eka-grid-surface p-5">
          <p className="eka-kicker">No preview yet</p>
          <h2 className="mt-1 font-display text-xl font-medium text-ink">
            {isBase
              ? "Start a preview from the base branch"
              : "Start a preview from the task worktree"}
          </h2>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">
            {isBase
              ? "Runs the detected dev command from your current project checkout (your base branch, usually main or master) and proxies it here. Dependency install is explicit and not run automatically."
              : "Runs the detected dev command from the task worktree and proxies it here. Dependency install is explicit and not run automatically."}
          </p>
          <button
            type="button"
            onClick={() => void start()}
            disabled={startPending || (apps.length > 1 && selectedAppId.length === 0)}
            className="eka-button eka-button-primary mt-4"
          >
            {startPending ? "Starting…" : isBase ? "Start base branch preview" : "Start preview"}
          </button>
        </section>
      ) : (
        <PreviewFrame
          preview={preview}
          consoleEntries={consoleEntries}
          onStop={() => void stop()}
          onRestart={() => void restart()}
          stopPending={stopPreview.isPending}
          restartPending={stopPreview.isPending || startPending}
          onOpenConsole={() => setShowConsole(true)}
        />
      )}

      {blankPage ? (
        <section className="eka-card p-5">
          <p className="eka-kicker">Blank page?</p>
          <p className="mt-1 text-sm text-muted">
            The preview is ready but no console messages were captured. Open the browser console in
            the new tab, or check the server log for build errors.
          </p>
        </section>
      ) : null}

      {showConsole ? (
        <section className="eka-card p-5">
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
                  className="rounded-lg border border-line bg-canvas p-2.5"
                >
                  <p className="break-all font-mono text-[11px] font-medium text-muted">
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
