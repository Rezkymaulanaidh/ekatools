import type { RunDto, RunEvent } from "@ekatools/shared";
import { ErrorBanner } from "../components/ErrorBanner";
import { Icon } from "../components/Icon";
import { getSessionToken } from "../lib/api";
import { useCancelRun, useRerunTaskMutation, useRun, useRunEvents } from "../lib/queries";
import {
  budgetPercent,
  formatTokens,
  groupRunEvents,
  isLiveRunStatus,
  runStatusLabel,
  runStatusStyle,
  summarizeRun,
} from "../lib/run";
import { canRerunRunStatus, rerunAttemptLabel, rerunRunPath } from "../lib/task-rerun";

export interface TaskRunViewProps {
  projectId: string;
  taskId: string;
  runId: string;
  onNavigate: (path: string) => void;
}

function describeEvent(event: RunEvent): { label: string; detail: string | null } {
  switch (event.type) {
    case "run.started":
      return { label: `agent ${event.agent}`, detail: event.model ?? null };
    case "agent.message":
      return { label: "message", detail: event.text };
    case "tool.call":
      return { label: `call ${event.tool}`, detail: JSON.stringify(event.input) };
    case "tool.result":
      return { label: `${event.tool} ${event.ok ? "ok" : "failed"}`, detail: event.summary };
    case "tool.denied":
      return { label: `denied ${event.tool}`, detail: event.reason };
    case "command.output":
      return { label: `[${event.stream}]`, detail: event.chunk };
    case "usage.updated":
      return {
        label: "usage",
        detail: `${formatTokens(event.prompt)} in / ${formatTokens(event.output)} out`,
      };
    case "budget.warning":
      return {
        label: "budget warning",
        detail: `${formatTokens(event.used)} / ${formatTokens(event.limit)}`,
      };
    case "run.finished":
      return { label: `finished ${event.status}`, detail: event.summary };
    case "run.failed":
      return { label: `failed ${event.status}`, detail: event.error };
    case "run.cancelled":
      return { label: "cancelled", detail: event.reason ?? null };
  }
}

