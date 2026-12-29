import { describe, expect, it } from "vitest";
import {
  addProjectTag,
  removeProjectTag,
  resolveCategoryForTemplate,
  toggleProjectTagFilter,
} from "../src/lib/project-organization";

describe("project organization UI helpers", () => {
  it("derives the category from the template until the user chooses one", () => {
    expect(resolveCategoryForTemplate("hono-api", null)).toBe("backend-api");
    expect(resolveCategoryForTemplate("vite-spa", null)).toBe("frontend-web");
    expect(resolveCategoryForTemplate("", null)).toBe("other");
    expect(resolveCategoryForTemplate("hono-api", "ai-data")).toBe("ai-data");
    expect(resolveCategoryForTemplate("", "game-graphics")).toBe("game-graphics");
  });

  it("toggles the active tag filter on and off", () => {
    expect(toggleProjectTagFilter(null, "typescript")).toBe("typescript");
    expect(toggleProjectTagFilter("typescript", "typescript")).toBeNull();
    expect(toggleProjectTagFilter("typescript", "landing")).toBe("landing");
  });

  it("validates and emits normalized tags without exceeding limits", () => {
    expect(addProjectTag(" #My_Tag ", [])).toEqual({ ok: true, tags: ["my-tag"] });
    expect(addProjectTag("my-tag", ["my-tag"])).toEqual({
      ok: false,
      error: 'Tag "my-tag" is already added.',
    });
    expect(addProjectTag("!!!", [])).toEqual({
      ok: false,
      error: "Enter a tag using letters or numbers.",
    });
    expect(addProjectTag("a".repeat(25), [])).toEqual({
      ok: false,
      error: "Tags must be at most 24 characters after normalization.",
    });
    expect(addProjectTag("fifth", ["a", "b", "c", "d", "e"])).toEqual({
      ok: false,
      error: "A project can have at most 5 tags.",
    });
    expect(removeProjectTag(["a", "b", "c"], "b")).toEqual(["a", "c"]);
  });
});
