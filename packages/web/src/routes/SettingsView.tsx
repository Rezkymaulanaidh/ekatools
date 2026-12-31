import { ErrorBanner } from "../components/ErrorBanner";
import { AnalyticsSection } from "../components/settings/AnalyticsSection";
import { CustomProvidersSection } from "../components/settings/CustomProvidersSection";
import { ProjectSettingsForm } from "../components/settings/ProjectSettingsForm";
import { ProviderCard } from "../components/settings/ProviderCard";
import { WebAccessSection } from "../components/settings/WebAccessSection";
import { getSessionToken } from "../lib/api";
import { useHealth, useNetwork, useProjectConfig, useProjects, useProviders } from "../lib/queries";

export interface SettingsViewProps {
  projectId: string | null;
  onNavigate: (path: string) => void;
}

function TokenGate() {
  return (
    <section className="eka-card eka-grid-surface eka-reveal mx-auto max-w-2xl p-6">
      <p className="eka-kicker">Session required</p>
      <h1 className="mt-2 font-display text-2xl font-medium text-ink">
        Open this studio through the CLI
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        The control panel can edit local files, so the server asks for a session token. Run this in
        your project folder and open the printed URL:
      </p>
      <pre className="mt-4 overflow-x-auto rounded-xl border border-line bg-surface p-3.5 font-mono text-xs text-ink">
        eka open
      </pre>
      <p className="mt-2 text-xs text-muted">
        The link carries a one-time token in the URL fragment. It is kept only for this browser tab.
      </p>
    </section>
  );
}

export function SettingsView({ projectId, onNavigate }: SettingsViewProps) {
  if (getSessionToken() === null) return <TokenGate />;
  return <SettingsContent projectId={projectId} onNavigate={onNavigate} />;
}

