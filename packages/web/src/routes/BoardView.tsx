import type { TaskBoard, TaskBoardItem, TaskStatus } from "@ekatools/shared";
import { useState } from "react";
import { ContinuousControls } from "../components/ContinuousControls";
import { ErrorBanner } from "../components/ErrorBanner";
import { Icon } from "../components/Icon";
import { PrdDigestCard } from "../components/PrdDigestCard";
import { getSessionToken } from "../lib/api";
import { useArtifacts, useBoard, useProject, useRerunTaskMutation } from "../lib/queries";
import { groupBoardTasks, rerunRunPath } from "../lib/task-rerun";

export interface BoardViewProps {
  projectId: string;
  onNavigate: (path: string) => void;
}

const statusStyles: Record<TaskStatus, string> = {
  backlog: "border-status-neutral-border bg-status-neutral-bg text-status-neutral-text",
  ready: "border-status-info-border bg-status-info-bg text-status-info-text",
  running: "border-status-info-border bg-status-info-bg text-status-info-text",
  review: "border-status-warn-border bg-status-warn-bg text-status-warn-text",
  changes: "border-status-warn-border bg-status-warn-bg text-status-warn-text",
  done: "border-status-ok-border bg-status-ok-bg text-status-ok-text",
  blocked: "border-status-danger-border bg-status-danger-bg text-status-danger-text",
  failed: "border-status-danger-border bg-status-danger-bg text-status-danger-text",
  cancelled: "border-status-neutral-border bg-status-neutral-bg text-status-neutral-text",
};

