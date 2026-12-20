import type { TaskDto, TaskStatus } from "@ekatools/shared";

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

export interface TaskListProps {
  tasks: readonly TaskDto[];
}

export function TaskList({ tasks }: TaskListProps) {
  if (tasks.length === 0) {
    return (
      <p className="rounded-sm border border-dashed border-line bg-canvas px-3 py-6 text-center text-xs text-muted">
        No tasks yet. Generate a plan to create the dependency-ordered task list.
      </p>
    );
  }

  return (
    <ol className="space-y-2.5">
      {tasks.map((task) => (
        <li key={task.id} className="eka-card p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
                {task.id} · P{task.priority} · {task.estimateRuns} run
                {task.estimateRuns === 1 ? "" : "s"}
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
                className={`inline-flex items-center rounded-sm border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] ${statusStyles[task.status]}`}
              >
                {task.status}
              </span>
            </div>
          </div>

          <p className="mt-2 text-xs leading-relaxed text-ink/90">{task.description}</p>

          <div className="mt-2 flex flex-wrap gap-1.5">
            {task.requirementIds.map((requirementId) => (
              <span key={requirementId} className="eka-chip">
                {requirementId}
              </span>
            ))}
            {task.dependsOn.length > 0 ? (
              <span className="eka-chip">depends on {task.dependsOn.join(", ")}</span>
            ) : (
              <span className="eka-chip">no dependencies</span>
            )}
          </div>

          {task.acceptance.length > 0 ? (
            <details className="mt-2">
              <summary className="cursor-pointer font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                Acceptance ({task.acceptance.length})
              </summary>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs leading-relaxed text-ink/90">
                {task.acceptance.map((criterion) => (
                  <li key={criterion}>{criterion}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
