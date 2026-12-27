import {
  continuousStateLabel,
  continuousStopConfirmationMessage,
  describeContinuousStatus,
} from "../lib/continuous";
import { type ContinuousAction, useContinuousAction, useContinuousStatus } from "../lib/queries";
import { ErrorBanner } from "./ErrorBanner";

export interface ContinuousControlsProps {
  projectId: string;
  projectName: string;
  compact?: boolean;
}

export function ContinuousControls({
  projectId,
  projectName,
  compact = false,
}: ContinuousControlsProps) {
  const statusQuery = useContinuousStatus(projectId);
  const action = useContinuousAction(projectId);
  const status = statusQuery.data?.status;
  const pending = action.isPending;
  const disabled = pending || !status;

  const runAction = (next: ContinuousAction) => {
    void action.mutateAsync(next).catch(() => undefined);
  };

  const stop = () => {
    if (!window.confirm(continuousStopConfirmationMessage(projectName))) return;
    runAction("stop");
  };

  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {status ? (
          <span
            className="rounded-sm border border-line bg-canvas px-2 py-1 font-mono text-[10px] uppercase tracking-[0.08em] text-muted"
            title={describeContinuousStatus(status)}
          >
            {continuousStateLabel(status.state)}
          </span>
        ) : null}
        {status?.state === "stopped" || !status ? (
          <button
            type="button"
            className="eka-button eka-button-secondary px-2 py-1 text-[11px]"
            disabled={disabled}
            onClick={() => runAction("start")}
          >
            Start
          </button>
        ) : status.state === "paused" ? (
          <button
            type="button"
            className="eka-button eka-button-secondary px-2 py-1 text-[11px]"
            disabled={disabled}
            onClick={() => runAction("resume")}
          >
            Resume
          </button>
        ) : (
          <button
            type="button"
            className="eka-button eka-button-secondary px-2 py-1 text-[11px]"
            disabled={disabled}
            onClick={() => runAction("pause")}
          >
            Pause
          </button>
        )}
        {status && status.state !== "stopped" ? (
          <button
            type="button"
            className="eka-button eka-button-quiet px-2 py-1 text-[11px]"
            disabled={disabled}
            onClick={stop}
          >
            Stop
          </button>
        ) : null}
        {(action.error ?? statusQuery.error) ? (
          <ErrorBanner error={action.error ?? statusQuery.error} title="Continuous mode error" />
        ) : null}
      </div>
    );
  }

  return (
    <section className="eka-card space-y-3 p-4" aria-label="Continuous mode">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eka-kicker">Continuous mode</p>
          <p className="mt-1 text-sm text-ink">
            {status ? describeContinuousStatus(status) : "Loading scheduler status…"}
          </p>
          {status ? (
            <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
              {status.maxConcurrentRuns} max concurrent · auto-approve{" "}
              {status.autoApprove ? "on" : "off"}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="eka-button eka-button-secondary"
            disabled={disabled || status?.state !== "stopped"}
            onClick={() => runAction("start")}
          >
            Start
          </button>
          <button
            type="button"
            className="eka-button eka-button-secondary"
            disabled={disabled || status?.state !== "running"}
            onClick={() => runAction("pause")}
          >
            Pause
          </button>
          <button
            type="button"
            className="eka-button eka-button-secondary"
            disabled={disabled || status?.state !== "paused"}
            onClick={() => runAction("resume")}
          >
            Resume
          </button>
          <button
            type="button"
            className="eka-button eka-button-quiet"
            disabled={disabled || status?.state === "stopped"}
            onClick={stop}
          >
            Stop
          </button>
        </div>
      </div>
      {status ? (
        <div className="grid grid-cols-3 gap-2 font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
          <span>{status.activeRunIds.length} active</span>
          <span>{status.queuedRunIds.length} queued</span>
          <span>{status.readyTaskIds.length} ready</span>
        </div>
      ) : null}
      {action.isPending ? <p className="text-xs text-muted">Applying continuous action…</p> : null}
      {(action.error ?? statusQuery.error) ? (
        <ErrorBanner error={action.error ?? statusQuery.error} title="Continuous mode error" />
      ) : null}
    </section>
  );
}
