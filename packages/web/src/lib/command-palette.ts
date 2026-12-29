import { type ProjectDto, projectCategoryLabel } from "@ekatools/shared";
import { groupProjectsByCategory } from "./project-organization";

export type PaletteAction =
  | { type: "navigate"; path: string }
  | { type: "project"; projectId: string }
  | { type: "open-chat" }
  | { type: "new-chat" }
  | { type: "toggle-sidebar" }
  | { type: "toggle-theme" }
  | { type: "focus-chat" };

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  keywords: string[];
  action: PaletteAction;
}

export interface BuildPaletteCommandsInput {
  projects: ProjectDto[];
  currentProjectId: string | null;
  theme: "light" | "dark";
}

export function buildPaletteCommands(input: BuildPaletteCommandsInput): PaletteCommand[] {
  const commands: PaletteCommand[] = [];

  for (const group of groupProjectsByCategory(input.projects)) {
    for (const project of group.projects) {
      commands.push({
        id: `project:${project.id}`,
        label: project.name,
        group: `Projects · ${group.label}`,
        keywords: [
          "project",
          "switch",
          project.name,
          project.id,
          project.category,
          projectCategoryLabel(project.category),
          project.rootPath,
          ...project.tags,
        ],
        action: { type: "project", projectId: project.id },
      });
    }
  }

  commands.push(
    {
      id: "nav:all-projects",
      label: "All projects",
      group: "Navigation",
      keywords: ["workspace", "projects", "home", "overview"],
      action: { type: "navigate", path: "/" },
    },
    {
      id: "nav:settings",
      label: "Settings",
      group: "Navigation",
      keywords: ["workspace", "preferences", "global", "providers", "config"],
      action: { type: "navigate", path: "/settings" },
    },
  );

  if (input.currentProjectId !== null) {
    const base = `/p/${encodeURIComponent(input.currentProjectId)}`;
    const projectNav: Array<{
      id: string;
      label: string;
      path: string;
      keywords: string[];
    }> = [
      { id: "overview", label: "Overview", path: base, keywords: ["project", "summary", "home"] },
      { id: "plan", label: "Plan", path: `${base}/plan`, keywords: ["project", "prd"] },
      { id: "board", label: "Board", path: `${base}/board`, keywords: ["project", "tasks"] },
      {
        id: "insights",
        label: "Insights",
        path: `${base}/insights`,
        keywords: ["project", "runs"],
      },
      { id: "deploy", label: "Deploy", path: `${base}/deploy`, keywords: ["project", "release"] },
      {
        id: "settings",
        label: "Settings",
        path: `${base}/settings`,
        keywords: ["project", "preferences", "config", "design", "live screen"],
      },
    ];
    for (const item of projectNav) {
      commands.push({
        id: `nav:project:${item.id}`,
        label: item.label,
        group: "Project",
        keywords: item.keywords,
        action: { type: "navigate", path: item.path },
      });
    }
  }

  commands.push(
    {
      id: "chat:open",
      label: "Open chat",
      group: "Chat",
      keywords: ["assistant", "agent", "ai", "focus", "panel"],
      action: { type: "open-chat" },
    },
    {
      id: "chat:new",
      label: "New chat",
      group: "Chat",
      keywords: ["assistant", "agent", "ai", "create", "session"],
      action: { type: "new-chat" },
    },
  );

  commands.push(
    {
      id: "action:toggle-sidebar",
      label: "Toggle sidebar",
      group: "Actions",
      keywords: ["sidebar", "collapse", "expand", "panel", "layout", "rail"],
      action: { type: "toggle-sidebar" },
    },
    {
      id: "action:toggle-theme",
      label: input.theme === "dark" ? "Switch to light theme" : "Switch to dark theme",
      group: "Actions",
      keywords: ["theme", "appearance", "light", "dark", "toggle", "color"],
      action: { type: "toggle-theme" },
    },
  );

  return commands;
}

export function filterPaletteCommands(
  commands: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return [...commands];
  return commands.filter((command) => {
    if (command.label.toLowerCase().includes(normalized)) return true;
    return command.keywords.some((keyword) => keyword.toLowerCase().includes(normalized));
  });
}

export function movePaletteSelection(
  current: number,
  count: number,
  direction: "up" | "down",
): number {
  if (count <= 0) return -1;
  if (current < 0) return direction === "down" ? 0 : count - 1;
  const delta = direction === "down" ? 1 : -1;
  return (((current + delta) % count) + count) % count;
}

export function isCommandPaletteShortcut(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "isComposing">,
): boolean {
  if (event.isComposing === true) return false;
  if (event.altKey) return false;
  if (!event.ctrlKey && !event.metaKey) return false;
  return event.key === "k" || event.key === "K";
}
