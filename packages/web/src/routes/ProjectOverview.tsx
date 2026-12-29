import {
  type DesignInput,
  type DetectionReport,
  PROJECT_CATEGORIES,
  type ProjectCategory,
  type ProjectTemplateId,
  projectCategoryLabel,
  projectTemplateSummaries,
} from "@ekatools/shared";
import { useMemo, useState } from "react";
import { ErrorBanner } from "../components/ErrorBanner";
import { Icon } from "../components/Icon";
import { CategorySelect } from "../components/projects/CategorySelect";
import { DesignChooser } from "../components/projects/DesignChooser";
import { TagEditor } from "../components/projects/TagEditor";
import { getSessionToken } from "../lib/api";
import {
  countProjectsByCategory,
  DEFAULT_PROJECT_FILTERS,
  filterProjects,
  getTagSuggestions,
  groupProjectsByCategory,
  type ProjectOrganizationFilters,
  resolveCategoryForTemplate,
  toggleProjectTagFilter,
} from "../lib/project-organization";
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
  const [createCategory, setCreateCategory] = useState<ProjectCategory>("other");
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [createTags, setCreateTags] = useState<string[]>([]);
  const [createDesign, setCreateDesign] = useState<DesignInput | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [filters, setFilters] = useState<ProjectOrganizationFilters>(DEFAULT_PROJECT_FILTERS);
  const [detection, setDetection] = useState<DetectionReport | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exported, setExported] = useState<string[]>([]);
  const [restoreTarget, setRestoreTarget] = useState("");

  const selected = projectId
    ? projects.data?.projects.find((project) => project.id === projectId)
    : undefined;
  const workspaceProjects = useMemo(
    () => filterProjects(projects.data?.projects ?? [], filters),
    [projects.data?.projects, filters],
  );
  const counts = useMemo(
    () => countProjectsByCategory(projects.data?.projects ?? []),
    [projects.data?.projects],
  );
  const groupedProjects = useMemo(
    () => groupProjectsByCategory(workspaceProjects),
    [workspaceProjects],
  );
  const tagSuggestions = useMemo(
    () => getTagSuggestions(projects.data?.projects ?? []),
    [projects.data?.projects],
  );
  const showCreatePanel =
    createOpen || (!projects.isLoading && (projects.data?.projects.length ?? 0) === 0);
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
        createProjectPayload({
          name,
          idea,
          template,
          category: createCategory,
          tags: createTags,
          design: createDesign,
        }),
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
      <section className="eka-card eka-grid-surface eka-reveal mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-3xl font-medium text-ink">
          Open this studio through the CLI
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink/90">
          The local API requires a session token. Run <code>eka open</code> and use the printed URL,
          which contains the token once. The token is stored in this browser tab only.
        </p>
        <pre className="mt-4 overflow-x-auto rounded-xl border border-line bg-surface p-3.5 font-mono text-xs">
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
          <h1 className="mt-1 font-display text-3xl font-medium text-ink">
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
          className="rounded-xl border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-sm font-medium text-status-ok-text"
        >
          {notice}
        </p>
      ) : null}

      {!projectId ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="eka-kicker">Workspace</p>
              <h2 className="mt-1 font-display text-2xl font-medium text-ink">All projects</h2>
              <p className="mt-1 text-sm text-muted">
                {projects.data?.projects.length ?? 0} active project
                {(projects.data?.projects.length ?? 0) === 1 ? "" : "s"} ·{" "}
                {PROJECT_CATEGORIES.length} categories
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCreateOpen((open) => !open)}
              className="eka-button eka-button-primary"
            >
              <Icon name="plus" size={14} />
              New project
            </button>
          </div>

          <div className="eka-card space-y-3 p-4">
            <label className="block">
              <span className="eka-label">Search projects</span>
              <input
                value={filters.search}
                onChange={(event) =>
                  setFilters((current) => ({ ...current, search: event.target.value }))
                }
                placeholder="Name, path, category or tag"
                className="eka-input mt-1"
              />
            </label>
            <fieldset
              className="flex min-w-0 flex-wrap gap-1.5 border-0 p-0"
              aria-label="Filter by category"
            >
              <legend className="sr-only">Filter by category</legend>
              <button
                type="button"
                aria-pressed={filters.category === "all"}
                onClick={() => setFilters((current) => ({ ...current, category: "all" }))}
                className={`eka-chip ${filters.category === "all" ? "eka-chip-active" : ""}`}
              >
                All <span className="ml-1 font-mono text-[10px]">{counts.all}</span>
              </button>
              {PROJECT_CATEGORIES.filter(
                (category) => counts[category.id] > 0 || filters.category === category.id,
              ).map((category) => (
                <button
                  key={category.id}
                  type="button"
                  aria-pressed={filters.category === category.id}
                  onClick={() => setFilters((current) => ({ ...current, category: category.id }))}
                  className={`eka-chip ${
                    filters.category === category.id ? "eka-chip-active" : ""
                  }`}
                >
                  {category.label}{" "}
                  <span className="ml-1 font-mono text-[10px]">{counts[category.id]}</span>
                </button>
              ))}
            </fieldset>
            {filters.tag !== null ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>Filtered by tag</span>
                <button
                  type="button"
                  onClick={() => setFilters((current) => ({ ...current, tag: null }))}
                  className="eka-chip eka-chip-active"
                >
                  #{filters.tag} <span aria-hidden="true">×</span>
                  <span className="sr-only">Clear tag filter</span>
                </button>
              </div>
            ) : null}
          </div>

          {showCreatePanel ? (
            <section className="eka-card eka-grid-surface space-y-3 p-5">
              <div>
                <p className="eka-kicker">New project</p>
                <h2 className="mt-1 font-display text-xl font-medium text-ink">
                  Initialize a project
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  Pick a template or start from a custom folder. Categories and tags stay in this
                  workspace.
                </p>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <label className="block">
                  <span className="eka-label">Project name</span>
                  <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="invoice-app"
                    className="eka-input mt-1"
                  />
                </label>
                <label className="block">
                  <span className="eka-label">Template</span>
                  <select
                    value={template}
                    onChange={(event) => {
                      const next = event.target.value as ProjectTemplateId | "";
                      setTemplate(next);
                      setCreateCategory(
                        resolveCategoryForTemplate(next, categoryTouched ? createCategory : null),
                      );
                    }}
                    className="eka-input mt-1"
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
                      {
                        projectTemplateSummaries.find((summary) => summary.id === template)
                          ?.description
                      }
                    </span>
                  ) : null}
                </label>
                <CategorySelect
                  id="create-category"
                  label="Category"
                  value={createCategory}
                  onChange={(next) => {
                    setCreateCategory(next);
                    setCategoryTouched(true);
                  }}
                />
                <TagEditor
                  id="create-tags"
                  tags={createTags}
                  suggestions={tagSuggestions}
                  onChange={setCreateTags}
                />
              </div>
              <DesignChooser value={createDesign} onChange={setCreateDesign} />
              <label className="block">
                <span className="eka-label">One-sentence idea (optional)</span>
                <textarea
                  value={idea}
                  onChange={(event) => setIdea(event.target.value)}
                  rows={3}
                  placeholder="An invoice app for freelancers with PDF export."
                  className="eka-textarea mt-1"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void initialize()}
                  disabled={createProject.isPending || name.trim().length === 0}
                  className="eka-button eka-button-primary"
                >
                  {createProject.isPending ? "Initializing…" : "Initialize project"}
                </button>
                {createOpen ? (
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="eka-button eka-button-quiet"
                  >
                    Cancel
                  </button>
                ) : null}
              </div>
              {createProject.error ? (
                <ErrorBanner error={createProject.error} title="Initialization failed" />
              ) : null}
              {detection ? (
                <dl className="grid grid-cols-2 gap-2 border-t border-line pt-3 text-xs">
                  <div>
                    <dt className="eka-label">Git</dt>
                    <dd className="font-mono">
                      {detection.git.isRepo ? "repository" : "not a repo"}
                    </dd>
                  </div>
                  <div>
                    <dt className="eka-label">Package manager</dt>
                    <dd className="font-mono">{detection.packageManager ?? "unknown"}</dd>
                  </div>
                  <div>
                    <dt className="eka-label">Framework</dt>
                    <dd className="font-mono">{detection.framework}</dd>
                  </div>
                  <div>
                    <dt className="eka-label">Tests</dt>
                    <dd className="font-mono">{detection.testRunner ?? "none detected"}</dd>
                  </div>
                </dl>
              ) : null}
            </section>
          ) : null}

          {projects.isLoading ? (
            <div role="status" aria-live="polite">
              <span className="sr-only">Loading projects…</span>
              <div className="grid gap-3 md:grid-cols-2" aria-hidden="true">
                {[0, 1, 2, 3].map((index) => (
                  <div key={index} className="eka-card space-y-3 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="eka-skeleton h-5 w-40" />
                      <div className="eka-skeleton h-5 w-16" />
                    </div>
                    <div className="eka-skeleton h-3 w-3/4" />
                    <div className="eka-skeleton h-3 w-1/2" />
                    <div className="flex gap-1.5 pt-2">
                      <div className="eka-skeleton h-4 w-16" />
                      <div className="eka-skeleton h-4 w-12" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : groupedProjects.length > 0 ? (
            groupedProjects.map((group) => (
              <section key={group.category} className="eka-reveal space-y-2">
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-lg font-medium text-ink">{group.label}</h2>
                  <span className="eka-chip font-mono text-[10px]">{group.projects.length}</span>
                </div>
                <ul className="eka-stagger grid gap-3 md:grid-cols-2">
                  {group.projects.map((project) => (
                    <li key={project.id} className="eka-card eka-card-interactive p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onNavigate(`/p/${project.id}`)}
                          className="text-left font-display text-lg font-medium text-ink hover:text-accent"
                        >
                          {project.name}
                        </button>
                        <span className="eka-chip">{projectCategoryLabel(project.category)}</span>
                      </div>
                      <p className="mt-1 break-all font-mono text-[11px] text-muted">
                        {project.rootPath}
                      </p>
                      <p className="mt-2 text-xs text-muted">
                        Default model:{" "}
                        <span className="font-mono">{project.modelDefault ?? "not set"}</span>
                      </p>
                      {project.tags.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {project.tags.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              onClick={() =>
                                setFilters((current) => ({
                                  ...current,
                                  tag: toggleProjectTagFilter(current.tag, tag),
                                }))
                              }
                              aria-pressed={filters.tag === tag}
                              className={`eka-chip text-[11px] ${
                                filters.tag === tag ? "eka-chip-active" : ""
                              }`}
                            >
                              #{tag}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      <div className="mt-3 flex flex-wrap gap-1 border-t border-line pt-3">
                        <button
                          type="button"
                          onClick={() => onNavigate(`/p/${project.id}`)}
                          className="eka-button eka-button-primary"
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          onClick={() => onNavigate(`/p/${project.id}/plan`)}
                          className="eka-button eka-button-quiet"
                        >
                          Plan
                        </button>
                        <button
                          type="button"
                          onClick={() => onNavigate(`/p/${project.id}/board`)}
                          className="eka-button eka-button-quiet"
                        >
                          Board
                        </button>
                        <button
                          type="button"
                          onClick={() => onNavigate(`/p/${project.id}/settings`)}
                          className="eka-button eka-button-quiet"
                        >
                          Settings
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          ) : (
            <div className="eka-card eka-empty-state">
              <span
                aria-hidden="true"
                className="grid h-10 w-10 place-items-center rounded-full border border-line bg-canvas text-muted"
              >
                <Icon name="search" size={18} />
              </span>
              <p className="font-display text-lg font-medium text-ink">
                No projects match these filters.
              </p>
              <p className="text-sm text-muted">Try a different search, category, or tag.</p>
              <button
                type="button"
                onClick={() => setFilters(DEFAULT_PROJECT_FILTERS)}
                className="eka-button eka-button-secondary mt-1"
              >
                Clear filters
              </button>
            </div>
          )}
        </section>
      ) : selected ? (
        <>
          <section className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <article className="eka-card p-5 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="eka-kicker">Active project</p>
                  <h2 className="mt-1 font-display text-2xl font-medium text-ink">
                    {selected.name}
                  </h2>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="eka-chip">{projectCategoryLabel(selected.category)}</span>
                    {selected.tags.map((tag) => (
                      <span key={tag} className="eka-chip text-[11px]">
                        #{tag}
                      </span>
                    ))}
                    <button
                      type="button"
                      onClick={() => onNavigate(`/p/${selected.id}/settings`)}
                      className="eka-button eka-button-quiet text-xs"
                    >
                      Edit organization
                    </button>
                  </div>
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
                    <Icon name="arrow-right" size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate(`/p/${selected.id}/board`)}
                    className="eka-button eka-button-secondary"
                  >
                    Board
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
                    onClick={() => onNavigate(`/p/${selected.id}/deploy`)}
                    className="eka-button eka-button-secondary"
                  >
                    Deploy
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate(`/p/${selected.id}/settings`)}
                    className="eka-button eka-button-secondary"
                  >
                    Settings
                  </button>
                </div>
              </div>

              <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-line pt-4 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-[11px] font-medium text-muted">Base branch</dt>
                  <dd className="mt-1 font-mono text-xs">{selected.baseBranch}</dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium text-muted">Output language</dt>
                  <dd className="mt-1 font-mono text-xs">{selected.outputLanguage}</dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium text-muted">Default model</dt>
                  <dd className="mt-1 break-all font-mono text-xs">
                    {selected.modelDefault ?? "not set"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium text-muted">Agent</dt>
                  <dd className="mt-1 font-mono text-xs">{selected.agentDefault}</dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium text-muted">Budget / run</dt>
                  <dd className="mt-1 font-mono text-xs">
                    {selected.budgetTokens.toLocaleString()} tokens
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium text-muted">Artifacts</dt>
                  <dd className="mt-1 font-mono text-xs">
                    {artifacts.isLoading
                      ? "loading…"
                      : `${artifacts.data?.artifacts.length ?? 0} saved`}
                  </dd>
                </div>
              </dl>

              <div className="mt-4 flex flex-wrap items-center gap-1 border-t border-line pt-3">
                <button
                  type="button"
                  onClick={() => void generatePlan()}
                  disabled={plan.isPending}
                  className="eka-button eka-button-quiet"
                >
                  <Icon name="refresh" size={14} />
                  {plan.isPending ? "Planning…" : "Generate plan"}
                </button>
                <button
                  type="button"
                  disabled
                  title="Custom UI is coming soon"
                  className="eka-button eka-button-quiet"
                >
                  <Icon name="code" size={14} />
                  Custom UI (soon)
                </button>
                <button
                  type="button"
                  onClick={() => void archiveSelected()}
                  disabled={archiveProject.isPending}
                  className="eka-button eka-button-quiet"
                >
                  <Icon name="archive" size={14} />
                  {archiveProject.isPending ? "Archiving…" : "Archive"}
                </button>
                <button
                  type="button"
                  onClick={() => void removeSelected()}
                  disabled={removeProject.isPending}
                  className="eka-button eka-button-quiet text-status-danger-text hover:text-status-danger-text"
                >
                  <Icon name="trash" size={14} />
                  {removeProject.isPending ? "Deleting…" : "Delete from workspace"}
                </button>
              </div>
            </article>

            <article className="eka-card p-5">
              <p className="eka-kicker">Export</p>
              <h2 className="mt-1 font-display text-xl font-medium text-ink">Plan bundle</h2>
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
        <section className="eka-card p-6">
          <p className="eka-kicker">Project not found</p>
          <h2 className="mt-1 font-display text-xl font-medium text-ink">
            This project is not in the active workspace.
          </h2>
          <p className="mt-1 text-sm text-muted">
            It may have been archived or deleted from this workspace.
          </p>
          <button
            type="button"
            onClick={() => onNavigate("/")}
            className="eka-button eka-button-secondary mt-3"
          >
            Back to all projects
          </button>
        </section>
      )}

      <section className="eka-card space-y-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="eka-kicker">Backups &amp; recovery</p>
            <h2 className="mt-1 font-display text-xl font-medium text-ink">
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
          <span className="eka-label">Restore target (optional, inside this workspace)</span>
          <input
            value={restoreTarget}
            onChange={(event) => setRestoreTarget(event.target.value)}
            placeholder="e.g. .ekatools/restored/invoice-app — leave blank for the original path"
            className="eka-input mt-1 font-mono text-xs"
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
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-canvas px-3.5 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">{backup.projectName}</p>
                  {(() => {
                    const backupProject =
                      projects.data?.projects.find((item) => item.id === backup.projectId) ??
                      archivedProjects.data?.projects.find((item) => item.id === backup.projectId);
                    if (!backupProject) return null;
                    return (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="eka-status-badge border-line bg-surface text-muted">
                          {projectCategoryLabel(backupProject.category)}
                        </span>
                        {backupProject.tags.map((tag) => (
                          <span key={tag} className="eka-chip text-[10px]">
                            #{tag}
                          </span>
                        ))}
                      </div>
                    );
                  })()}
                  <p className="break-all font-mono text-[11px] text-muted">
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
            <h2 className="mt-1 font-display text-xl font-medium text-ink">
              Hidden from the active list, data kept
            </h2>
          </div>
          <ul className="space-y-2">
            {archivedProjects.data?.projects.map((project) => (
              <li
                key={project.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-canvas px-3.5 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">{project.name}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <span className="eka-status-badge border-line bg-surface text-muted">
                      {projectCategoryLabel(project.category)}
                    </span>
                    {project.tags.map((tag) => (
                      <span key={tag} className="eka-chip text-[10px]">
                        #{tag}
                      </span>
                    ))}
                  </div>
                  <p className="break-all font-mono text-[11px] text-muted">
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

      <section className="eka-stagger grid gap-3 sm:grid-cols-3">
        {[
          ["01 · Initialize", "Create .ekatools/ and detect git, framework and tests."],
          ["02 · Plan", "Generate a PRD, a stack decision and an acyclic task list."],
          ["03 · Edit and export", "Edit any artifact, version it, and export Markdown or JSON."],
        ].map(([title, body]) => (
          <article key={title} className="eka-card-quiet p-4">
            <p className="font-mono text-[11px] text-muted">{title}</p>
            <p className="mt-1.5 text-xs leading-relaxed text-muted">{body}</p>
          </article>
        ))}
      </section>
    </div>
  );
}