function TaskCard({
  task,
  projectId,
  onNavigate,
  rerunPending,
  rerunError,
  onRerun,
}: {
  task: TaskBoardItem;
  projectId: string;
  onNavigate: (path: string) => void;
  rerunPending: boolean;
  rerunError: unknown;
  onRerun: () => void;
}) {
  const failed = task.boardStatus === "failed";
  const reviewable = task.boardStatus !== "done" && task.boardStatus !== "cancelled" && !failed;
  return (
    <article
      className={`eka-card-interactive rounded-xl border bg-surface p-3.5 ${
        failed ? "border-status-danger-border" : "border-line"
      } ${task.boardStatus === "running" ? "eka-running-pulse" : ""}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-[11px] font-medium text-muted">
            {task.id} · P{task.priority}
          </p>
          <h3 className="mt-1 text-[13px] font-medium leading-snug text-ink">{task.title}</h3>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {task.stale ? (
            <span className="eka-status-badge border-status-stale-border bg-status-stale-bg text-status-stale-text">
              stale
            </span>
          ) : null}
          <span className={`eka-status-badge ${statusStyles[task.boardStatus]}`}>
            {task.boardStatus}
          </span>
        </div>
      </div>
      {task.branch ? (
        <p className="mt-2 break-all font-mono text-[11px] text-muted">branch {task.branch}</p>
      ) : null}
      {task.blockedBy.length > 0 ? (
        <p className="mt-2 text-[11px] leading-relaxed text-status-danger-text">
          Blocked by{" "}
          {task.blockedBy.map((dependency) => `${dependency.id} (${dependency.status})`).join(", ")}
        </p>
      ) : null}
      {failed ? (
        <div className="mt-2.5 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onRerun}
              disabled={rerunPending}
              className="eka-button eka-button-primary px-2.5 py-1.5 text-xs"
            >
              <Icon name="retry" size={14} />
              {rerunPending ? "Rerunning…" : "Rerun"}
            </button>
            <button
              type="button"
              onClick={() => onNavigate(`/p/${projectId}/tasks/${task.id}`)}
              className="eka-button eka-button-quiet px-2.5 py-1.5 text-xs"
            >
              Open task
              <Icon name="arrow-right" size={14} />
            </button>
          </div>
          {rerunError ? <ErrorBanner error={rerunError} title="Could not rerun task" /> : null}
        </div>
      ) : reviewable ? (
        <button
          type="button"
          onClick={() => onNavigate(`/p/${projectId}/tasks/${task.id}`)}
          className="eka-button eka-button-quiet -ml-2.5 mt-2"
        >
          {task.worktreePath ? "Review diff" : "Open task"}
          <Icon name="arrow-right" size={14} />
        </button>
      ) : null}
    </article>
  );
}

export function BoardView({ projectId, onNavigate }: BoardViewProps) {
  const tokenPresent = getSessionToken() !== null;
  const board = useBoard(projectId);
  const project = useProject(projectId);
  const artifacts = useArtifacts(projectId);
  const rerun = useRerunTaskMutation(projectId);
  const [rerunError, setRerunError] = useState<{ taskId: string; error: unknown } | null>(null);
  const projectName = project.data?.project.name ?? projectId;
  const data: TaskBoard | undefined = board.data;
  const prdArtifact = artifacts.data?.artifacts.find((artifact) => artifact.kind === "prd");

  const rerunTask = async (taskId: string) => {
    setRerunError(null);
    try {
      const result = await rerun.mutateAsync(taskId);
      onNavigate(rerunRunPath(projectId, taskId, result.runId));
    } catch (error) {
      setRerunError({ taskId, error });
      void board.refetch();
      void project.refetch();
    }
  };

  if (!tokenPresent) {
    return (
      <section className="eka-card eka-grid-surface mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-2xl font-medium text-ink">
          Open this studio via <code>eka open</code>
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          The board needs the session token printed by the CLI.
        </p>
      </section>
    );
  }

  const ratio = Math.min(1, Math.max(0, (data?.progress.percent ?? 0) / 100));

  return (
    <div className="eka-reveal space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}`)}
            className="eka-button eka-button-quiet -ml-2.5"
          >
            <Icon name="arrow-left" size={15} />
            Project overview
          </button>
          <p className="eka-kicker mt-3">Task board</p>
          <h1 className="mt-1 font-display text-3xl font-medium text-ink">Work in flight</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/plan`)}
            className="eka-button eka-button-secondary"
          >
            Open plan
          </button>
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/deploy`)}
            className="eka-button eka-button-secondary"
          >
            Deploy
          </button>
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/insights`)}
            className="eka-button eka-button-secondary"
          >
            Insights
          </button>
        </div>
      </header>

      {board.error ? <ErrorBanner error={board.error} title="Could not load board" /> : null}
      {artifacts.error ? (
        <ErrorBanner error={artifacts.error} title="Could not load PRD digest" />
      ) : null}

      <ContinuousControls projectId={projectId} projectName={projectName} />

      {data ? (
        <section className="eka-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="eka-kicker">Task progress</p>
              <p className="mt-2 text-sm text-muted">
                <span className="font-medium text-ink tabular-nums">{data.progress.done}</span> of{" "}
                <span className="tabular-nums">{data.progress.total}</span> tasks done
              </p>
            </div>
            <p className="font-display text-2xl leading-none text-ink tabular-nums">
              {Math.round(data.progress.percent)}%
            </p>
          </div>
          <div
            role="progressbar"
            aria-valuenow={data.progress.percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Task completion"
            className="mt-4 h-2 w-full overflow-hidden rounded-full bg-canvas"
          >
            <div
              className="h-full w-full origin-left rounded-full bg-accent transition-transform duration-500 ease-[var(--eka-ease)]"
              style={{ transform: `scaleX(${ratio})` }}
            />
          </div>
          <p className="mt-3 font-mono text-[11px] leading-relaxed text-muted">
            {data.counts.blocked} blocked · {data.counts.ready} ready · {data.counts.running}{" "}
            running · {data.counts.review} review · {data.counts.changes} changes
          </p>
        </section>
      ) : null}

      {prdArtifact ? (
        <section className="eka-card p-5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="eka-kicker">PRD digest</p>
            <span className="eka-chip">version {prdArtifact.currentVersion}</span>
          </div>
          <PrdDigestCard
            content={prdArtifact.content}
            compact
            onOpenFull={() => onNavigate(`/p/${projectId}/plan`)}
          />
        </section>
      ) : null}

      <div className="eka-stagger grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {groupBoardTasks(data?.tasks ?? []).map(({ column, tasks }) => (
          <section
            key={column.key}
            className={`rounded-2xl border p-4 ${
              column.key === "failed" ? "eka-failed-column" : "border-line bg-canvas/60"
            }`}
          >
            <div className="flex items-center justify-between gap-2 px-0.5 pb-3">
              <h2
                className={`font-display text-lg font-medium ${
                  column.key === "failed" ? "text-status-danger-text" : "text-ink"
                }`}
              >
                {column.title}
              </h2>
              <span
                className={`eka-chip tabular-nums ${
                  column.key === "failed" && tasks.length > 0
                    ? "border-status-danger-border bg-status-danger-bg text-status-danger-text"
                    : ""
                }`}
              >
                {tasks.length}
              </span>
            </div>
            <div className="space-y-2.5">
              {tasks.length === 0 ? (
                <p className="eka-empty-state px-3 py-6 text-[11px] text-muted">Nothing here.</p>
              ) : (
                tasks.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    projectId={projectId}
                    onNavigate={onNavigate}
                    rerunPending={rerun.isPending && rerun.variables === task.id}
                    rerunError={rerunError?.taskId === task.id ? rerunError.error : null}
                    onRerun={() => void rerunTask(task.id)}
                  />
                ))
              )}
            </div>
          </section>
        ))}
      </div>

      {!board.isLoading && data && data.tasks.length === 0 ? (
        <div className="eka-empty-state">
          <p className="text-sm text-muted">No tasks yet. Generate a plan first.</p>
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/plan`)}
            className="eka-button eka-button-primary"
          >
            <Icon name="map" size={14} />
            Open plan
          </button>
        </div>
      ) : null}
    </div>
  );
}