function SettingsContent({ projectId, onNavigate }: SettingsViewProps) {
  const health = useHealth();
  const networkQuery = useNetwork();
  const projectsQuery = useProjects();
  const projects = projectsQuery.data?.projects ?? [];
  const selected =
    projectId === null ? projects[0] : projects.find((project) => project.id === projectId);
  const missingRequested = projectId !== null && projectsQuery.isSuccess && selected === undefined;
  const providersQuery = useProviders(selected?.id ?? null);
  const configQuery = useProjectConfig(selected?.id ?? null);
  const providers = providersQuery.data?.providers ?? [];
  const builtinProviders = providers.filter((provider) => !provider.custom);

  return (
    <div className="eka-reveal space-y-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="eka-kicker">Control panel</p>
          <h1 className="mt-1 font-display text-3xl font-medium text-ink">Settings</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            Everything ekatools needs, in plain language. Changes save to disk as you go, so there
            is no separate save button for project settings.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="eka-chip">
            {selected ? `project: ${selected.name}` : "no project selected"}
          </span>
          <span className="eka-chip">
            {health.data
              ? `api ${health.data.version} · schema ${health.data.schemaVersion}`
              : "connecting…"}
          </span>
        </div>
      </header>

      {health.error ? (
        <ErrorBanner error={health.error} title="Cannot reach the local API" />
      ) : null}
      {projectsQuery.error ? (
        <ErrorBanner error={projectsQuery.error} title="Cannot load projects" />
      ) : null}
      {providersQuery.error ? (
        <ErrorBanner error={providersQuery.error} title="Cannot load providers" />
      ) : null}

      <nav
        aria-label="Settings sections"
        className="sticky top-4 z-10 flex flex-wrap gap-1 rounded-xl border border-line bg-surface/90 p-1.5 shadow-sm backdrop-blur"
      >
        {[
          ["start", "Start here"],
          ["web-access", "Web access"],
          ["providers", "AI providers"],
          ["custom-providers", "Custom providers"],
          ["analytics", "Local analytics"],
          ["models-agent", "Models & agent"],
          ["live-screen", "Live screen"],
          ["project", "Project"],
          ["organization", "Organization"],
          ["design-guide", "Design guide"],
          ["budget", "Budget"],
          ["safety", "Safety"],
          ["continuous-sandbox", "Continuous and sandbox"],
          ["preview", "Preview"],
          ["notifications", "Notifications"],
          ["deploy", "Deploy"],
        ].map(([id, label]) => (
          <a
            key={id}
            href={`#${id}`}
            className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted transition-colors duration-150 hover:bg-canvas hover:text-ink"
          >
            {label}
          </a>
        ))}
      </nav>

      <WebAccessSection
        network={networkQuery.data}
        loading={networkQuery.isLoading}
        error={
          networkQuery.error
            ? networkQuery.error instanceof Error
              ? networkQuery.error.message
              : String(networkQuery.error)
            : null
        }
      />

      {missingRequested ? (
        <section className="eka-card space-y-3 p-5">
          <p className="eka-kicker">Project not found</p>
          <p className="text-sm text-muted">
            This project is not available on this server. Pick a project from the home screen.
          </p>
          <button
            type="button"
            className="eka-button eka-button-secondary"
            onClick={() => onNavigate("/")}
          >
            Back to projects
          </button>
        </section>
      ) : (
        <>
          <section id="start" className="eka-card scroll-mt-24 space-y-5 p-5">
            <div>
              <p className="eka-kicker">Start here</p>
              <h2 className="mt-1 font-display text-2xl font-medium text-ink">
                Set up ekatools in three steps
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                Ekatools turns your idea into a plan, tasks, code changes, and a preview. You stay
                in control of the AI provider, the budget, and which commands are allowed.
              </p>
              <p className="mt-2 text-xs text-muted">
                Running ekatools {health.data?.version ?? "…"}. Check for updates from a terminal
                with <code className="font-mono text-ink">eka upgrade --check</code>.
              </p>
            </div>
            <ol className="grid gap-3 md:grid-cols-3">
              {[
                [
                  "1",
                  "Add an AI key",
                  "Paste a key for one provider below, or connect a custom OpenAI-compatible service.",
                ],
                [
                  "2",
                  "Pick a model",
                  "Leave models on auto, or choose provider/model for planning and execution.",
                ],
                [
                  "3",
                  "Set guardrails",
                  "Adjust the token and USD budget, safety policy, preview, and deploy target.",
                ],
              ].map(([step, title, copy]) => (
                <li key={step} className="rounded-xl border border-line bg-canvas p-4">
                  <span className="eka-chip font-mono tabular-nums">{step}</span>
                  <p className="mt-2.5 text-sm font-medium text-ink">{title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted">{copy}</p>
                </li>
              ))}
            </ol>
            <div className="rounded-xl border border-line bg-canvas p-4 text-xs leading-relaxed text-muted">
              <p className="font-medium text-ink">Where changes are saved</p>
              <ul className="mt-1 list-disc space-y-1 pl-4">
                <li>
                  Project settings: <code>.ekatools/project.json</code>
                </li>
                <li>
                  Provider keys: <code>.ekatools/.env.local</code> (private file, mode 0600)
                </li>
                <li>
                  Custom providers: <code>~/.config/ekatools/providers.json</code> (mode 0600)
                </li>
                <li>Deploy tokens and env vars: encrypted in the local SQLite database</li>
              </ul>
            </div>
          </section>

          {projectId === null && projectsQuery.isSuccess && projects.length === 0 ? (
            <>
              <div className="rounded-xl border border-status-warn-border bg-status-warn-bg px-3.5 py-2.5 text-sm text-status-warn-text">
                No project exists yet. You can still add provider keys for this workspace; create a
                project from the home screen to unlock project, budget, safety, preview, and deploy
                settings.
              </div>
              <section id="live-screen" className="eka-card scroll-mt-24 space-y-2 p-5">
                <p className="eka-kicker">Live screen</p>
                <h2 className="font-display text-xl text-ink">Vision override is per project</h2>
                <p className="text-sm leading-relaxed text-muted">
                  Live screen support follows each project&apos;s executor model and vision
                  override. Select or create a project to configure it.
                </p>
              </section>
            </>
          ) : null}

          {!selected && !missingRequested && projectsQuery.isLoading ? (
            <p className="text-sm text-muted">Loading project…</p>
          ) : null}

          <section id="providers" className="scroll-mt-24 space-y-4">
            <div>
              <p className="eka-kicker">AI providers</p>
              <h2 className="mt-1 font-display text-2xl font-medium text-ink">
                Bring your own AI key
              </h2>
              <p className="mt-1 max-w-3xl text-sm leading-relaxed text-muted">
                Keys are never shown back in full. Environment variables win over project keys, and
                project keys win over your user config. Use Test connection after saving a key.
              </p>
            </div>
            {providersQuery.isLoading ? (
              <p className="text-sm text-muted">Loading providers…</p>
            ) : builtinProviders.length === 0 ? (
              <p className="text-sm text-muted">No providers reported by the server.</p>
            ) : (
              <div className="grid gap-4 xl:grid-cols-2">
                {builtinProviders.map((provider) => (
                  <ProviderCard
                    key={provider.id}
                    provider={provider}
                    projectId={selected?.id ?? null}
                  />
                ))}
              </div>
            )}
          </section>

          <CustomProvidersSection providers={providers} projectId={selected?.id ?? null} />

          <AnalyticsSection />

          {selected && configQuery.isLoading ? (
            <p className="text-sm text-muted">Loading project settings…</p>
          ) : null}
          {configQuery.error ? (
            <ErrorBanner error={configQuery.error} title="Cannot load project settings" />
          ) : null}
          {selected && configQuery.data ? (
            <ProjectSettingsForm
              key={selected.id}
              projectId={selected.id}
              config={configQuery.data.config}
              providers={providers}
              onNavigate={onNavigate}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
