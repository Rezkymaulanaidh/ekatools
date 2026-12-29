import { type ReactNode, useEffect, useState } from "react";
import { recordAnalyticsEvent } from "../lib/analytics";
import { groupProjectsByCategory } from "../lib/project-organization";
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
import { Icon, type IconName } from "./Icon";

export interface LayoutProps {
  children: ReactNode;
  projectId?: string | null;
  currentPath?: string;
  onNavigate?: (path: string) => void;
  onHome?: () => void;
  onSettings?: () => void;
  onProjectSelect?: (projectId: string) => void;
}

interface NavItem {
  label: string;
  path: string;
  icon: IconName;
  active: boolean;
}

export function Layout({
  children,
  projectId = null,
  currentPath = "/",
  onNavigate,
  onHome,
  onSettings,
  onProjectSelect,
}: LayoutProps) {
  const projects = useProjects();
  const [theme, setTheme] = useState<ThemeMode>(() => getStoredTheme());
  const [menuOpen, setMenuOpen] = useState(false);
  const projectList = projects.data?.projects ?? [];

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: close the mobile drawer whenever the route changes
  useEffect(() => {
    setMenuOpen(false);
  }, [currentPath]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  const switchTheme = () => {
    const next = toggleTheme(theme);
    setTheme(next);
    applyTheme(next);
    setStoredTheme(next);
    recordAnalyticsEvent("theme_change", { theme: next });
  };
  const selectedProject =
    projectId !== null ? projectList.find((project) => project.id === projectId) : undefined;

  const navigate = (path: string) => {
    setMenuOpen(false);
    if (onNavigate) onNavigate(path);
  };
  const encodedId = projectId ? encodeURIComponent(projectId) : null;
  const projectBase = encodedId ? `/p/${encodedId}` : null;
  const settingsPath = projectBase ? `${projectBase}/settings` : "/settings";

  const projectNav: NavItem[] =
    projectBase !== null
      ? [
          {
            label: "Overview",
            path: projectBase,
            icon: "home",
            active: currentPath === projectBase,
          },
          {
            label: "Plan",
            path: `${projectBase}/plan`,
            icon: "map",
            active: currentPath.startsWith(`${projectBase}/plan`),
          },
          {
            label: "Board",
            path: `${projectBase}/board`,
            icon: "columns",
            active: currentPath.startsWith(`${projectBase}/board`),
          },
          {
            label: "Insights",
            path: `${projectBase}/insights`,
            icon: "chart",
            active: currentPath.startsWith(`${projectBase}/insights`),
          },
          {
            label: "Deploy",
            path: `${projectBase}/deploy`,
            icon: "rocket",
            active: currentPath.startsWith(`${projectBase}/deploy`),
          },
        ]
      : [];

  const brand = (
    <>
      <span
        aria-hidden="true"
        className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-accent font-display text-xl leading-none text-accent-foreground"
      >
        e
      </span>
      <span className="min-w-0 text-left">
        <span className="block font-display text-[21px] leading-none text-ink">ekatools</span>
        <span className="mt-1 block text-[11px] leading-none text-muted">Local build studio</span>
      </span>
    </>
  );

  const renderNav = (items: NavItem[]) =>
    items.map((item) => (
      <button
        key={item.path}
        type="button"
        onClick={() => navigate(item.path)}
        aria-current={item.active ? "page" : undefined}
        className="eka-nav-item w-full text-left"
      >
        <Icon name={item.icon} size={16} />
        <span>{item.label}</span>
      </button>
    ));

  const sidebar = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="px-5 pb-5 pt-5">
        {onHome ? (
          <button
            type="button"
            onClick={() => navigate("/")}
            className="flex items-center gap-2.5 rounded-lg text-left"
            aria-label="ekatools home"
          >
            {brand}
          </button>
        ) : (
          <div className="flex items-center gap-2.5">{brand}</div>
        )}
      </div>

      {onProjectSelect && projectList.length > 0 ? (
        <div className="px-4 pb-4">
          <label className="block">
            <span className="mb-1.5 block px-1 text-[11px] font-medium text-muted">Project</span>
            <span className="relative block">
              <select
                aria-label="Switch project"
                value={projectId ?? ""}
                onChange={(event) => {
                  if (event.target.value) onProjectSelect(event.target.value);
                }}
                className="eka-select h-9 min-h-0 appearance-none py-1.5 pl-3 pr-8 text-[13px]"
              >
                <option value="">Projects overview</option>
                {groupProjectsByCategory(projectList).map((group) => (
                  <optgroup key={group.category} label={group.label}>
                    {group.projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <Icon
                name="chevron-down"
                size={14}
                className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted"
              />
            </span>
          </label>
        </div>
      ) : null}

      <nav aria-label="Project" className="min-h-0 flex-1 space-y-6 overflow-y-auto px-3 pb-6">
        {projectNav.length > 0 ? (
          <div>
            <p className="mb-1.5 px-2 text-[11px] font-medium text-muted">Project</p>
            <div className="space-y-0.5">{renderNav(projectNav)}</div>
          </div>
        ) : null}
        <div>
          <p className="mb-1.5 px-2 text-[11px] font-medium text-muted">Workspace</p>
          <div className="space-y-0.5">
            {renderNav([
              {
                label: "All projects",
                path: "/",
                icon: "folder",
                active: currentPath === "/",
              },
              {
                label: "Settings",
                path: settingsPath,
                icon: "settings",
                active: currentPath === settingsPath,
              },
            ])}
          </div>
        </div>
      </nav>

      <div className="space-y-3 border-t border-line px-4 py-4">
        {selectedProject ? (
          <ContinuousControls
            projectId={selectedProject.id}
            projectName={selectedProject.name}
            compact
          />
        ) : null}
        <div className="flex items-center justify-between gap-2 px-1">
          <span className="inline-flex items-center gap-2 text-[11px] text-muted">
            <span
              aria-hidden="true"
              className="eka-live-dot h-1.5 w-1.5 rounded-full bg-status-ok-text"
            />
            Loopback · 127.0.0.1
          </span>
          <button
            type="button"
            onClick={switchTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            aria-pressed={theme === "dark"}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            className="eka-button eka-button-secondary eka-button-icon"
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-canvas text-ink lg:grid lg:grid-cols-[256px_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-screen border-r border-line bg-surface/70 lg:block">
        {sidebar}
      </aside>

      <header className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur-md lg:hidden">
        <div className="flex h-14 items-center justify-between gap-3 px-4 sm:px-6">
          {onHome ? (
            <button
              type="button"
              onClick={() => navigate("/")}
              className="flex items-center gap-2.5 text-left"
              aria-label="ekatools home"
            >
              {brand}
            </button>
          ) : (
            <div className="flex items-center gap-2.5">{brand}</div>
          )}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={switchTheme}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              className="eka-button eka-button-secondary eka-button-icon"
            >
              <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
            </button>
            <button
              type="button"
              onClick={() => setMenuOpen((value) => !value)}
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              aria-expanded={menuOpen}
              className="eka-button eka-button-secondary eka-button-icon"
            >
              <Icon name={menuOpen ? "x" : "menu"} size={18} />
            </button>
          </div>
        </div>
        {selectedProject ? (
          <div className="border-t border-line px-4 py-2.5 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-muted">
                {selectedProject.name}
              </span>
              <ContinuousControls
                projectId={selectedProject.id}
                projectName={selectedProject.name}
                compact
              />
            </div>
          </div>
        ) : null}
      </header>

      {menuOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setMenuOpen(false)}
            className="eka-fade absolute inset-0 bg-black/35"
          />
          <div className="eka-drawer absolute inset-y-0 left-0 w-[280px] max-w-[86vw] border-r border-line bg-surface shadow-overlay">
            {sidebar}
          </div>
        </div>
      ) : null}

      <div className="flex min-h-screen min-w-0 flex-col">
        <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
          {children}
        </main>
        <footer className="mx-auto flex w-full max-w-[1280px] flex-wrap items-center justify-between gap-2 px-4 pb-8 text-[11px] text-muted sm:px-6 lg:px-10">
          <span>ekatools · local studio</span>
          <span>Artifacts live under .ekatools · Local-only analytics</span>
        </footer>
      </div>
      <ChatWidget projectId={projectId ?? null} onOpenSettings={onSettings} />
    </div>
  );
}
