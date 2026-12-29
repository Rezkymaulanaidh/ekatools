import type { ProjectDto } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import {
  buildPaletteCommands,
  filterPaletteCommands,
  isCommandPaletteShortcut,
  movePaletteSelection,
} from "../src/lib/command-palette";

function project(overrides: Partial<ProjectDto> & { id: string; name: string }): ProjectDto {
  return {
    rootPath: `/tmp/${overrides.id}`,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 100_000,
    autoApprove: false,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    category: "other",
    tags: [],
    ...overrides,
  };
}

const billing = project({
  id: "p-billing",
  name: "Billing API",
  rootPath: "/work/billing",
  category: "backend-api",
  tags: ["payments", "typescript"],
});
const marketing = project({
  id: "p-marketing",
  name: "Marketing Site",
  rootPath: "/work/site",
  category: "frontend-web",
  tags: ["typescript", "landing"],
});

describe("command palette library", () => {
  it("builds grouped project switch commands with tags and category keywords", () => {
    const commands = buildPaletteCommands({
      projects: [billing, marketing],
      currentProjectId: null,
      theme: "light",
    });

    const billingCommand = commands.find((command) => command.id === "project:p-billing");
    const marketingCommand = commands.find((command) => command.id === "project:p-marketing");
    expect(billingCommand).toMatchObject({
      label: "Billing API",
      group: "Projects · Backend / API",
      action: { type: "project", projectId: "p-billing" },
    });
    expect(marketingCommand?.group).toBe("Projects · Frontend / Web");
    expect(billingCommand?.keywords).toEqual(
      expect.arrayContaining([
        "payments",
        "typescript",
        "backend-api",
        "Backend / API",
        "/work/billing",
      ]),
    );

    expect(filterPaletteCommands(commands, "payments").map((item) => item.id)).toEqual([
      "project:p-billing",
    ]);
    expect(filterPaletteCommands(commands, "FRONTEND").map((item) => item.id)).toEqual([
      "project:p-marketing",
    ]);
    expect(filterPaletteCommands(commands, "/work/billing").map((item) => item.id)).toEqual([
      "project:p-billing",
    ]);
  });

  it("includes global navigation, project navigation only for the current project, chat, and actions", () => {
    const globalCommands = buildPaletteCommands({
      projects: [billing, marketing],
      currentProjectId: null,
      theme: "light",
    });
    const globalIds = globalCommands.map((command) => command.id);
    expect(globalIds).toContain("nav:all-projects");
    expect(globalIds).toContain("nav:settings");
    expect(globalIds).not.toContain("nav:project:overview");
    expect(globalIds).not.toContain("nav:project:board");
    expect(globalCommands.find((command) => command.id === "nav:all-projects")?.action).toEqual({
      type: "navigate",
      path: "/",
    });
    expect(globalCommands.find((command) => command.id === "nav:settings")?.action).toEqual({
      type: "navigate",
      path: "/settings",
    });

    const projectCommands = buildPaletteCommands({
      projects: [billing, marketing],
      currentProjectId: "p-billing",
      theme: "light",
    });
    for (const [id, path] of [
      ["overview", "/p/p-billing"],
      ["plan", "/p/p-billing/plan"],
      ["board", "/p/p-billing/board"],
      ["insights", "/p/p-billing/insights"],
      ["deploy", "/p/p-billing/deploy"],
      ["settings", "/p/p-billing/settings"],
    ] as const) {
      expect(projectCommands.find((command) => command.id === `nav:project:${id}`)?.action).toEqual(
        { type: "navigate", path },
      );
    }

    const chatOpen = projectCommands.find((command) => command.id === "chat:open");
    const chatNew = projectCommands.find((command) => command.id === "chat:new");
    expect(chatOpen?.action).toEqual({ type: "open-chat" });
    expect(chatNew?.action).toEqual({ type: "new-chat" });
    expect(
      projectCommands.find((command) => command.id === "action:toggle-sidebar")?.action,
    ).toEqual({ type: "toggle-sidebar" });
    expect(projectCommands.find((command) => command.id === "action:toggle-theme")?.action).toEqual(
      { type: "toggle-theme" },
    );
  });

  it("uses a theme-dependent toggle label and finds commands by action keywords", () => {
    const light = buildPaletteCommands({
      projects: [],
      currentProjectId: null,
      theme: "light",
    });
    const dark = buildPaletteCommands({
      projects: [],
      currentProjectId: null,
      theme: "dark",
    });
    expect(light.find((command) => command.id === "action:toggle-theme")?.label).toBe(
      "Switch to dark theme",
    );
    expect(dark.find((command) => command.id === "action:toggle-theme")?.label).toBe(
      "Switch to light theme",
    );
    expect(filterPaletteCommands(dark, "appearance").map((command) => command.id)).toEqual([
      "action:toggle-theme",
    ]);
    expect(filterPaletteCommands(dark, "  ").length).toBe(dark.length);
    expect(filterPaletteCommands(dark, "does-not-exist")).toEqual([]);
  });

  it("filters case-insensitively while preserving command order", () => {
    const commands = buildPaletteCommands({
      projects: [billing, marketing],
      currentProjectId: "p-billing",
      theme: "light",
    });
    const matched = filterPaletteCommands(commands, "SETTINGS");
    expect(matched.map((command) => command.id)).toEqual(["nav:settings", "nav:project:settings"]);
    expect(filterPaletteCommands(commands, "").map((command) => command.id)).toEqual(
      commands.map((command) => command.id),
    );
  });

  it("detects the command palette shortcut while ignoring alt and IME composition", () => {
    const base = { altKey: false, isComposing: false, ctrlKey: false, metaKey: false };
    expect(isCommandPaletteShortcut({ ...base, key: "k", ctrlKey: true })).toBe(true);
    expect(isCommandPaletteShortcut({ ...base, key: "K", metaKey: true })).toBe(true);
    expect(isCommandPaletteShortcut({ ...base, key: "k" })).toBe(false);
    expect(isCommandPaletteShortcut({ ...base, key: "k", ctrlKey: true, altKey: true })).toBe(
      false,
    );
    expect(isCommandPaletteShortcut({ ...base, key: "k", metaKey: true, isComposing: true })).toBe(
      false,
    );
    expect(isCommandPaletteShortcut({ ...base, key: "j", metaKey: true })).toBe(false);
  });

  it("moves selection with wrap-around for keyboard navigation", () => {
    expect(movePaletteSelection(0, 3, "down")).toBe(1);
    expect(movePaletteSelection(2, 3, "down")).toBe(0);
    expect(movePaletteSelection(0, 3, "up")).toBe(2);
    expect(movePaletteSelection(1, 3, "up")).toBe(0);
    expect(movePaletteSelection(-1, 3, "down")).toBe(0);
    expect(movePaletteSelection(-1, 3, "up")).toBe(2);
    expect(movePaletteSelection(0, 1, "down")).toBe(0);
    expect(movePaletteSelection(0, 0, "down")).toBe(-1);
    expect(movePaletteSelection(2, 0, "up")).toBe(-1);
  });
});
