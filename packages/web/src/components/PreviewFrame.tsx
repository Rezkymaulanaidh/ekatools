import { useState } from "react";
import { type ConsoleEntry, previewStatusStyle } from "../lib/preview";
import type { PreviewDto } from "../lib/queries";

export interface PreviewFrameProps {
  preview: PreviewDto;
  consoleEntries: ConsoleEntry[];
  onStop: () => void;
  onRestart: () => void;
  stopPending: boolean;
  restartPending: boolean;
  onOpenConsole: () => void;
}

export function PreviewFrame({
  preview,
  consoleEntries,
  onStop,
  onRestart,
  stopPending,
  restartPending,
  onOpenConsole,
}: PreviewFrameProps) {
  const [presetId, setPresetId] = useState<"mobile" | "tablet" | "desktop">("desktop");
  const [reloadKey, setReloadKey] = useState(0);
  const width = presetId === "mobile" ? 390 : presetId === "tablet" ? 768 : null;

  const proxySrc = `/preview/${encodeURIComponent(preview.id)}/`;

  return (
    <section className="eka-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(["mobile", "tablet", "desktop"] as const).map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setPresetId(preset)}
              aria-pressed={presetId === preset}
              className={`eka-button eka-button-quiet ${presetId === preset ? "text-ink" : "text-muted"}`}
            >
              {preset}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={proxySrc}
            target="_blank"
            rel="noreferrer"
            className="eka-button eka-button-secondary"
          >
            Open in new tab
          </a>
          <button
            type="button"
            onClick={() => setReloadKey((key) => key + 1)}
            className="eka-button eka-button-secondary"
          >
            Reload
          </button>
          <button
            type="button"
            onClick={onRestart}
            disabled={restartPending}
            className="eka-button eka-button-secondary"
          >
            {restartPending ? "Restarting…" : "Restart"}
          </button>
          <button
            type="button"
            onClick={onStop}
            disabled={stopPending}
            className="eka-button eka-button-secondary"
          >
            {stopPending ? "Stopping…" : "Stop"}
          </button>
        </div>
      </div>

      <div
        role="status"
        className={`mt-3 flex flex-wrap items-center gap-2 rounded-sm border px-3 py-2 ${previewStatusStyle(preview.status)}`}
      >
        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em]">
          {preview.status}
        </span>
        <span className="font-mono text-[11px]">
          {preview.framework} · port {preview.port}
        </span>
        {consoleEntries.length > 0 ? (
          <button
            type="button"
            onClick={onOpenConsole}
            className="ml-auto font-mono text-[11px] underline underline-offset-2"
          >
            {consoleEntries.length} console message{consoleEntries.length === 1 ? "" : "s"}
          </button>
        ) : null}
      </div>

      <div className="mt-3 flex justify-center overflow-x-auto rounded-sm border border-line bg-canvas p-2">
        <iframe
          key={reloadKey}
          src={proxySrc}
          title={
            preview.taskId === "base"
              ? "Preview of base branch"
              : `Preview of task ${preview.taskId}`
          }
          sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer"
          className="h-[560px] rounded-sm border border-line bg-white"
          style={width !== null ? { width } : { width: "100%" }}
        />
      </div>
    </section>
  );
}