function Timeline({ events }: { events: RunEvent[] }) {
  const groups = groupRunEvents(events);
  return (
    <ol className="space-y-1.5">
      {groups.map((group) => {
        const first = group.events[0];
        if (!first) return null;
        const described = describeEvent(first);
        const isError =
          first.type === "run.failed" ||
          first.type === "tool.denied" ||
          (first.type === "tool.result" && !first.ok);
        const isTerminal = group.kind === "terminal";
        return (
          <li
            key={`${group.kind}-${group.seq}`}
            className={`rounded-lg border px-2.5 py-2 font-mono text-[11px] leading-relaxed ${
              isTerminal
                ? runStatusStyle(first.type === "run.finished" ? "succeeded" : "failed")
                : isError
                  ? "border-status-danger-border bg-status-danger-bg text-status-danger-text"
                  : "border-line bg-canvas text-muted"
            }`}
          >
            <span className="text-ink">{group.seq}</span> {described.label}
            {described.detail ? <span className="ml-2 break-all">{described.detail}</span> : null}
            {group.events.length > 1 ? (
              <span className="ml-2 text-[11px] opacity-70">+{group.events.length - 1} more</span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

export function TaskRunView({ projectId, taskId, runId, onNavigate }: TaskRunViewProps) {
  const tokenPresent = getSessionToken() !== null;
  const run = useRun(runId);
  const stream = useRunEvents(runId);
  const cancelRun = useCancelRun();
  const rerun = useRerunTaskMutation(projectId);

  const rerunTask = async () => {
    try {
      const result = await rerun.mutateAsync(taskId);
      onNavigate(rerunRunPath(projectId, taskId, result.runId));
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  if (!tokenPresent) {
    return (
      <section className="eka-card mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-2xl font-medium text-ink">
          Open this studio via <code>eka open</code>
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          The run view needs the session token printed by the CLI.
        </p>
      </section>
    );
  }

  const runData: RunDto | undefined = run.data?.run;
  const summary = summarizeRun(stream.events);
  const budgetLimit = 200_000;
  const used = summary.prompt + summary.output;
  const percent = budgetPercent(used, budgetLimit);
  const isLive = stream.status === "live" || stream.status === "connecting";
  const taskLive = isLiveRunStatus(runData?.status);
  const canCancel = isLive || taskLive;
  const terminalEvent = summary.finished;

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
          <p className="eka-kicker mt-3">Agent run</p>
          <h1 className="mt-1 font-display text-3xl font-medium text-ink">
            {taskId} · {runId}
          </h1>
          {runData ? (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className={`eka-status-badge ${runStatusStyle(runData.status)}`}>
                {runStatusLabel(runData.status)}
              </span>
              <span className="font-mono">{runData.agent}</span>
              {runData.agent !== "builtin" ? (
                <span className="eka-status-badge border-status-warn-border bg-status-warn-bg text-status-warn-text">
                  adapter
                </span>
              ) : null}
              {runData.model ? <span className="font-mono">{runData.model}</span> : null}
              <span className="font-mono">{rerunAttemptLabel(runData)}</span>
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {runData && canRerunRunStatus(runData.status) ? (
            <button
              type="button"
              disabled={rerun.isPending}
              onClick={() => void rerunTask()}
              className="eka-button eka-button-primary"
            >
              <Icon name="refresh" size={14} />
              {rerun.isPending ? "Rerunning…" : "Rerun task"}
            </button>
          ) : null}
          {canCancel ? (
            <button
              type="button"
              disabled={cancelRun.isPending}
              onClick={() => void cancelRun.mutateAsync(runId)}
              className="eka-button eka-button-secondary"
            >
              {cancelRun.isPending ? "Cancelling…" : "Cancel run"}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/board`)}
            className="eka-button eka-button-secondary"
          >
            Board
          </button>
        </div>
      </header>

      {run.error ? <ErrorBanner error={run.error} title="Could not load run" /> : null}
      {stream.error ? (
        <ErrorBanner error={new Error(stream.error)} title="Run stream failed" />
      ) : null}
      {cancelRun.error ? (
        <ErrorBanner error={cancelRun.error} title="Could not cancel run" />
      ) : null}
      {rerun.error ? <ErrorBanner error={rerun.error} title="Could not rerun task" /> : null}

      <section className="eka-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="eka-kicker">Budget</p>
            <p className="mt-1 font-mono text-xs text-muted">
              {formatTokens(used)} / {formatTokens(budgetLimit)} tokens
            </p>
          </div>
          <p className="font-mono text-[11px] text-muted">
            {stream.status === "connecting"
              ? "connecting…"
              : stream.status === "live"
                ? "live"
                : stream.status === "done"
                  ? "finished"
                  : "error"}
          </p>
        </div>
        <div
          role="progressbar"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-canvas"
        >
          <div
            className={`h-full ${percent > 85 ? "bg-[var(--eka-danger)]" : "bg-[var(--eka-accent)]"}`}
            style={{ width: `${percent}%` }}
          />
        </div>
      </section>

      {terminalEvent ? (
        <section
          role="status"
          className={`rounded-xl border px-3.5 py-2.5 ${runStatusStyle(
            terminalEvent.type === "run.finished" ? "succeeded" : "failed",
          )}`}
        >
          <p className="font-mono text-[11px] font-semibold">
            {terminalEvent.type === "run.finished"
              ? "Run finished"
              : terminalEvent.type === "run.failed"
                ? "Run failed"
                : "Run cancelled"}
          </p>
          <p className="mt-1 text-sm font-medium">
            {terminalEvent.type === "run.finished"
              ? terminalEvent.summary
              : terminalEvent.type === "run.failed"
                ? terminalEvent.error
                : terminalEvent.type === "run.cancelled"
                  ? (terminalEvent.reason ?? "Cancelled by user.")
                  : null}
          </p>
        </section>
      ) : null}

      <section className="eka-card p-5">
        <p className="eka-kicker">Event timeline</p>
        {stream.events.length === 0 && runData?.status === "queued" ? (
          <p className="mt-2 text-sm text-muted">Waiting in queue…</p>
        ) : stream.events.length === 0 && stream.status === "connecting" ? (
          <p className="mt-2 text-sm text-muted">Waiting for events…</p>
        ) : stream.events.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No events recorded yet.</p>
        ) : (
          <div className="mt-2">
            <Timeline events={stream.events} />
          </div>
        )}
      </section>
    </div>
  );
}
