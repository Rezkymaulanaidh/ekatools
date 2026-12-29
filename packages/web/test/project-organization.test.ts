import type { ProjectDto } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import {
  countProjectsByCategory,
  DEFAULT_PROJECT_FILTERS,
  filterProjects,
  getTagSuggestions,
  groupProjectsByCategory,
} from "../src/lib/project-organization";
import { createProjectPayload } from "../src/lib/queries";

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

const api = project({
  id: "p-api",
  name: "Billing API",
  category: "backend-api",
  tags: ["payments", "typescript"],
  rootPath: "/work/billing",
});
const web = project({
  id: "p-web",
  name: "Marketing Site",
  category: "frontend-web",
  tags: ["typescript", "landing"],
});
const tool = project({
  id: "p-tool",
  name: "Helper CLI",
  category: "cli-library",
  tags: ["tooling"],
});

describe("project organization helpers", () => {
  it("combines search, category and tag filters with AND semantics", () => {
    expect(
      filterProjects([api, web, tool], { ...DEFAULT_PROJECT_FILTERS, search: "billing" }),
    ).toEqual([api]);
    expect(
      filterProjects([api, web, tool], {
        ...DEFAULT_PROJECT_FILTERS,
        search: "typescript",
        category: "frontend-web",
      }),
    ).toEqual([web]);
    expect(
      filterProjects([api, web, tool], {
        ...DEFAULT_PROJECT_FILTERS,
        search: "typescript",
        tag: "typescript",
      }),
    ).toEqual([api, web]);
    expect(
      filterProjects([api, web, tool], {
        ...DEFAULT_PROJECT_FILTERS,
        search: "billing",
        category: "backend-api",
        tag: "payments",
      }),
    ).toEqual([api]);
    expect(
      filterProjects([api, web, tool], {
        ...DEFAULT_PROJECT_FILTERS,
        search: "billing",
        category: "frontend-web",
      }),
    ).toEqual([]);
  });

  it("matches search against category label and root path case-insensitively", () => {
    expect(
      filterProjects([api, web, tool], { ...DEFAULT_PROJECT_FILTERS, search: "BACKEND-API" }),
    ).toEqual([api]);
    expect(
      filterProjects([api, web, tool], { ...DEFAULT_PROJECT_FILTERS, search: "/WORK/BILLING" }),
    ).toEqual([api]);
  });

  it("counts projects by category and hides empty categories in grouping", () => {
    const counts = countProjectsByCategory([api, web]);
    expect(counts.all).toBe(2);
    expect(counts["backend-api"]).toBe(1);
    expect(counts["frontend-web"]).toBe(1);
    expect(counts["mobile-app"]).toBe(0);

    const groups = groupProjectsByCategory([api, web, tool]);
    expect(groups.map((group) => group.category)).toEqual([
      "frontend-web",
      "backend-api",
      "cli-library",
    ]);
    expect(groups[0]?.label).toBe("Frontend / Web");
    expect(groups[0]?.projects).toEqual([web]);
  });

  it("suggests tags by frequency then alphabetically and respects the limit", () => {
    expect(getTagSuggestions([api, web, tool])).toEqual([
      "typescript",
      "landing",
      "payments",
      "tooling",
    ]);
    expect(getTagSuggestions([api, web, tool], 2)).toEqual(["typescript", "landing"]);
  });

  it("includes category and tags in create payload only when provided", () => {
    expect(
      createProjectPayload({
        name: "Demo",
        category: "ai-data",
        tags: ["#ML", "ml", "analytics"],
      }),
    ).toEqual({ name: "Demo", category: "ai-data", tags: ["ml", "analytics"] });
    expect(createProjectPayload({ name: "Demo" })).toEqual({ name: "Demo" });
    expect(createProjectPayload({ name: "Demo", tags: [] })).toEqual({ name: "Demo" });
  });
});
