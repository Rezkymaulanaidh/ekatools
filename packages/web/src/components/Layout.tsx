import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { recordAnalyticsEvent } from "../lib/analytics";
import {
  buildPaletteCommands,
  isCommandPaletteShortcut,
  type PaletteCommand,
} from "../lib/command-palette";
import { networkBadge } from "../lib/network";
import { groupProjectsByCategory } from "../lib/project-organization";
import { useNetwork, useProjects } from "../lib/queries";
import { readSidebarCollapsed, writeSidebarCollapsed } from "../lib/sidebar";
import {
  applyTheme,
  getStoredTheme,
  setStoredTheme,
  type ThemeMode,
  toggleTheme,
} from "../lib/theme";
import { CommandPalette } from "./CommandPalette";
import { ContinuousControls } from "./ContinuousControls";
import { type ChatCommand, ChatWidget } from "./chat/ChatWidget";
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

type SidebarVariant = "desktop" | "mobile";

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
  const network = useNetwork();
  const badge = networkBadge(network.data);
  const [theme, setTheme] = useState<ThemeMode>(() => getStoredTheme());
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => readSidebarCollapsed());
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const projectPopoverRef = useRef<HTMLDivElement>(null);
  const projectMenuButtonRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [chatCommand, setChatCommand] = useState<ChatCommand | null>(null);
  const chatCommandNonceRef = useRef(0);
  const projectList = projects.data?.projects ?? [];

  const paletteCommands = useMemo(
    () =>
      buildPaletteCommands({
        projects: projects.data?.projects ?? [],
        currentProjectId: projectId,
        theme,
      }),
    [projects.data?.projects, projectId, theme],
  );

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!isCommandPaletteShortcut(event)) return;
      event.preventDefault();
      setPaletteOpen((open) => !open);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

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

  useEffect(() => {
    if (!projectMenuOpen) return;
    const first = projectPopoverRef.current?.querySelector<HTMLButtonElement>('[role="option"]');
    first?.focus();
    const onPointerDown = (event: MouseEvent) => {
      if (!projectPopoverRef.current?.contains(event.target as Node)) {
        setProjectMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setProjectMenuOpen(false);
        projectMenuButtonRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [projectMenuOpen]);

  const switchTheme = () => {
    const next = toggleTheme(theme);
    setTheme(next);
    applyTheme(next);
    setStoredTheme(next);
    recordAnalyticsEvent("theme_change", { theme: next });
  };
  const selectedProject =
    projectId !== null ? projectList.find((project) => project.id === projectId) : undefined;

  const toggleSidebar = () => {
    setProjectMenuOpen(false);
    setSidebarCollapsed((current) => {
      const next = !current;
      writeSidebarCollapsed(next);
      return next;
    });
  };

  const navigate = (path: string) => {
    setMenuOpen(false);
    setProjectMenuOpen(false);
    if (onNavigate) onNavigate(path);
  };

  const issueChatCommand = (kind: ChatCommand["kind"]) => {
    chatCommandNonceRef.current += 1;
    setChatCommand({ kind, nonce: chatCommandNonceRef.current });
  };

  const executePaletteCommand = (command: PaletteCommand) => {
    setPaletteOpen(false);
    const action = command.action;
    switch (action.type) {
      case "navigate":
        navigate(action.path);
        break;
      case "project":
        if (onProjectSelect) {
          setMenuOpen(false);
          onProjectSelect(action.projectId);
        } else {
          navigate(`/p/${encodeURIComponent(action.projectId)}`);
        }
        break;
      case "open-chat":
      case "focus-chat":
        issueChatCommand("open");
        break;
      case "new-chat":
        issueChatCommand("new");
        break;
      case "toggle-sidebar":
        toggleSidebar();
        break;
      case "toggle-theme":
        switchTheme();
        break;
    }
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

  const themeLabel = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";

  const brand = (collapsed: boolean) => (
    <>
      <span
        aria-hidden="true"
        className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-accent font-display text-xl leading-none text-accent-foreground"
      >
        e
      </span>
      {collapsed ? null : (
        <span className="min-w-0 text-left">
          <span className="block font-display text-[21px] leading-none text-ink">ekatools</span>
          <span className="mt-1 block text-[11px] leading-none text-muted">Local build studio</span>
        </span>
      )}
    </>
  );

  const renderNav = (items: NavItem[], collapsed: boolean) =>
    items.map((item) => (
      <button
        key={item.path}
        type="button"
        onClick={() => navigate(item.path)}
        aria-current={item.active ? "page" : undefined}
        title={collapsed ? item.label : undefined}
        className={`eka-nav-item ${collapsed ? "justify-center px-0" : "w-full text-left"}`}
      >
        <Icon name={item.icon} size={16} />
        <span className={collapsed ? "sr-only" : ""}>{item.label}</span>
      </button>
    ));

  const onProjectPopoverKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const options = Array.from(
      projectPopoverRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [],
    );
    if (options.length === 0) return;
    const currentIndex = options.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      options[(currentIndex + 1 + options.length) % options.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      options[(currentIndex - 1 + options.length) % options.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      options[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      options[options.length - 1]?.focus();
    }
  };

  const renderSidebar = (collapsed: boolean, variant: SidebarVariant) => {
    const canCollapse = variant === "desktop";
    const groups = groupProjectsByCategory(projectList);
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div
          className={`flex items-center gap-2 px-5 pb-5 pt-5 ${
            collapsed ? "flex-col justify-center px-2" : "justify-between"
          }`}
        >
          {onHome ? (
            <button
              type="button"
              onClick={() => navigate("/")}
              className="flex min-w-0 items-center gap-2.5 rounded-lg text-left"
              aria-label="ekatools home"
              title={collapsed ? "ekatools home" : undefined}
            >
              {brand(collapsed)}
            </button>
          ) : (
            <div className="flex min-w-0 items-center gap-2.5">{brand(collapsed)}</div>
          )}
          {canCollapse ? (
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              aria-controls="eka-sidebar"
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              className="eka-button eka-button-quiet eka-button-icon h-8 min-h-0 w-8 shrink-0"
            >
              <Icon name="panel-left" size={16} />
            </button>
          ) : null}
        </div>

        {onProjectSelect && projectList.length > 0 ? (
          collapsed ? (
            <div className="relative flex justify-center px-2 pb-4">
              <button
                ref={projectMenuButtonRef}
                type="button"
                onClick={() => setProjectMenuOpen((open) => !open)}
                aria-label={
                  selectedProject
                    ? `Switch project, current ${selectedProject.name}`
                    : "Switch project"
                }
                aria-haspopup="listbox"
                aria-expanded={projectMenuOpen}
                title={
                  selectedProject ? `Switch project · ${selectedProject.name}` : "Switch project"
                }
                className="relative grid h-9 w-9 place-items-center rounded-[10px] border border-line bg-surface text-muted transition-colors duration-150 hover:border-line-strong hover:text-ink"
              >
                <Icon name="folder" size={16} />
                {selectedProject ? (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-accent"
                  />
                ) : null}
              </button>
              {projectMenuOpen ? (
                <div
                  ref={projectPopoverRef}
                  role="listbox"
                  aria-label="Switch project"
                  onKeyDown={onProjectPopoverKeyDown}
                  className="eka-fade absolute left-full top-0 z-50 ml-2 w-64 rounded-xl border border-line bg-surface p-2 shadow-overlay"
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={projectId === null}
                    onClick={() => {
                      setProjectMenuOpen(false);
                      navigate("/");
                    }}
                    className="eka-nav-item w-full text-left"
                  >
                    <Icon name="folder" size={15} />
                    <span>All projects</span>
                  </button>
                  {groups.map((group) => (
                    <div key={group.category} className="mt-2">
                      <p className="px-2.5 pb-1 pt-1 text-[10px] font-medium uppercase tracking-[0.08em] text-muted">
                        {group.label}
                      </p>
                      <div className="space-y-0.5">
                        {group.projects.map((project) => (
                          <button
                            key={project.id}
                            type="button"
                            role="option"
                            aria-selected={project.id === projectId}
                            onClick={() => {
                              setProjectMenuOpen(false);
                              onProjectSelect(project.id);
                            }}
                            className="eka-nav-item w-full text-left"
                          >
                            <span className="truncate">{project.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="px-4 pb-4">
              <label className="block">
                <span className="mb-1.5 block px-1 text-[11px] font-medium text-muted">
                  Project
                </span>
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
                    {groups.map((group) => (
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
          )
        ) : null}

        <nav
          aria-label="Project"
          className={`min-h-0 flex-1 space-y-6 overflow-y-auto pb-6 ${collapsed ? "px-2" : "px-3"}`}
        >
          <div>
            {collapsed ? (
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="Open command palette"
                title="Command palette · Ctrl/Cmd+K"
                className="eka-nav-item w-full justify-center px-0"
              >
                <Icon name="command" size={16} />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="Open command palette"
                className="eka-nav-item w-full text-left"
              >
                <Icon name="command" size={16} />
                <span className="flex-1">Command palette</span>
                <kbd className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-muted">
                  Ctrl/Cmd+K
                </kbd>
              </button>
            )}
          </div>
          {projectNav.length > 0 ? (
            <div>
              <p
                className={collapsed ? "sr-only" : "mb-1.5 px-2 text-[11px] font-medium text-muted"}
              >
                Project
              </p>
              <div className="space-y-0.5">{renderNav(projectNav, collapsed)}</div>
            </div>
          ) : null}
          <div>
            <p className={collapsed ? "sr-only" : "mb-1.5 px-2 text-[11px] font-medium text-muted"}>
              Workspace
            </p>
            <div className="space-y-0.5">
              {renderNav(
                [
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
                ],
                collapsed,
              )}
            </div>
          </div>
        </nav>

        <div
          className={`space-y-3 border-t border-line py-4 ${
            collapsed ? "flex flex-col items-center px-2" : "px-4"
          }`}
        >
          {selectedProject ? (
            <ContinuousControls
              projectId={selectedProject.id}
              projectName={selectedProject.name}
              compact
              rail={collapsed}
            />
          ) : null}
          {collapsed ? (
            <div className="flex flex-col items-center gap-2">
              <span
                role="img"
                title={badge.title}
                aria-label={badge.label}
                className="grid h-6 w-6 place-items-center"
              >
                <span
                  aria-hidden="true"
                  className="eka-live-dot h-1.5 w-1.5 rounded-full bg-status-ok-text"
                />
              </span>
              <button
                type="button"
                onClick={switchTheme}
                aria-label={themeLabel}
                aria-pressed={theme === "dark"}
                title={themeLabel}
                className="eka-button eka-button-secondary eka-button-icon"
              >
                <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="inline-flex items-center gap-2 text-[11px] text-muted">
                <span
                  aria-hidden="true"
                  className="eka-live-dot h-1.5 w-1.5 rounded-full bg-status-ok-text"
                />
                {badge.label}
              </span>
              <button
                type="button"
                onClick={switchTheme}
                aria-label={themeLabel}
                aria-pressed={theme === "dark"}
                title={themeLabel}
                className="eka-button eka-button-secondary eka-button-icon"
              >
                <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className={`eka-sidebar-grid min-h-screen bg-canvas text-ink lg:grid ${
        sidebarCollapsed
          ? "lg:grid-cols-[72px_minmax(0,1fr)]"
          : "lg:grid-cols-[256px_minmax(0,1fr)]"
      }`}
    >
      <aside
        id="eka-sidebar"
        className="sticky top-0 hidden h-screen border-r border-line bg-surface/70 lg:block"
      >
        {renderSidebar(sidebarCollapsed, "desktop")}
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
              {brand(false)}
            </button>
          ) : (
            <div className="flex items-center gap-2.5">{brand(false)}</div>
          )}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={switchTheme}
              aria-label={themeLabel}
              className="eka-button eka-button-secondary eka-button-icon"
            >
              <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
            </button>
            <button
              type="button"
              onClick={() => setMenuOpen((value) => !value)}
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              aria-expanded={menuOpen}
              aria-controls="eka-mobile-sidebar"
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
          <div
            id="eka-mobile-sidebar"
            className="eka-drawer absolute inset-y-0 left-0 w-[280px] max-w-[86vw] border-r border-line bg-surface shadow-overlay"
          >
            {renderSidebar(false, "mobile")}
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
      <ChatWidget projectId={projectId ?? null} onOpenSettings={onSettings} command={chatCommand} />
      <CommandPalette
        open={paletteOpen}
        commands={paletteCommands}
        onClose={() => setPaletteOpen(false)}
        onExecute={executePaletteCommand}
      />
    </div>
  );
}
