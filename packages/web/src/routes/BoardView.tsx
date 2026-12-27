import type { TaskBoard, TaskBoardItem, TaskStatus } from "@ekatools/shared";
import { ContinuousControls } from "../components/ContinuousControls";
import { ErrorBanner } from "../components/ErrorBanner";
import { getSessionToken } from "../lib/api";
import { useBoard, useProject } from "../lib/queries";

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

interface BoardColumn {
  key: string;
  title: string;
  statuses: TaskStatus[];
}

const COLUMNS: BoardColumn[] = [
  { key: "blocked", title: "Blocked", statuses: ["blocked"] },
  { key: "ready", title: "Ready", statuses: ["ready"] },
  {
    key: "active",
    title: "In progress / Review / Changes",
    statuses: ["running", "review", "changes"],
  },
  { key: "done", title: "Done", statuses: ["done"] },
  { key: "other", title: "Other", statuses: ["backlog", "failed", "cancelled"] },
];

function TaskCard({
  task,
  projectId,
  onNavigate,
}: {
  task: TaskBoardItem;
  projectId: string;
  onNavigate: (path: string) => void;
}) {
  const reviewable =
    task.boardStatus !== "done" &&
    task.boardStatus !== "cancelled" &&
    task.boardStatus !== "failed";
  return (
    <article className="eka-card p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
            {task.id} · P{task.priority}
          </p>
          <h3 className="mt-1 text-sm font-semibold leading-snug text-ink">{task.title}</h3>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {task.stale ? (
            <span className="eka-chip border-status-stale-border bg-status-stale-bg text-status-stale-text">
              stale
            </span>
          ) : null}
          <span
            className={`inline-flex items-center rounded-sm border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] ${statusStyles[task.boardStatus]}`}
          >
            {task.boardStatus}
          </span>
        </div>
      </div>
      {task.branch ? (
        <p className="mt-2 break-all font-mono text-[10px] text-muted">branch {task.branch}</p>
      ) : null}
      {task.blockedBy.length > 0 ? (
        <p className="mt-1.5 text-[11px] leading-relaxed text-status-danger-text">
          Blocked by{" "}
          {task.blockedBy.map((dependency) => `${dependency.id} (${dependency.status})`).join(", ")}
        </p>
      ) : null}
      {reviewable ? (
        <button
          type="button"
          onClick={() => onNavigate(`/p/${projectId}/tasks/${task.id}`)}
          className="eka-button eka-button-quiet mt-2"
        >
          {task.worktreePath ? "Review diff" : "Open task"}
        </button>
      ) : null}
    </article>
  );
}

export function BoardView({ projectId, onNavigate }: BoardViewProps) {
  const tokenPresent = getSessionToken() !== null;
  const board = useBoard(projectId);
  const project = useProject(projectId);
  const projectName = project.data?.project.name ?? projectId;
  const data: TaskBoard | undefined = board.data;

  if (!tokenPresent) {
    return (
      <section className="eka-card mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-2xl font-semibold text-ink">
          Open this studio via <code>eka open</code>
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          The board needs the session token printed by the CLI.
        </p>
      </section>
    );
  }

  return (
    <div className="eka-reveal space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}`)}
            className="eka-button eka-button-quiet"
          >
            ← Project overview
          </button>
          <p className="eka-kicker mt-2">Task board</p>
          <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-ink">
            Work in flight
          </h1>
        </div>
        <div className="flex flex-wrap items-start justify-end gap-2">
          <ContinuousControls projectId={projectId} projectName={projectName} />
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
        </div>
      </header>

      {board.error ? <ErrorBanner error={board.error} title="Could not load board" /> : null}

      {data ? (
        <section className="eka-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-semibold text-ink">
              {data.progress.done} of {data.progress.total} tasks done
            </p>
            <p className="font-mono text-[11px] text-muted">
              {data.counts.blocked} blocked · {data.counts.ready} ready · {data.counts.running}{" "}
              running · {data.counts.review} review · {data.counts.changes} changes
            </p>
          </div>
          <div
            role="progressbar"
            aria-valuenow={data.progress.percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Task completion"
            className="mt-3 h-2 w-full overflow-hidden rounded-sm border border-line bg-canvas"
          >
            <div
              className="h-full bg-accent transition-[width] duration-300"
              style={{ width: `${Math.min(100, Math.max(0, data.progress.percent))}%` }}
            />
          </div>
        </section>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {COLUMNS.map((column) => {
          const tasks = (data?.tasks ?? []).filter((task) =>
            column.statuses.includes(task.boardStatus),
          );
          return (
            <section key={column.key} className="eka-card p-3">
              <div className="flex items-center justify-between border-b border-line pb-2">
                <h2 className="font-display text-lg font-semibold text-ink">{column.title}</h2>
                <span className="eka-chip">{tasks.length}</span>
              </div>
              <div className="mt-3 space-y-2.5">
                {tasks.length === 0 ? (
                  <p className="rounded-sm border border-dashed border-line bg-canvas px-2 py-4 text-center text-[11px] text-muted">
                    Nothing here.
                  </p>
                ) : (
                  tasks.map((task) => (
                    <TaskCard
                      key={task.id}
                      task={task}
                      projectId={projectId}
                      onNavigate={onNavigate}
                    />
                  ))
                )}
              </div>
            </section>
          );
        })}
      </div>

      {!board.isLoading && data && data.tasks.length === 0 ? (
        <p className="text-center text-sm text-muted">No tasks yet. Generate a plan first.</p>
      ) : null}
    </div>
  );
}
