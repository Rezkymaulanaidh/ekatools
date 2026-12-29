import {
  continuousStateLabel,
  continuousStopConfirmationMessage,
  describeContinuousStatus,
} from "../lib/continuous";
import { type ContinuousAction, useContinuousAction, useContinuousStatus } from "../lib/queries";
import { ErrorBanner } from "./ErrorBanner";
import { Icon } from "./Icon";

export interface ContinuousControlsProps {
  projectId: string;
  projectName: string;
  compact?: boolean;
  rail?: boolean;
}

export function ContinuousControls({
  projectId,
  projectName,
  compact = false,
  rail = false,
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

  const isLive = status?.state === "running";
  const controlError = action.error ?? statusQuery.error;

  if (compact && rail) {
    const label = !status
      ? "Start"
      : status.state === "paused"
        ? "Resume"
        : status.state === "stopped"
          ? "Start"
          : "Pause";
    const actionName: ContinuousAction =
      !status || status.state === "stopped"
        ? "start"
        : status.state === "paused"
          ? "resume"
          : "pause";
    const actionIcon =
      !status || status.state === "stopped" || status.state === "paused" ? "play" : "pause";
    return (
      <div className="flex flex-col items-center gap-1.5">
        {status ? (
          <span
            role="status"
            aria-label={`Continuous mode: ${continuousStateLabel(status.state)}`}
            title={describeContinuousStatus(status)}
            className="inline-flex h-7 w-9 items-center justify-center rounded-lg border border-line bg-canvas"
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                isLive ? "eka-live-dot bg-status-ok-text" : "bg-status-neutral-border"
              }`}
            />
          </span>
        ) : null}
        <button
          type="button"
          aria-label={`${label} continuous mode`}
          title={`${label} continuous mode`}
          className="eka-button eka-button-secondary eka-button-icon h-8 min-h-0 w-9"
          disabled={disabled}
          onClick={() => runAction(actionName)}
        >
          <Icon name={actionIcon} size={13} />
        </button>
        {status && status.state !== "stopped" ? (
          <button
            type="button"
            aria-label="Stop continuous mode"
            title="Stop continuous mode"
            className="eka-button eka-button-quiet eka-button-icon h-8 min-h-0 w-9"
            disabled={disabled}
            onClick={stop}
          >
            <Icon name="square" size={12} />
          </button>
        ) : null}
        {controlError ? (
          <span
            role="alert"
            title={controlError instanceof Error ? controlError.message : "Continuous mode error"}
            className="text-[11px] font-semibold text-status-danger-text"
          >
            !
          </span>
        ) : null}
      </div>
    );
  }

  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {status ? (
          <span
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-2 py-1 text-[11px] font-medium text-muted"
            title={describeContinuousStatus(status)}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                isLive ? "eka-live-dot bg-status-ok-text" : "bg-status-neutral-border"
              }`}
            />
            {continuousStateLabel(status.state)}
          </span>
        ) : null}
        {status?.state === "stopped" || !status ? (
          <button
            type="button"
            className="eka-button eka-button-secondary min-h-0 px-2.5 py-1 text-xs"
            disabled={disabled}
            onClick={() => runAction("start")}
          >
            <Icon name="play" size={12} />
            Start
          </button>
        ) : status.state === "paused" ? (
          <button
            type="button"
            className="eka-button eka-button-secondary min-h-0 px-2.5 py-1 text-xs"
            disabled={disabled}
            onClick={() => runAction("resume")}
          >
            <Icon name="play" size={12} />
            Resume
          </button>
        ) : (
          <button
            type="button"
            className="eka-button eka-button-secondary min-h-0 px-2.5 py-1 text-xs"
            disabled={disabled}
            onClick={() => runAction("pause")}
          >
            <Icon name="pause" size={12} />
            Pause
          </button>
        )}
        {status && status.state !== "stopped" ? (
          <button
            type="button"
            aria-label="Stop continuous mode"
            title="Stop continuous mode"
            className="eka-button eka-button-quiet eka-button-icon min-h-0 h-7 w-7"
            disabled={disabled}
            onClick={stop}
          >
            <Icon name="square" size={12} />
          </button>
        ) : null}
        {controlError ? <ErrorBanner error={controlError} title="Continuous mode error" /> : null}
      </div>
    );
  }

  return (
    <section className="eka-card space-y-3 p-5" aria-label="Continuous mode">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eka-kicker">Continuous mode</p>
          <p className="mt-1.5 text-sm text-ink">
            {status ? describeContinuousStatus(status) : "Loading scheduler status…"}
          </p>
          {status ? (
            <p className="mt-1 text-[12px] text-muted">
              {status.maxConcurrentRuns} max concurrent · auto-approve{" "}
              {status.autoApprove ? "on" : "off"}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="eka-button eka-button-primary"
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
        <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line pt-3 text-[12px] text-muted">
          <span className="tabular-nums">{status.activeRunIds.length} active</span>
          <span className="tabular-nums">{status.queuedRunIds.length} queued</span>
          <span className="tabular-nums">{status.readyTaskIds.length} ready</span>
        </div>
      ) : null}
      {action.isPending ? <p className="text-xs text-muted">Applying continuous action…</p> : null}
      {(action.error ?? statusQuery.error) ? (
        <ErrorBanner error={action.error ?? statusQuery.error} title="Continuous mode error" />
      ) : null}
    </section>
  );
}
