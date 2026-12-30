import { type ArtifactDto, renderPrdAsMarkdown, type StackArtifact } from "@ekatools/shared";
import { type ReactNode, useState } from "react";
import { ErrorBanner } from "../components/ErrorBanner";
import { Icon } from "../components/Icon";
import { JsonEditor } from "../components/JsonEditor";
import { MermaidDiagram } from "../components/MermaidDiagram";
import { PrdDigestCard } from "../components/PrdDigestCard";
import { GuidedPlanningPanel } from "../components/planning/PlanningChat";
import { TaskList } from "../components/TaskList";
import { VersionHistory } from "../components/VersionHistory";
import { getSessionToken } from "../lib/api";
import { tasksToMermaid } from "../lib/mermaid";
import {
  useArtifactDetails,
  useArtifacts,
  useExportMutation,
  usePlanMutation,
  useProject,
  useRegenerateArtifactMutation,
  useTasks,
  useUpdateArtifactMutation,
} from "../lib/queries";

export interface PlanViewProps {
  projectId: string;
  onNavigate: (path: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStack(content: unknown): StackArtifact | null {
  if (!isRecord(content) || !isRecord(content.primary)) return null;
  return content as unknown as StackArtifact;
}

function PanelShell({
  title,
  version,
  children,
  actions,
}: {
  title: string;
  version?: number;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="eka-card flex min-h-64 flex-col p-5">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
        <div>
          <h2 className="font-display text-xl font-medium text-ink">{title}</h2>
          {version !== undefined ? (
            <p className="mt-0.5 font-mono text-[11px] text-muted">version {version}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1.5">{actions}</div>
      </div>
      <div className="mt-4 flex-1">{children}</div>
    </section>
  );
}

function StackSummary({ content }: { content: unknown }) {
  const stack = asStack(content);
  if (!stack) {
    return <p className="text-xs text-muted">Stack content is not in the expected shape.</p>;
  }
  const primary = stack.primary;
  return (
    <div className="space-y-3 text-sm">
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
        {(
          [
            ["Runtime", primary.runtime],
            ["Framework", primary.framework],
            ["UI", primary.ui],
            ["Database", primary.db],
            ["Deploy", primary.deploy],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="eka-kicker">{label}</dt>
            <dd className="mt-0.5 font-mono text-[11px] leading-relaxed">{value}</dd>
          </div>
        ))}
      </dl>
      <div>
        <p className="eka-kicker">Rationale</p>
        <ul className="mt-1 space-y-1 text-[11px] leading-relaxed">
          {stack.rationale.map((item) => (
            <li key={item.choice}>
              <span className="font-medium text-ink">{item.choice}:</span> {item.why}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <p className="eka-kicker">Alternatives considered</p>
        <ul className="mt-1 space-y-1 text-[11px] leading-relaxed text-muted">
          {stack.alternatives.map((item) => (
            <li key={item.choice}>
              <span className="font-medium text-ink">{item.choice}:</span> {item.why_not}
            </li>
          ))}
        </ul>
      </div>
      {stack.risks.length > 0 ? (
        <div>
          <p className="eka-kicker">Risks</p>
          <ul className="mt-1 list-disc pl-4 text-[11px] leading-relaxed text-muted">
            {stack.risks.map((risk) => (
              <li key={risk}>{risk}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {stack.install.length > 0 ? (
        <div>
          <p className="eka-kicker">Install</p>
          <pre className="mt-1 overflow-x-auto rounded-lg border border-line bg-canvas p-2.5 font-mono text-[11px]">
            {stack.install.join("\n")}
          </pre>
        </div>
      ) : null}
    </div>
  );
}

export function PlanView({ projectId, onNavigate }: PlanViewProps) {
  const tokenPresent = getSessionToken() !== null;
  const project = useProject(projectId);
  const artifacts = useArtifacts(projectId);
  const tasks = useTasks(projectId);
  const plan = usePlanMutation(projectId);
  const updateArtifact = useUpdateArtifactMutation();
  const regenerate = useRegenerateArtifactMutation();
  const exportPlan = useExportMutation();

  const prd = artifacts.data?.artifacts.find((artifact) => artifact.kind === "prd");
  const stack = artifacts.data?.artifacts.find((artifact) => artifact.kind === "stack");
  const tasksArtifact = artifacts.data?.artifacts.find((artifact) => artifact.kind === "tasks");
  const prdDetails = useArtifactDetails(prd?.id);
  const stackDetails = useArtifactDetails(stack?.id);

  const [editing, setEditing] = useState<"prd" | "stack" | null>(null);
  const [prdDraft, setPrdDraft] = useState("");
  const [fullPrdOpen, setFullPrdOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [exported, setExported] = useState<string[]>([]);

  const hasArtifacts = Boolean(prd || stack || tasksArtifact);
  const taskList = tasks.data?.tasks ?? [];
  const staleTasks = taskList.filter((task) => task.stale);

  const generate = async () => {
    setNotice(null);
    try {
      const result = await plan.mutateAsync(hasArtifacts ? { regenerate: true } : {});
      setNotice(
        `Generated plan with ${result.model}: ${result.tasks.length} task${result.tasks.length === 1 ? "" : "s"}.`,
      );
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const generateCustom = async (prompt: string) => {
    setNotice(null);
    try {
      const result = await plan.mutateAsync({ mode: "custom", prompt, regenerate: true });
      setNotice(
        `Generated custom plan with ${result.model}: ${result.tasks.length} task${result.tasks.length === 1 ? "" : "s"}.`,
      );
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const togglePrdEditor = () => {
    if (editing === "prd") {
      setEditing(null);
      return;
    }
    if (!prd) return;
    setPrdDraft(renderPrdAsMarkdown(prd.content));
    setEditing("prd");
  };

  const saveArtifact = async (artifact: ArtifactDto, content: unknown) => {
    setNotice(null);
    try {
      const result = await updateArtifact.mutateAsync({ artifactId: artifact.id, content });
      setEditing(null);
      setNotice(
        result.staleTaskIds.length > 0
          ? `Saved ${artifact.kind} as a new version. ${result.staleTaskIds.length} task${result.staleTaskIds.length === 1 ? " is" : "s are"} now stale.`
          : `Saved ${artifact.kind} as a new version.`,
      );
    } catch {
      // JsonEditor renders the save error inline; the banner shows API detail.
    }
  };

  const restoreArtifact = async (artifact: ArtifactDto, content: unknown) => {
    setNotice(null);
    try {
      const result = await updateArtifact.mutateAsync({ artifactId: artifact.id, content });
      setNotice(
        `Restored ${artifact.kind} as version ${result.artifact.currentVersion}.${
          result.staleTaskIds.length > 0
            ? ` ${result.staleTaskIds.length} task${result.staleTaskIds.length === 1 ? " is" : "s are"} stale.`
            : ""
        }`,
      );
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const regenerateTasks = async () => {
    if (!tasksArtifact) return;
    setNotice(null);
    try {
      const result = await regenerate.mutateAsync({ artifactId: tasksArtifact.id });
      setNotice(`Regenerated tasks as version ${result.artifact.currentVersion}.`);
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const runExport = async (format: "markdown" | "json") => {
    setNotice(null);
    setExported([]);
    try {
      const result = await exportPlan.mutateAsync({ format, projectId });
      setExported(result.files.map((file) => `${file.path} (${file.bytes} bytes)`));
    } catch {
      // Rendered through ErrorBanner.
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
          The plan view needs the session token printed by the CLI.
        </p>
      </section>
    );
  }

  const mutationError =
    plan.error ?? updateArtifact.error ?? regenerate.error ?? exportPlan.error ?? null;

  return (
    <div className="eka-reveal space-y-5">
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
          <p className="eka-kicker mt-3">Plan</p>
          <h1 className="mt-1 font-display text-3xl font-medium text-ink">
            {project.data?.project.name ?? "Loading project…"}
          </h1>
          {project.data ? (
            <p className="mt-1 break-all font-mono text-[11px] text-muted">
              {project.data.project.rootPath} · base {project.data.project.baseBranch}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/board`)}
            className="eka-button eka-button-secondary"
          >
            Board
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
            onClick={() => void generate()}
            disabled={plan.isPending}
            className="eka-button eka-button-primary"
          >
            {plan.isPending ? "Planning…" : hasArtifacts ? "Regenerate plan" : "Generate plan"}
          </button>
          <button
            type="button"
            onClick={() => void runExport("markdown")}
            disabled={exportPlan.isPending}
            className="eka-button eka-button-secondary"
          >
            Export Markdown
          </button>
          <button
            type="button"
            onClick={() => void runExport("json")}
            disabled={exportPlan.isPending}
            className="eka-button eka-button-secondary"
          >
            Export JSON
          </button>
        </div>
      </header>

      {project.error ? <ErrorBanner error={project.error} title="Could not load project" /> : null}
      {artifacts.error ? (
        <ErrorBanner error={artifacts.error} title="Could not load artifacts" />
      ) : null}
      {tasks.error ? <ErrorBanner error={tasks.error} title="Could not load tasks" /> : null}
      {mutationError ? <ErrorBanner error={mutationError} title="Action failed" /> : null}

      {notice ? (
        <p
          role="status"
          className="rounded-xl border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-sm font-medium text-status-ok-text"
        >
          {notice}
        </p>
      ) : null}

      {exported.length > 0 ? (
        <div className="rounded-xl border border-status-info-border bg-status-info-bg px-3.5 py-2.5 text-status-info-text">
          <p className="font-mono text-[11px] font-semibold">Export written</p>
          <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
            {exported.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {staleTasks.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-status-stale-border bg-status-stale-bg px-3.5 py-2.5 text-status-stale-text">
          <p className="text-sm font-medium">
            Tasks are stale after artifact edits ({staleTasks.length} affected).
          </p>
          <button
            type="button"
            onClick={() => void regenerateTasks()}
            disabled={regenerate.isPending || !tasksArtifact}
            className="eka-button eka-button-secondary"
          >
            {regenerate.isPending ? "Regenerating…" : "Regenerate tasks"}
          </button>
        </div>
      ) : null}

      {!hasArtifacts && !artifacts.isLoading ? (
        <section className="eka-card eka-grid-surface p-6 text-center">
          <p className="eka-kicker">No artifacts yet</p>
          <h2 className="mt-1 font-display text-2xl font-medium text-ink">
            Turn the idea into a plan
          </h2>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-relaxed text-muted">
            Generate a PRD, a stack decision and a dependency-ordered task list. The model needs a
            configured provider key; run <code>eka config set-key &lt;provider&gt;</code> first.
          </p>
          <button
            type="button"
            onClick={() => void generate()}
            disabled={plan.isPending}
            className="eka-button eka-button-primary mt-4"
          >
            {plan.isPending ? "Planning…" : "Generate plan"}
          </button>
        </section>
      ) : null}

      <GuidedPlanningPanel
        projectId={projectId}
        generating={plan.isPending}
        onGeneratePrompt={generateCustom}
      />

      <div className="eka-stagger grid gap-4 lg:grid-cols-3">
        <PanelShell
          title="PRD"
          {...(prd ? { version: prd.currentVersion } : {})}
          actions={
            prd ? (
              <button
                type="button"
                onClick={togglePrdEditor}
                className="eka-button eka-button-quiet"
              >
                {editing === "prd" ? "Close editor" : "Edit Markdown"}
              </button>
            ) : null
          }
        >
          {prd ? (
            editing === "prd" ? (
              <div className="space-y-2">
                <label className="block">
                  <span className="eka-label">PRD Markdown</span>
                  <textarea
                    value={prdDraft}
                    onChange={(event) => setPrdDraft(event.target.value)}
                    rows={18}
                    aria-label="PRD Markdown"
                    className="mt-1 w-full rounded-xl border border-line bg-canvas px-3 py-2 font-mono text-xs leading-relaxed text-ink"
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void saveArtifact(prd, prdDraft)}
                    disabled={prdDraft.trim().length === 0 || updateArtifact.isPending}
                    className="eka-button eka-button-primary"
                  >
                    {updateArtifact.isPending ? "Saving…" : "Save Markdown"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(null)}
                    disabled={updateArtifact.isPending}
                    className="eka-button eka-button-secondary"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <PrdDigestCard
                  content={prd.content}
                  fullOpen={fullPrdOpen}
                  onOpenFull={() => setFullPrdOpen((open) => !open)}
                />
                {fullPrdOpen ? (
                  <div className="mt-4 border-t border-line pt-3">
                    <p className="eka-kicker mb-2">Full PRD</p>
                    <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-canvas p-3 font-mono text-[11px] leading-relaxed text-ink">
                      {renderPrdAsMarkdown(prd.content)}
                    </pre>
                  </div>
                ) : null}
                {prdDetails.data ? (
                  <VersionHistory
                    artifactId={prd.id}
                    currentVersion={prd.currentVersion}
                    versions={prdDetails.data.versions}
                    disabled={updateArtifact.isPending}
                    onRestore={(content) => restoreArtifact(prd, content)}
                  />
                ) : null}
              </>
            )
          ) : (
            <p className="text-xs text-muted">No PRD yet.</p>
          )}
        </PanelShell>

        <PanelShell
          title="Stack"
          {...(stack ? { version: stack.currentVersion } : {})}
          actions={
            stack ? (
              <button
                type="button"
                onClick={() => setEditing(editing === "stack" ? null : "stack")}
                className="eka-button eka-button-quiet"
              >
                {editing === "stack" ? "Close editor" : "Edit JSON"}
              </button>
            ) : null
          }
        >
          {stack ? (
            editing === "stack" ? (
              <JsonEditor
                value={stack.content}
                saving={updateArtifact.isPending}
                label="Stack JSON"
                onSave={(content) => saveArtifact(stack, content)}
                onCancel={() => setEditing(null)}
              />
            ) : (
              <>
                <StackSummary content={stack.content} />
                {stackDetails.data ? (
                  <VersionHistory
                    artifactId={stack.id}
                    currentVersion={stack.currentVersion}
                    versions={stackDetails.data.versions}
                    disabled={updateArtifact.isPending}
                    onRestore={(content) => restoreArtifact(stack, content)}
                  />
                ) : null}
              </>
            )
          ) : (
            <p className="text-xs text-muted">No stack decision yet.</p>
          )}
        </PanelShell>

        <PanelShell
          title="Tasks"
          {...(tasksArtifact ? { version: tasksArtifact.currentVersion } : {})}
          actions={
            tasksArtifact ? (
              <button
                type="button"
                onClick={() => void regenerateTasks()}
                disabled={regenerate.isPending}
                className="eka-button eka-button-quiet"
              >
                {regenerate.isPending ? "Regenerating…" : "Regenerate"}
              </button>
            ) : null
          }
        >
          {taskList.length > 0 ? (
            <div className="space-y-3">
              <MermaidDiagram code={tasksToMermaid(taskList)} />
              <TaskList tasks={taskList} />
            </div>
          ) : (
            <p className="text-xs text-muted">No tasks yet.</p>
          )}
        </PanelShell>
      </div>
    </div>
  );
}
