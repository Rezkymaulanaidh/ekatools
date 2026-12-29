import {
  defaultProjectCategoryForTemplate,
  MAX_PROJECT_TAG_LENGTH,
  MAX_PROJECT_TAGS,
  normalizeProjectTag,
  PROJECT_CATEGORIES,
  type ProjectCategory,
  type ProjectDto,
  type ProjectTemplateId,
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

export function resolveCategoryForTemplate(
  template: ProjectTemplateId | "" | null | undefined,
  manualCategory: ProjectCategory | null,
): ProjectCategory {
  return manualCategory ?? defaultProjectCategoryForTemplate(template || null);
}

export function toggleProjectTagFilter(active: string | null, tag: string): string | null {
  return active === tag ? null : tag;
}

export type AddProjectTagResult = { ok: true; tags: string[] } | { ok: false; error: string };

export function addProjectTag(raw: string, tags: readonly string[]): AddProjectTagResult {
  const tag = normalizeProjectTag(raw);
  if (tag.length === 0) {
    return { ok: false, error: "Enter a tag using letters or numbers." };
  }
  if (tag.length > MAX_PROJECT_TAG_LENGTH) {
    return {
      ok: false,
      error: `Tags must be at most ${MAX_PROJECT_TAG_LENGTH} characters after normalization.`,
    };
  }
  if (tags.includes(tag)) {
    return { ok: false, error: `Tag "${tag}" is already added.` };
  }
  if (tags.length >= MAX_PROJECT_TAGS) {
    return { ok: false, error: `A project can have at most ${MAX_PROJECT_TAGS} tags.` };
  }
  return { ok: true, tags: [...tags, tag] };
}

export function removeProjectTag(tags: readonly string[], tag: string): string[] {
  return tags.filter((value) => value !== tag);
}
