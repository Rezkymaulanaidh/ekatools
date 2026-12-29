import { z } from "zod";
import type { ProjectTemplateId } from "./templates";

export const PROJECT_CATEGORY_IDS = [
  "fullstack-web",
  "frontend-web",
  "backend-api",
  "mobile-app",
  "desktop-app",
  "cli-library",
  "ai-data",
  "automation-bot",
  "browser-extension",
  "game-graphics",
  "other",
] as const;

export type ProjectCategory = (typeof PROJECT_CATEGORY_IDS)[number];

export const PROJECT_CATEGORIES: readonly { id: ProjectCategory; label: string }[] = [
  { id: "fullstack-web", label: "Fullstack Web" },
  { id: "frontend-web", label: "Frontend / Web" },
  { id: "backend-api", label: "Backend / API" },
  { id: "mobile-app", label: "Mobile App" },
  { id: "desktop-app", label: "Desktop App" },
  { id: "cli-library", label: "CLI / Library" },
  { id: "ai-data", label: "AI / Data" },
  { id: "automation-bot", label: "Automation / Bot" },
  { id: "browser-extension", label: "Browser Extension" },
  { id: "game-graphics", label: "Game / Graphics" },
  { id: "other", label: "Other" },
];

export const projectCategorySchema = z.enum(PROJECT_CATEGORY_IDS);

export function isProjectCategory(value: unknown): value is ProjectCategory {
  return typeof value === "string" && (PROJECT_CATEGORY_IDS as readonly string[]).includes(value);
}

export function projectCategoryLabel(id: ProjectCategory): string {
  return PROJECT_CATEGORIES.find((category) => category.id === id)?.label ?? "Other";
}

export function defaultProjectCategoryForTemplate(
  template?: ProjectTemplateId | null,
): ProjectCategory {
  switch (template) {
    case "next-saas":
    case "fullstack-vite-hono":
    case "fullstack-next-sqlite":
      return "fullstack-web";
    case "hono-api":
      return "backend-api";
    case "vite-spa":
    case "astro-site":
      return "frontend-web";
    case "bun-cli":
      return "cli-library";
    default:
      return "other";
  }
}

export const MAX_PROJECT_TAGS = 5;
export const MAX_PROJECT_TAG_LENGTH = 24;

export function normalizeProjectTag(raw: string): string {
  const normalized = raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/[^\p{L}\p{N}-]/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized;
}

export function normalizeProjectTags(raw: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const normalized = normalizeProjectTag(value);
    if (normalized.length === 0 || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

export const projectTagsSchema = z
  .array(z.string())
  .transform((raw) => normalizeProjectTags(raw))
  .superRefine((tags, ctx) => {
    if (tags.length > MAX_PROJECT_TAGS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `A project can have at most ${MAX_PROJECT_TAGS} tags`,
      });
    }
    tags.forEach((tag, index) => {
      if (tag.length > MAX_PROJECT_TAG_LENGTH) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index],
          message: `Tags must be at most ${MAX_PROJECT_TAG_LENGTH} characters after normalization`,
        });
      }
    });
  });
