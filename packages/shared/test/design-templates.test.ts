import { describe, expect, it } from "vitest";
import {
  DESIGN_TEMPLATE_IDS,
  DESIGN_TEMPLATES,
  deleteDesignResponseSchema,
  designFileResponseSchema,
  designInputSchema,
  getDesignTemplate,
  isDesignTemplateId,
  MAX_DESIGN_MD_BYTES,
} from "../src";

describe("design templates", () => {
  it("provides four built-in templates with complete guidance sections", () => {
    expect(DESIGN_TEMPLATE_IDS).toEqual([
      "clean-product",
      "editorial-warm",
      "dev-tool-dense",
      "bold-launch",
    ]);
    expect(DESIGN_TEMPLATES).toHaveLength(4);
    for (const id of DESIGN_TEMPLATE_IDS) {
      expect(isDesignTemplateId(id)).toBe(true);
      const template = getDesignTemplate(id);
      expect(template.name.length).toBeGreaterThan(0);
      expect(template.description.length).toBeGreaterThan(0);
      for (const heading of [
        "Visual principles",
        "Design tokens",
        "Typography",
        "Layout and spacing",
        "Components",
        "Motion",
        "Accessibility",
        "Voice and rules",
        "Stack adaptation",
      ]) {
        expect(template.content).toContain(`## ${heading}`);
      }
      expect(template.content).toMatch(/prefers-reduced-motion/i);
      expect(template.content).toMatch(/contrast/i);
      expect(template.content).toMatch(/system/i);
      expect(template.content).toContain("--color-bg");
    }
    expect(isDesignTemplateId("unknown")).toBe(false);
  });

  it("validates design input as exactly one of template or content", () => {
    expect(designInputSchema.safeParse({ template: "clean-product" }).success).toBe(true);
    expect(designInputSchema.safeParse({ content: "# Custom\n" }).success).toBe(true);
    expect(designInputSchema.safeParse({ template: "clean-product", content: "x" }).success).toBe(
      false,
    );
    expect(designInputSchema.safeParse({}).success).toBe(false);
    expect(designInputSchema.safeParse({ template: "unknown" }).success).toBe(false);
    expect(designInputSchema.safeParse({ content: "x", extra: true }).success).toBe(false);
  });

  it("matches the design API response shapes", () => {
    expect(MAX_DESIGN_MD_BYTES).toBe(65_536);
    expect(
      designFileResponseSchema.safeParse({
        exists: false,
        content: null,
        truncated: false,
        maxBytes: MAX_DESIGN_MD_BYTES,
      }).success,
    ).toBe(true);
    expect(deleteDesignResponseSchema.safeParse({ removed: true }).success).toBe(true);
    expect(deleteDesignResponseSchema.safeParse({ removed: "yes" }).success).toBe(false);
  });
});
