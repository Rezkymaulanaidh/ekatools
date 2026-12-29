import { MAX_DESIGN_MD_BYTES } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import { designPreviewExcerpt, readImportedDesignFile } from "../src/lib/design-guide";
import { createProjectPayload } from "../src/lib/queries";

function fileLike(name: string, content: string) {
  return {
    name,
    size: new TextEncoder().encode(content).byteLength,
    text: async () => content,
  };
}

describe("design guide helpers", () => {
  it("accepts a non-empty Markdown file within the size limit", async () => {
    const result = await readImportedDesignFile(fileLike("brand.md", "# Brand\n\nCalm UI.\n"));
    expect(result).toEqual({ ok: true, content: "# Brand\n\nCalm UI.\n", name: "brand.md" });
    const markdown = await readImportedDesignFile(fileLike("guide.markdown", "# Guide\n"));
    expect(markdown.ok).toBe(true);
  });

  it("rejects wrong extensions, empty content, NUL bytes and oversized files", async () => {
    expect(await readImportedDesignFile(fileLike("design.txt", "# Hi\n"))).toMatchObject({
      ok: false,
    });
    expect(await readImportedDesignFile(fileLike("design.md", "   \n"))).toMatchObject({
      ok: false,
    });
    expect(await readImportedDesignFile(fileLike("design.md", "a\0b"))).toMatchObject({
      ok: false,
    });
    const oversized = "a".repeat(MAX_DESIGN_MD_BYTES + 1);
    expect(await readImportedDesignFile(fileLike("design.md", oversized))).toMatchObject({
      ok: false,
    });
  });

  it("truncates preview excerpts without splitting the output shape", () => {
    expect(designPreviewExcerpt("short text")).toBe("short text");
    const excerpt = designPreviewExcerpt("abcdefghij", 4);
    expect(excerpt.length).toBeLessThanOrEqual(4);
    expect("abcdefghij".startsWith(excerpt)).toBe(true);
  });

  it("includes design in the create payload only when selected", () => {
    expect(createProjectPayload({ name: "Demo", design: { template: "clean-product" } })).toEqual({
      name: "Demo",
      design: { template: "clean-product" },
    });
    expect(createProjectPayload({ name: "Demo", design: { content: "# Brand\n" } })).toEqual({
      name: "Demo",
      design: { content: "# Brand\n" },
    });
    expect(createProjectPayload({ name: "Demo" })).toEqual({ name: "Demo" });
  });
});
