import { type ReactNode, useEffect, useState } from "react";
import { recordAnalyticsEvent } from "../lib/analytics";
import { useProjects } from "../lib/queries";
import {
  applyTheme,
  getStoredTheme,
  setStoredTheme,
  type ThemeMode,
  toggleTheme,
} from "../lib/theme";
import { ContinuousControls } from "./ContinuousControls";
import { ChatWidget } from "./chat/ChatWidget";

export interface LayoutProps {
  children: ReactNode;
  projectId?: string | null;
  onHome?: () => void;
  onSettings?: () => void;
  onProjectSelect?: (projectId: string) => void;
}

export function Layout({
  children,
  projectId = null,
  onHome,
  onSettings,
  onProjectSelect,
}: LayoutProps) {
  const projects = useProjects();
  const [theme, setTheme] = useState<ThemeMode>(() => getStoredTheme());
  const projectList = projects.data?.projects ?? [];

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const switchTheme = () => {
    const next = toggleTheme(theme);
    setTheme(next);
    applyTheme(next);
    setStoredTheme(next);
    recordAnalyticsEvent("theme_change", { theme: next });
  };
  const selectedProject =
    projectId !== null ? projectList.find((project) => project.id === projectId) : undefined;
  const brand = (
    <>
      <span
        aria-hidden="true"
        className="grid h-10 w-10 place-items-center rounded-sm border border-accent-strong bg-accent font-display text-2xl font-semibold leading-none text-surface shadow-[3px_3px_0_0_var(--eka-line)]"
      >
        e
      </span>
      <span className="block">
        <span className="block font-display text-2xl font-semibold leading-none tracking-tight text-ink">
          ekatools
        </span>
        <span className="mt-1 block font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
          Local-first AI build studio
        </span>
      </span>
    </>
  );

  return (
    <div className="min-h-screen text-ink">
      <header className="sticky top-0 z-20 border-b border-line bg-surface/95 backdrop-blur-sm">
        <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
          {onHome ? (
            <button
              type="button"
              onClick={onHome}
              className="flex items-center gap-3 rounded-sm text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--eka-focus)]"
              aria-label="ekatools home"
            >
              {brand}
            </button>
          ) : (
            <div className="flex items-center gap-3">{brand}</div>
          )}
          <div className="flex items-center gap-2">
            {onProjectSelect && projectList.length > 0 ? (
              <label className="flex items-center gap-2">
                <span className="sr-only">Switch project</span>
                <select
                  aria-label="Switch project"
                  value={projectId ?? ""}
                  onChange={(event) => {
                    if (event.target.value) onProjectSelect(event.target.value);
                  }}
                  className="max-w-[14rem] rounded-sm border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--eka-focus)]"
                >
                  <option value="">Projects overview</option>
                  {projectList.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {selectedProject ? (
              <ContinuousControls
                projectId={selectedProject.id}
                projectName={selectedProject.name}
                compact
              />
            ) : null}
            <button
              type="button"
              onClick={switchTheme}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              aria-pressed={theme === "dark"}
              title="Switch Light/Dark theme"
              className="eka-button eka-button-secondary"
            >
              {theme === "dark" ? "Light mode" : "Dark mode"}
            </button>
            {onSettings ? (
              <button
                type="button"
                onClick={onSettings}
                className="eka-button eka-button-secondary"
              >
                Settings
              </button>
            ) : null}
            <span className="inline-flex items-center gap-2 rounded-sm border border-line bg-canvas px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-status-ok-border ring-2 ring-status-ok-bg"
              />
              Loopback only · 127.0.0.1
            </span>
          </div>
        </div>
        <div className="eka-panel-rule" aria-hidden="true" />
      </header>

      <main className="mx-auto w-full max-w-[1440px] px-4 py-8 sm:px-6 lg:px-8">{children}</main>

      <footer className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 pb-8 font-mono text-[10px] uppercase tracking-[0.16em] text-muted sm:px-6 lg:px-8">
        <span>ekatools / local studio</span>
        <span>Artifacts live under .ekatools/ · Local-only analytics</span>
      </footer>
      <ChatWidget projectId={projectId ?? null} onOpenSettings={onSettings} />
    </div>
  );
}
