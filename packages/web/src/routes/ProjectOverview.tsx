import {
  type DetectionReport,
  type ProjectTemplateId,
  projectTemplateSummaries,
} from "@ekatools/shared";
import { useState } from "react";
import { ErrorBanner } from "../components/ErrorBanner";
import { getSessionToken } from "../lib/api";
import {
  archiveProjectConfirmationMessage,
  backupRestoreConfirmationMessage,
  formatBackupSize,
} from "../lib/projects";
import {
  createProjectPayload,
  type ProjectBackupInfo,
  projectRemovalConfirmationMessage,
  useArchivedProjects,
  useArchiveProjectMutation,
  useArtifacts,
  useCreateBackupMutation,
  useCreateProjectMutation,
  useExportMutation,
  useHealth,
  usePlanMutation,
  useProjectBackups,
  useProjects,
  useRemoveProjectMutation,
  useRestoreBackupMutation,
  useRestoreProjectMutation,
} from "../lib/queries";

export interface ProjectOverviewProps {
  projectId?: string;
  onNavigate: (path: string) => void;
}

export function ProjectOverview({ projectId, onNavigate }: ProjectOverviewProps) {
  const tokenPresent = getSessionToken() !== null;
  const health = useHealth();
  const projects = useProjects();
  const [name, setName] = useState("");
  const [idea, setIdea] = useState("");
  const [template, setTemplate] = useState<ProjectTemplateId | "">("");
  const [detection, setDetection] = useState<DetectionReport | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exported, setExported] = useState<string[]>([]);
  const [restoreTarget, setRestoreTarget] = useState("");

  const selected =
    projects.data?.projects.find((project) => project.id === projectId) ??
    (projectId ? undefined : projects.data?.projects[0]);
  const archivedProjects = useArchivedProjects();
  const backups = useProjectBackups(selected?.id ?? null);
  const artifacts = useArtifacts(selected?.id);
  const plan = usePlanMutation(selected?.id ?? "");
  const createProject = useCreateProjectMutation();
  const removeProject = useRemoveProjectMutation();
  const archiveProject = useArchiveProjectMutation();
  const restoreProject = useRestoreProjectMutation();
  const createBackup = useCreateBackupMutation();
  const restoreBackup = useRestoreBackupMutation();
  const exportPlan = useExportMutation();

  const initialize = async () => {
    setNotice(null);
    try {
      const result = await createProject.mutateAsync(
        createProjectPayload({ name, idea, template }),
      );
      setDetection(result.detection);
      setNotice(`Initialized ${result.project.name}. Generate a plan to create the artifacts.`);
      onNavigate(`/p/${result.project.id}/plan`);
    } catch {
      // The mutation error is rendered through ErrorBanner.
    }
  };

  const generatePlan = async () => {
    if (!selected) return;
    setNotice(null);
    try {
      const result = await plan.mutateAsync({});
      setNotice(
        `Generated PRD, stack and ${result.tasks.length} task${result.tasks.length === 1 ? "" : "s"} with ${result.model}.`,
      );
    } catch {
      // The mutation error is rendered through ErrorBanner.
    }
  };

  const runExport = async (format: "markdown" | "json") => {
    if (!selected) return;
    setNotice(null);
    setExported([]);
    try {
      const result = await exportPlan.mutateAsync({ format, projectId: selected.id });
      setExported(result.files.map((file) => `${file.path} (${file.bytes} bytes)`));
    } catch {
      // The mutation error is rendered through ErrorBanner.
    }
  };

  const removeSelected = async () => {
    if (!selected) return;
    if (!window.confirm(projectRemovalConfirmationMessage(selected.name, selected.rootPath))) {
      return;
    }
    setNotice(null);
    try {
      await removeProject.mutateAsync(selected.id);
      onNavigate("/");
    } catch {
      // The mutation error is rendered through ErrorBanner.
    }
  };

  const archiveSelected = async () => {
    if (!selected) return;
    if (!window.confirm(archiveProjectConfirmationMessage(selected.name))) return;
    setNotice(null);
    try {
      await archiveProject.mutateAsync(selected.id);
      setNotice(`Archived ${selected.name}. Restore it anytime from Archived projects.`);
      onNavigate("/");
    } catch {
      // The mutation error is rendered through ErrorBanner.
    }
  };

  const restoreArchived = async (project: NonNullable<typeof selected>) => {
    setNotice(null);
    try {
      await restoreProject.mutateAsync(project.id);
      setNotice(`Restored ${project.name} to the active project list.`);
      onNavigate(`/p/${project.id}`);
    } catch {
      // The mutation error is rendered through ErrorBanner.
    }
  };

  const createSelectedBackup = async () => {
    if (!selected) return;
    setNotice(null);
    try {
      const result = await createBackup.mutateAsync(selected.id);
      setNotice(
        `Created local backup ${result.backup.id} (${formatBackupSize(result.backup.sizeBytes)}).`,
      );
    } catch {
      // The mutation error is rendered through ErrorBanner.
    }
  };

  const restoreFromBackup = async (backup: ProjectBackupInfo) => {
    const targetPath = restoreTarget.trim();
    if (!window.confirm(backupRestoreConfirmationMessage(backup.projectName, targetPath))) {
      return;
    }
    setNotice(null);
    try {
      const result = await restoreBackup.mutateAsync({
        backupId: backup.id,
        ...(targetPath.length > 0 ? { targetPath } : {}),
      });
      setNotice(`Restored ${result.project.name} to ${result.targetPath}.`);
      onNavigate(`/p/${result.project.id}`);
    } catch {
      // The mutation error is rendered through ErrorBanner.
    }
  };

  if (!tokenPresent) {
    return (
      <section className="eka-card eka-reveal mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-ink">
          Open this studio through the CLI
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink/90">
          The local API requires a session token. Run <code>eka open</code> and use the printed URL,
          which contains the token once. The token is stored in this browser tab only.
        </p>
        <pre className="mt-4 overflow-x-auto rounded-sm border border-line bg-canvas p-3 font-mono text-xs">
          eka open
        </pre>
      </section>
    );
  }

  return (
    <div className="eka-reveal space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eka-kicker">Studio</p>
          <h1 className="mt-1 font-display text-4xl font-semibold tracking-tight text-ink">
            Your local build studio
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            Plan work is stored under <code>.ekatools/</code>. Nothing leaves this machine except
            the model calls you configure.
          </p>
        </div>
        <span className="eka-chip">
          {health.data
            ? `api ${health.data.version} · schema ${health.data.schemaVersion}`
            : health.error
              ? "api offline"
              : "api connecting…"}
        </span>
      </header>

      {health.error ? (
        <ErrorBanner error={health.error} title="Cannot reach the local API" />
      ) : null}

      {projects.error ? (
        <ErrorBanner error={projects.error} title="Could not list projects" />
      ) : null}
      {plan.error ? <ErrorBanner error={plan.error} title="Plan generation failed" /> : null}
      {exportPlan.error ? <ErrorBanner error={exportPlan.error} title="Export failed" /> : null}
      {removeProject.error ? (
        <ErrorBanner error={removeProject.error} title="Could not remove project" />
      ) : null}
      {archiveProject.error ? (
        <ErrorBanner error={archiveProject.error} title="Could not archive project" />
      ) : null}
      {restoreProject.error ? (
        <ErrorBanner error={restoreProject.error} title="Could not restore project" />
      ) : null}
      {archivedProjects.error ? (
        <ErrorBanner error={archivedProjects.error} title="Could not list archived projects" />
      ) : null}
      {backups.error ? (
        <ErrorBanner error={backups.error} title="Could not list local backups" />
      ) : null}
      {createBackup.error ? (
        <ErrorBanner error={createBackup.error} title="Could not create backup" />
      ) : null}
      {restoreBackup.error ? (
        <ErrorBanner error={restoreBackup.error} title="Could not restore backup" />
      ) : null}

      {notice ? (
        <p
          role="status"
          className="rounded-sm border border-status-ok-border bg-status-ok-bg px-3 py-2 text-sm font-medium text-status-ok-text"
        >
          {notice}
        </p>
      ) : null}

      {selected ? (
        <>
          <section className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <article className="eka-card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="eka-kicker">Active project</p>
                  <h2 className="mt-1 font-display text-2xl font-semibold text-ink">
                    {selected.name}
                  </h2>
                  <p className="mt-1 break-all font-mono text-[11px] text-muted">
                    {selected.rootPath}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate(`/p/${selected.id}/plan`)}
                    className="eka-button eka-button-primary"
                  >
                    Open plan
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate(`/p/${selected.id}/board`)}
                    className="eka-button eka-button-secondary"
                  >
                    Open board
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate(`/p/${selected.id}/deploy`)}
                    className="eka-button eka-button-secondary"
                  >
                    Deploy
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate(`/p/${selected.id}/insights`)}
                    className="eka-button eka-button-secondary"
                  >
                    Insights
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate(`/p/${selected.id}/tasks`)}
                    className="eka-button eka-button-secondary"
                  >
                    Tasks
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate(`/p/${selected.id}/settings`)}
                    className="eka-button eka-button-secondary"
                  >
                    Settings
                  </button>
                  <button
                    type="button"
                    onClick={() => void generatePlan()}
                    disabled={plan.isPending}
                    className="eka-button eka-button-secondary"
                  >
                    {plan.isPending ? "Planning…" : "Generate plan"}
                  </button>
                  <button
                    type="button"
                    disabled
                    title="Custom UI is coming soon"
                    className="eka-button eka-button-secondary"
                  >
                    Custom UI (soon)
                  </button>
                  <button
                    type="button"
                    onClick={() => void archiveSelected()}
                    disabled={archiveProject.isPending}
                    className="eka-button eka-button-secondary"
                  >
                    {archiveProject.isPending ? "Archiving…" : "Archive"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void removeSelected()}
                    disabled={removeProject.isPending}
                    className="eka-button eka-button-secondary"
                  >
                    {removeProject.isPending ? "Deleting…" : "Delete from workspace"}
                  </button>
                </div>
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm sm:grid-cols-3">
                <div>
                  <dt className="eka-kicker">Base branch</dt>
                  <dd className="mt-0.5 font-mono text-xs">{selected.baseBranch}</dd>
                </div>
                <div>
                  <dt className="eka-kicker">Output language</dt>
                  <dd className="mt-0.5 font-mono text-xs">{selected.outputLanguage}</dd>
                </div>
                <div>
                  <dt className="eka-kicker">Default model</dt>
                  <dd className="mt-0.5 break-all font-mono text-xs">
                    {selected.modelDefault ?? "not set"}
                  </dd>
                </div>
                <div>
                  <dt className="eka-kicker">Agent</dt>
                  <dd className="mt-0.5 font-mono text-xs">{selected.agentDefault}</dd>
                </div>
                <div>
                  <dt className="eka-kicker">Budget / run</dt>
                  <dd className="mt-0.5 font-mono text-xs">
                    {selected.budgetTokens.toLocaleString()} tokens
                  </dd>
                </div>
                <div>
                  <dt className="eka-kicker">Artifacts</dt>
                  <dd className="mt-0.5 font-mono text-xs">
                    {artifacts.isLoading
                      ? "loading…"
                      : `${artifacts.data?.artifacts.length ?? 0} saved`}
                  </dd>
                </div>
              </dl>
            </article>

            <article className="eka-card p-5">
              <p className="eka-kicker">Export</p>
              <h2 className="mt-1 font-display text-xl font-semibold text-ink">Plan bundle</h2>
              <p className="mt-1.5 text-xs leading-relaxed text-muted">
                Markdown writes to <code>docs/plan/</code>; JSON writes to{" "}
                <code>.ekatools/export/plan.json</code>. Exports are scanned for secrets first.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void runExport("markdown")}
                  disabled={exportPlan.isPending}
                  className="eka-button eka-button-secondary"
                >
                  {exportPlan.isPending ? "Exporting…" : "Export Markdown"}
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
              {exported.length > 0 ? (
                <ul className="mt-3 space-y-1 font-mono text-[11px] text-muted">
                  {exported.map((file) => (
                    <li key={file}>{file}</li>
                  ))}
                </ul>
              ) : null}
            </article>
          </section>

          {projects.data && projects.data.projects.length > 1 ? (
            <section className="eka-card p-4">
              <p className="eka-kicker">Other projects</p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {projects.data.projects
                  .filter((project) => project.id !== selected.id)
                  .map((project) => (
                    <li key={project.id}>
                      <button
                        type="button"
                        onClick={() => onNavigate(`/p/${project.id}`)}
                        className="eka-button eka-button-quiet"
                      >
                        {project.name}
                      </button>
                    </li>
                  ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : (
        <section className="eka-card mx-auto max-w-2xl p-6">
          <p className="eka-kicker">First run</p>
          <h2 className="mt-1 font-display text-2xl font-semibold text-ink">
            Initialize this folder
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            The server initializes the folder it was started in. Give the project a name and, if you
            like, a one-sentence idea. You can also run <code>eka init</code> in a terminal.
          </p>
          <div className="mt-4 space-y-3">
            <label className="block">
              <span className="eka-kicker">Project name</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="invoice-app"
                className="mt-1 w-full rounded-sm border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--eka-focus)]"
              />
            </label>
            <label className="block">
              <span className="eka-kicker">Template</span>
              <select
                value={template}
                onChange={(event) => setTemplate(event.target.value as ProjectTemplateId | "")}
                className="mt-1 w-full rounded-sm border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--eka-focus)]"
              >
                <option value="">None (custom project)</option>
                {projectTemplateSummaries.map((summary) => (
                  <option key={summary.id} value={summary.id}>
                    {summary.name} (v{summary.version})
                  </option>
                ))}
              </select>
              {template ? (
                <span className="mt-1 block text-xs leading-relaxed text-muted">
                  {projectTemplateSummaries.find((summary) => summary.id === template)?.description}
                </span>
              ) : null}
            </label>
            <label className="block">
              <span className="eka-kicker">One-sentence idea (optional)</span>
              <textarea
                value={idea}
                onChange={(event) => setIdea(event.target.value)}
                rows={3}
                placeholder="An invoice app for freelancers with PDF export."
                className="mt-1 w-full resize-y rounded-sm border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--eka-focus)]"
              />
            </label>
            <button
              type="button"
              onClick={() => void initialize()}
              disabled={createProject.isPending || name.trim().length === 0}
              className="eka-button eka-button-primary"
            >
              {createProject.isPending ? "Initializing…" : "Initialize project"}
            </button>
          </div>
          {createProject.error ? (
            <div className="mt-3">
              <ErrorBanner error={createProject.error} title="Initialization failed" />
            </div>
          ) : null}
          {detection ? (
            <dl className="mt-4 grid grid-cols-2 gap-2 border-t border-line pt-3 text-xs">
              <div>
                <dt className="eka-kicker">Git</dt>
                <dd className="font-mono">{detection.git.isRepo ? "repository" : "not a repo"}</dd>
              </div>
              <div>
                <dt className="eka-kicker">Package manager</dt>
                <dd className="font-mono">{detection.packageManager ?? "unknown"}</dd>
              </div>
              <div>
                <dt className="eka-kicker">Framework</dt>
                <dd className="font-mono">{detection.framework}</dd>
              </div>
              <div>
                <dt className="eka-kicker">Tests</dt>
                <dd className="font-mono">{detection.testRunner ?? "none detected"}</dd>
              </div>
            </dl>
          ) : null}
        </section>
      )}

      <section className="eka-card space-y-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="eka-kicker">Backups &amp; recovery</p>
            <h2 className="mt-1 font-display text-xl font-semibold text-ink">
              Local project backups
            </h2>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted">
              Backups are <code>tar.gz</code> archives stored under <code>.ekatools/backups/</code>.
              Secrets such as <code>.env.local</code>, <code>.git</code>, <code>node_modules</code>,
              worktrees, previews, and exports are excluded. Restore only into a new or empty folder
              inside this workspace.
            </p>
          </div>
          {selected ? (
            <button
              type="button"
              onClick={() => void createSelectedBackup()}
              disabled={createBackup.isPending}
              className="eka-button eka-button-primary"
            >
              {createBackup.isPending ? "Backing up…" : "Create backup"}
            </button>
          ) : null}
        </div>
        <label className="block">
          <span className="eka-kicker">Restore target (optional, inside this workspace)</span>
          <input
            value={restoreTarget}
            onChange={(event) => setRestoreTarget(event.target.value)}
            placeholder="e.g. .ekatools/restored/invoice-app — leave blank for the original path"
            className="mt-1 w-full rounded-sm border border-line bg-canvas px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--eka-focus)]"
          />
          <span className="mt-1 block text-[11px] text-muted">
            Leave blank to restore to the original project folder, which must be empty or new.
            Otherwise pick a new empty folder inside the workspace root.
          </span>
        </label>
        {backups.isLoading ? (
          <p className="text-xs text-muted">Loading local backups…</p>
        ) : (backups.data?.backups.length ?? 0) === 0 ? (
          <p className="text-xs text-muted">No local backups yet.</p>
        ) : (
          <ul className="space-y-2">
            {backups.data?.backups.map((backup) => (
              <li
                key={backup.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-canvas px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-ink">{backup.projectName}</p>
                  <p className="break-all font-mono text-[10px] text-muted">
                    {backup.id} · {formatBackupSize(backup.sizeBytes)} ·{" "}
                    {new Date(backup.createdAt).toLocaleString()}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void restoreFromBackup(backup)}
                  disabled={restoreBackup.isPending}
                  className="eka-button eka-button-secondary"
                >
                  {restoreBackup.isPending ? "Restoring…" : "Restore backup"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {(archivedProjects.data?.projects.length ?? 0) > 0 ? (
        <section className="eka-card space-y-3 p-5">
          <div>
            <p className="eka-kicker">Archived projects</p>
            <h2 className="mt-1 font-display text-xl font-semibold text-ink">
              Hidden from the active list, data kept
            </h2>
          </div>
          <ul className="space-y-2">
            {archivedProjects.data?.projects.map((project) => (
              <li
                key={project.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-canvas px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-ink">{project.name}</p>
                  <p className="break-all font-mono text-[10px] text-muted">
                    {project.rootPath}
                    {project.archivedAt
                      ? ` · archived ${new Date(project.archivedAt).toLocaleString()}`
                      : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void restoreArchived(project)}
                  disabled={restoreProject.isPending}
                  className="eka-button eka-button-secondary"
                >
                  {restoreProject.isPending ? "Restoring…" : "Restore"}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-3">
        {[
          ["1. Initialize", "Create .ekatools/ and detect git, framework and tests."],
          ["2. Plan", "Generate a PRD, a stack decision and an acyclic task list."],
          ["3. Edit & export", "Edit any artifact, version it, and export Markdown or JSON."],
        ].map(([title, body]) => (
          <article key={title} className="eka-card p-4">
            <h3 className="font-display text-lg font-semibold text-ink">{title}</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted">{body}</p>
          </article>
        ))}
      </section>
    </div>
  );
}
