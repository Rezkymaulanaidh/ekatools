import {
  PROJECT_CATEGORIES,
  type ProjectCategory,
  type ProjectDto,
  projectCategoryLabel,
} from "@ekatools/shared";

export interface ProjectOrganizationFilters {
  search: string;
  category: ProjectCategory | "all";
  tag: string | null;
}

export const DEFAULT_PROJECT_FILTERS: ProjectOrganizationFilters = {
  search: "",
  category: "all",
  tag: null,
};

export function filterProjects(
  projects: ProjectDto[],
  filters: ProjectOrganizationFilters,
): ProjectDto[] {
  const search = filters.search.trim().toLowerCase();
  return projects.filter((project) => {
    if (filters.category !== "all" && project.category !== filters.category) return false;
    if (filters.tag !== null && !project.tags.includes(filters.tag)) return false;
    if (search.length === 0) return true;
    const haystack = [
      project.name,
      project.rootPath,
      project.category,
      projectCategoryLabel(project.category),
      ...project.tags,
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(search);
  });
}

export function countProjectsByCategory(
  projects: ProjectDto[],
): Record<ProjectCategory | "all", number> {
  const counts = {
    all: projects.length,
    "fullstack-web": 0,
    "frontend-web": 0,
    "backend-api": 0,
    "mobile-app": 0,
    "desktop-app": 0,
    "cli-library": 0,
    "ai-data": 0,
    "automation-bot": 0,
    "browser-extension": 0,
    "game-graphics": 0,
    other: 0,
  } satisfies Record<ProjectCategory | "all", number>;
  for (const project of projects) {
    counts[project.category] += 1;
  }
  return counts;
}

export function groupProjectsByCategory(
  projects: ProjectDto[],
): Array<{ category: ProjectCategory; label: string; projects: ProjectDto[] }> {
  const groups: Array<{ category: ProjectCategory; label: string; projects: ProjectDto[] }> = [];
  for (const category of PROJECT_CATEGORIES) {
    const matching = projects.filter((project) => project.category === category.id);
    if (matching.length === 0) continue;
    groups.push({ category: category.id, label: category.label, projects: matching });
  }
  return groups;
}

export function getTagSuggestions(projects: ProjectDto[], limit = 12): string[] {
  const counts = new Map<string, number>();
  for (const project of projects) {
    for (const tag of project.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort(([tagA, countA], [tagB, countB]) => countB - countA || tagA.localeCompare(tagB))
    .slice(0, limit)
    .map(([tag]) => tag);
}
