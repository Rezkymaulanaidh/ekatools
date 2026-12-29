import { describe, expect, it } from "vitest";
import {
  defaultProjectCategoryForTemplate,
  isProjectCategory,
  MAX_PROJECT_TAG_LENGTH,
  MAX_PROJECT_TAGS,
  normalizeProjectTag,
  normalizeProjectTags,
  PROJECT_CATEGORIES,
  PROJECT_CATEGORY_IDS,
  projectCategoryLabel,
  projectTagsSchema,
} from "../src/project-categories";

describe("project categories", () => {
  it("exposes the fixed catalog in order with labels", () => {
    expect(PROJECT_CATEGORY_IDS).toEqual([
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
    ]);
    expect(PROJECT_CATEGORIES.map((category) => category.label)).toEqual([
      "Fullstack Web",
      "Frontend / Web",
      "Backend / API",
      "Mobile App",
      "Desktop App",
      "CLI / Library",
      "AI / Data",
      "Automation / Bot",
      "Browser Extension",
      "Game / Graphics",
      "Other",
    ]);
    expect(projectCategoryLabel("backend-api")).toBe("Backend / API");
    expect(isProjectCategory("other")).toBe(true);
    expect(isProjectCategory("unknown")).toBe(false);
  });

  it("maps templates to default categories", () => {
    expect(defaultProjectCategoryForTemplate("next-saas")).toBe("fullstack-web");
    expect(defaultProjectCategoryForTemplate("fullstack-vite-hono")).toBe("fullstack-web");
    expect(defaultProjectCategoryForTemplate("fullstack-next-sqlite")).toBe("fullstack-web");
    expect(defaultProjectCategoryForTemplate("hono-api")).toBe("backend-api");
    expect(defaultProjectCategoryForTemplate("vite-spa")).toBe("frontend-web");
    expect(defaultProjectCategoryForTemplate("astro-site")).toBe("frontend-web");
    expect(defaultProjectCategoryForTemplate("bun-cli")).toBe("cli-library");
    expect(defaultProjectCategoryForTemplate(undefined)).toBe("other");
    expect(defaultProjectCategoryForTemplate(null)).toBe("other");
  });
});

describe("project tags", () => {
  it("normalizes tags per the rules", () => {
    expect(normalizeProjectTag("  #My_Tag  ")).toBe("my-tag");
    expect(normalizeProjectTag("foo  bar")).toBe("foo-bar");
    expect(normalizeProjectTag("a--b__c")).toBe("a-b-c");
    expect(normalizeProjectTag("Café")).toBe("café");
    expect(normalizeProjectTag("##tag")).toBe("tag");
    expect(normalizeProjectTag("  ###  ")).toBe("");
    expect(normalizeProjectTag("a!b?c")).toBe("abc");
  });

  it("drops empties and deduplicates preserving first-seen order", () => {
    expect(normalizeProjectTags(["#A", "a", "b", "  ", "B"])).toEqual(["a", "b"]);
  });

  it("validates count and length after normalization", () => {
    expect(projectTagsSchema.parse([" #A ", "a"])).toEqual(["a"]);
    expect(projectTagsSchema.safeParse(["a", "b", "c", "d", "e"]).success).toBe(true);
    const tooMany = projectTagsSchema.safeParse(["a", "b", "c", "d", "e", "f"]);
    expect(tooMany.success).toBe(false);
    if (!tooMany.success) {
      expect(tooMany.error.issues[0]?.message).toContain(String(MAX_PROJECT_TAGS));
    }
    const longTag = "x".repeat(MAX_PROJECT_TAG_LENGTH + 1);
    const tooLong = projectTagsSchema.safeParse([longTag]);
    expect(tooLong.success).toBe(false);
    if (!tooLong.success) {
      expect(tooLong.error.issues[0]?.message).toContain(String(MAX_PROJECT_TAG_LENGTH));
    }
  });
});
