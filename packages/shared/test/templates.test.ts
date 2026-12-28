import { describe, expect, it } from "vitest";
import {
  isProjectTemplateId,
  PROJECT_TEMPLATE_IDS,
  projectTemplateSummaries,
} from "../src/templates";

describe("project template metadata", () => {
  it("exposes the stable template ids in order", () => {
    expect(PROJECT_TEMPLATE_IDS).toEqual([
      "next-saas",
      "hono-api",
      "vite-spa",
      "astro-site",
      "fullstack-vite-hono",
      "fullstack-next-sqlite",
      "bun-cli",
    ]);
    expect(projectTemplateSummaries.map((summary) => summary.id)).toEqual(PROJECT_TEMPLATE_IDS);
  });

  it("has complete metadata with positive integer versions", () => {
    for (const summary of projectTemplateSummaries) {
      expect(summary.name.trim().length).toBeGreaterThan(0);
      expect(summary.description.trim().length).toBeGreaterThan(0);
      expect(summary.framework.trim().length).toBeGreaterThan(0);
      expect(summary.idea.trim().length).toBeGreaterThan(0);
      expect(Number.isInteger(summary.version)).toBe(true);
      expect(summary.version).toBeGreaterThan(0);
    }
  });

  it("narrows known template ids and rejects unknown values", () => {
    for (const id of PROJECT_TEMPLATE_IDS) {
      expect(isProjectTemplateId(id)).toBe(true);
    }
    expect(isProjectTemplateId("unknown-template")).toBe(false);
  });
});
