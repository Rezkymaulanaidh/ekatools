import type { GraphResponse, TaskStatus } from "@ekatools/shared";
import { type ReactNode, useState } from "react";
import { ErrorBanner } from "../components/ErrorBanner";
import { Icon } from "../components/Icon";
import { MermaidDiagram } from "../components/MermaidDiagram";
import { getSessionToken } from "../lib/api";
import {
  formatPercent,
  INSIGHTS_TABS,
  type InsightsTab,
  moduleMapSummary,
  statusChips,
} from "../lib/insights";
import { useGraph, useProject } from "../lib/queries";

export interface InsightsViewProps {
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

const statusBarStyles: Record<TaskStatus, string> = {
  backlog: "bg-status-neutral-border",
  ready: "bg-status-info-border",
  running: "bg-status-info-text",
  review: "bg-status-warn-border",
  changes: "bg-status-warn-border",
  done: "bg-accent",
  blocked: "bg-status-danger-border",
  failed: "bg-status-danger-text",
  cancelled: "bg-status-neutral-border",
};

function PanelShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <section className="eka-card flex min-h-64 flex-col p-5">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-4">
        <div>
          <h2 className="font-display text-xl font-medium text-ink">{title}</h2>
          {subtitle !== undefined ? (
            <p className="mt-1 font-mono text-[11px] text-muted">{subtitle}</p>
          ) : null}
        </div>
      </div>
      <div className="mt-4 flex-1">{children}</div>
    </section>
  );
}

function ProgressSummaryCard({
  progress,
}: {
  progress: NonNullable<GraphResponse["task"]>["progress"];
}) {
  const chips = statusChips(progress.counts);
  const ratio = Math.min(1, Math.max(0, progress.percent / 100));
  return (
    <section className="eka-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eka-kicker">Task completion</p>
          <p className="mt-2 text-sm text-muted">
            <span className="font-medium text-ink tabular-nums">{progress.done}</span> of{" "}
            <span className="tabular-nums">{progress.total}</span> tasks done
          </p>
        </div>
        <p className="font-display text-4xl leading-none text-ink tabular-nums">
          {formatPercent(progress.percent)}
        </p>
      </div>
      <div
        role="progressbar"
        aria-valuenow={progress.percent}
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
      {chips.length > 0 ? (
        <ul className="mt-4 flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <li key={chip.status} className={`eka-status-badge ${statusStyles[chip.status]}`}>
              {chip.status}
              <span className="font-mono tabular-nums">{chip.count}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-xs text-muted">No tasks yet.</p>
      )}
      {progress.nextTask ? (
        <p className="mt-4 border-t border-line pt-3 text-xs text-muted">
          Next up:{" "}
          <span className="font-mono font-medium text-ink">
            {progress.nextTask.id} {progress.nextTask.title}
          </span>
        </p>
      ) : null}
    </section>
  );
}

function ProgressChart({ counts, total }: { counts: Record<TaskStatus, number>; total: number }) {
  const rows = statusChips(counts);
  if (rows.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-line bg-canvas px-4 py-8 text-center text-xs text-muted">
        No tasks yet. Generate a plan first.
      </p>
    );
  }
  const max = Math.max(...rows.map((row) => row.count), 1);
  return (
    <div className="space-y-3.5">
      {rows.map((row) => (
        <div
          key={row.status}
          className="grid grid-cols-[84px_minmax(0,1fr)_32px] items-center gap-3"
        >
          <span className="truncate font-mono text-[11px] capitalize text-muted">{row.status}</span>
          <div className="h-2.5 overflow-hidden rounded-full bg-canvas">
            <div
              className={`h-full w-full origin-left rounded-full transition-transform duration-500 ease-[var(--eka-ease)] ${statusBarStyles[row.status]}`}
              style={{ transform: `scaleX(${row.count / max})` }}
              title={`${row.status}: ${row.count} of ${total}`}
            />
          </div>
          <span className="text-right font-mono text-[11px] text-ink tabular-nums">
            {row.count}
          </span>
        </div>
      ))}
      <p className="border-t border-line pt-3 font-mono text-[11px] text-muted">{total} total</p>
    </div>
  );
}

