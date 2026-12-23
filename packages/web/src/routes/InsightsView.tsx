import type { GraphResponse, TaskStatus } from "@ekatools/shared";
import { useState } from "react";
import { ErrorBanner } from "../components/ErrorBanner";
import { MermaidDiagram } from "../components/MermaidDiagram";
import { getSessionToken } from "../lib/api";
import {
  formatPercent,
  INSIGHTS_TABS,
  type InsightsTab,
  progressBarWidth,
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

function PanelShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="eka-card flex min-h-64 flex-col p-4">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
        <div>
          <h2 className="font-display text-xl font-semibold text-ink">{title}</h2>
          {subtitle !== undefined ? (
            <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
              {subtitle}
            </p>
          ) : null}
        </div>
      </div>
      <div className="mt-3 flex-1">{children}</div>
    </section>
  );
}

function ProgressSummaryCard({
  progress,
}: {
  progress: NonNullable<GraphResponse["task"]>["progress"];
}) {
  const chips = statusChips(progress.counts);
  return (
    <section className="eka-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold text-ink">
          {progress.done} of {progress.total} tasks done
        </p>
        <p className="font-mono text-lg font-semibold text-ink">
          {formatPercent(progress.percent)}
        </p>
      </div>
      <div
        role="progressbar"
        aria-valuenow={progress.percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Task completion"
        className="mt-3 h-2 w-full overflow-hidden rounded-sm border border-line bg-canvas"
      >
        <div
          className="h-full bg-accent transition-[width] duration-300"
          style={{ width: progressBarWidth(progress.percent) }}
        />
      </div>
      {chips.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <li
              key={chip.status}
              className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] ${statusStyles[chip.status]}`}
            >
              {chip.status}
              <span className="tabular-nums">{chip.count}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-muted">No tasks yet.</p>
      )}
      {progress.nextTask ? (
        <p className="mt-3 text-[11px] text-muted">
          Next up:{" "}
          <span className="font-mono font-semibold text-ink">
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
    return <p className="text-xs text-muted">No tasks yet. Generate a plan first.</p>;
  }
  const max = Math.max(...rows.map((row) => row.count), 1);
  return (
    <div className="space-y-2.5">
      {rows.map((row) => (
        <div key={row.status} className="flex items-center gap-2">
          <span className="w-20 shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
            {row.status}
          </span>
          <div className="h-5 flex-1 overflow-hidden rounded-sm border border-line bg-canvas">
            <div
              className={`h-full ${statusStyles[row.status]}`}
              style={{ width: `${Math.round((row.count / max) * 100)}%` }}
            />
          </div>
          <span className="w-10 shrink-0 text-right font-mono text-[11px] tabular-nums">
            {row.count}
          </span>
        </div>
      ))}
      <p className="pt-1 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
        {total} total
      </p>
    </div>
  );
}

export function InsightsView({ projectId, onNavigate }: InsightsViewProps) {
  const tokenPresent = getSessionToken() !== null;
  const project = useProject(projectId);
  const [tab, setTab] = useState<InsightsTab>("task");
  const graph = useGraph(projectId, tab === "progress" ? "task" : tab);

  if (!tokenPresent) {
    return (
      <section className="eka-card mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-2xl font-semibold text-ink">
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
          <p className="eka-kicker mt-2">Insights</p>
          <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-ink">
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

      <div role="tablist" aria-label="Insights sections" className="flex flex-wrap gap-1.5">
        {INSIGHTS_TABS.map((definition) => (
          <button
            key={definition.id}
            type="button"
            role="tab"
            aria-selected={tab === definition.id}
            onClick={() => setTab(definition.id)}
            className={`eka-button ${tab === definition.id ? "eka-button-primary" : "eka-button-secondary"}`}
          >
            {definition.label}
          </button>
        ))}
      </div>

      {tab === "task" ? (
        <div className="space-y-4">
          {progress ? <ProgressSummaryCard progress={progress} /> : null}
          <PanelShell title="Task graph" subtitle="dependency order">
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
        <PanelShell
          title="Module map"
          subtitle={
            graph.data?.module
              ? `${graph.data.module.nodeCount} nodes · ${graph.data.module.edgeCount} edges${graph.data.module.truncated ? " · truncated" : ""}`
              : "imports"
          }
        >
          {graph.data?.module ? (
            <MermaidDiagram code={graph.data.module.mermaid} />
          ) : (
            <p className="text-xs text-muted">{graph.isLoading ? "Loading…" : "No module map."}</p>
          )}
        </PanelShell>
      ) : null}

      {tab === "progress" ? (
        <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
          {progress ? <ProgressSummaryCard progress={progress} /> : null}
          <PanelShell title="Progress" subtitle="tasks by status">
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
