import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_DESIGN_MD_BYTES } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertDesignFileAbsent,
  DESIGN_FILE_NAME,
  loadDesignGuideForPrompt,
  readDesignFile,
  removeDesignFile,
  resolveDesignContent,
  writeDesignFile,
} from "../src/design/design-md";
import { makeTempDir, removeDir } from "./helpers";

const dirs: string[] = [];

function tempProject(): { root: string; target: string } {
  const base = makeTempDir("ekatools-design-");
  dirs.push(base);
  const root = join(base, "project");
  mkdirSync(root, { recursive: true });
  return { root, target: join(base, "target.md") };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("DESIGN.md file helpers", () => {
  it("reports missing files and no-op deletes", () => {
    const { root } = tempProject();
    expect(readDesignFile(root)).toEqual({
      exists: false,
      content: null,
      truncated: false,
      maxBytes: MAX_DESIGN_MD_BYTES,
    });
    expect(removeDesignFile(root)).toEqual({ removed: false });
  });

  it("writes a template and reads the exact template content back", () => {
    const { root } = tempProject();
    const written = writeDesignFile(root, { template: "clean-product" });
    expect(written.exists).toBe(true);
    expect(written.truncated).toBe(false);
    expect(written.content).toContain("#");
    expect(readFileSync(join(root, DESIGN_FILE_NAME), "utf8")).toBe(written.content);
    expect(removeDesignFile(root)).toEqual({ removed: true });
    expect(existsSync(join(root, DESIGN_FILE_NAME))).toBe(false);
  });

  it("preserves imported content verbatim including CRLF line endings", () => {
    const { root } = tempProject();
    const content = "# Guide\r\n\r\nUse warm neutrals.\r\n";
    const result = writeDesignFile(root, { content });
    expect(result.content).toBe(content);
    expect(readFileSync(join(root, DESIGN_FILE_NAME), "utf8")).toBe(content);
  });

  it("rejects overwriting when allowOverwrite is false", () => {
    const { root } = tempProject();
    writeDesignFile(root, { content: "# First\n" });
    expect(() =>
      writeDesignFile(root, { content: "# Second\n" }, { allowOverwrite: false }),
    ).toThrow(/already exists/);
    expect(readDesignFile(root).content).toBe("# First\n");
  });

  it("accepts exactly 64 KiB and rejects 64 KiB + 1 byte, NUL, and blank content", () => {
    const { root } = tempProject();
    const exact = "a".repeat(MAX_DESIGN_MD_BYTES);
    expect(writeDesignFile(root, { content: exact }).content).toBe(exact);
    expect(() => resolveDesignContent({ content: `${exact}a` })).toThrow(/at most 65536 bytes/);
    expect(() => resolveDesignContent({ content: "a\0b" })).toThrow(/NUL/);
    expect(() => resolveDesignContent({ content: "   \n\t" })).toThrow(/empty/);
  });

  it("rejects symbolic links for read, write, delete, and absent checks without touching the target", () => {
    const { root, target } = tempProject();
    writeFileSync(target, "# Target\n", "utf8");
    symlinkSync(target, join(root, DESIGN_FILE_NAME));
    expect(() => readDesignFile(root)).toThrow(/symbolic links/);
    expect(() => writeDesignFile(root, { content: "# Overwrite\n" })).toThrow(/symbolic links/);
    expect(() => removeDesignFile(root)).toThrow(/symbolic links/);
    expect(() => assertDesignFileAbsent(root)).toThrow(/already exists/);
    expect(readFileSync(target, "utf8")).toBe("# Target\n");
  });

  it("rejects a directory named DESIGN.md", () => {
    const { root } = tempProject();
    mkdirSync(join(root, DESIGN_FILE_NAME));
    expect(() => readDesignFile(root)).toThrow(/not a directory|regular file/i);
    expect(() => removeDesignFile(root)).toThrow(/regular file/i);
  });

  it("truncates oversized manually placed files and caps prompt loading", () => {
    const { root } = tempProject();
    writeFileSync(join(root, DESIGN_FILE_NAME), "b".repeat(70 * 1024), "utf8");
    const read = readDesignFile(root);
    expect(read.truncated).toBe(true);
    expect(read.content?.length).toBe(MAX_DESIGN_MD_BYTES);
    const loaded = loadDesignGuideForPrompt(root);
    expect(loaded?.truncated).toBe(true);
    expect(loaded?.content.length).toBe(MAX_DESIGN_MD_BYTES);
  });

  it("redacts known secrets when loading a guide for prompts", () => {
    const { root } = tempProject();
    writeDesignFile(root, { content: "# Guide\ntoken: super-secret-value\n" });
    const loaded = loadDesignGuideForPrompt(root, ["super-secret-value"]);
    expect(loaded?.content).toContain("[redacted]");
    expect(loaded?.content).not.toContain("super-secret-value");
  });
});