export function ModuleMapPanel({
  module,
  loading = false,
}: {
  module?: GraphResponse["module"] | null;
  loading?: boolean;
}) {
  const summary = moduleMapSummary(module);
  return (
    <PanelShell title="Module map" subtitle={summary.subtitle}>
      {summary.warning ? (
        <p
          role="status"
          className="mb-3 rounded-xl border border-status-warn-border bg-status-warn-bg px-3.5 py-2.5 text-xs text-status-warn-text"
        >
          {summary.warning}
        </p>
      ) : null}
      {module ? (
        <MermaidDiagram code={module.mermaid} title="Module map" />
      ) : (
        <p className="text-xs text-muted">{loading ? "Loading…" : "No module map."}</p>
      )}
    </PanelShell>
  );
}

export function InsightsView({ projectId, onNavigate }: InsightsViewProps) {
  const tokenPresent = getSessionToken() !== null;
  const project = useProject(projectId);
  const [tab, setTab] = useState<InsightsTab>("task");
  const graph = useGraph(projectId, tab === "progress" ? "task" : tab);

  if (!tokenPresent) {
    return (
      <section className="eka-card eka-grid-surface mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-2xl font-medium text-ink">
          Open this studio via <code>eka open</code>
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          The insights view needs the session token printed by the CLI.
        </p>
      </section>
    );
  }

  const progress = graph.data?.task?.progress;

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
          <p className="eka-kicker mt-3">Insights</p>
          <h1 className="mt-1 font-display text-3xl font-medium text-ink">
            {project.data?.project.name ?? "Loading project…"}
          </h1>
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
            onClick={() => onNavigate(`/p/${projectId}/board`)}
            className="eka-button eka-button-secondary"
          >
            Board
          </button>
        </div>
      </header>

      {project.error ? <ErrorBanner error={project.error} title="Could not load project" /> : null}
      {graph.error ? <ErrorBanner error={graph.error} title="Could not load graph" /> : null}

      <div
        role="tablist"
        aria-label="Insights sections"
        className="inline-flex flex-wrap gap-1 rounded-xl border border-line bg-surface p-1"
      >
        {INSIGHTS_TABS.map((definition) => (
          <button
            key={definition.id}
            type="button"
            role="tab"
            aria-selected={tab === definition.id}
            onClick={() => setTab(definition.id)}
            className="eka-tab border-transparent bg-transparent px-3 py-1.5 shadow-none"
          >
            {definition.label}
          </button>
        ))}
      </div>

      {tab === "task" ? (
        <div className="eka-stagger space-y-4">
          {progress ? <ProgressSummaryCard progress={progress} /> : null}
          <PanelShell title="Task graph" subtitle="Dependency order">
            {graph.data?.task ? (
              <MermaidDiagram code={graph.data.task.mermaid} />
            ) : (
              <p className="text-xs text-muted">
                {graph.isLoading ? "Loading…" : "No task graph."}
              </p>
            )}
          </PanelShell>
        </div>
      ) : null}

      {tab === "module" ? (
        <ModuleMapPanel module={graph.data?.module} loading={graph.isLoading} />
      ) : null}

      {tab === "progress" ? (
        <div className="eka-stagger grid gap-4 lg:grid-cols-[1fr_1.4fr]">
          {progress ? <ProgressSummaryCard progress={progress} /> : null}
          <PanelShell title="Progress" subtitle="Tasks by status">
            {progress ? (
              <ProgressChart counts={progress.counts} total={progress.total} />
            ) : (
              <p className="text-xs text-muted">{graph.isLoading ? "Loading…" : "No tasks yet."}</p>
            )}
          </PanelShell>
        </div>
      ) : null}
    </div>
  );
}
