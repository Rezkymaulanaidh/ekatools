import { describe, expect, it } from "vitest";
import {
  editFileSchema,
  finishInputSchema,
  listDirSchema,
  parseToolCall,
  readFileSchema,
  runCommandSchema,
  runTestsSchema,
  searchSchema,
  toolCallSchema,
  toolNames,
  toolSchemas,
  writeFileSchema,
} from "../src/schemas/tools";

function parseToolCallSafe(raw: unknown): { success: boolean } {
  try {
    parseToolCall(raw);
    return { success: true };
  } catch {
    return { success: false };
  }
}

describe("tool input schemas", () => {
  it("accepts a valid read_file input with optional line range", () => {
    expect(readFileSchema.parse({ path: "src/index.ts" })).toEqual({ path: "src/index.ts" });
    expect(readFileSchema.parse({ path: "a.txt", startLine: 1, endLine: 10 })).toEqual({
      path: "a.txt",
      startLine: 1,
      endLine: 10,
    });
  });

  it("rejects read_file with endLine before startLine", () => {
    expect(readFileSchema.safeParse({ path: "a.txt", startLine: 10, endLine: 2 }).success).toBe(
      false,
    );
  });

  it("applies list_dir defaults and enforces depth bounds", () => {
    expect(listDirSchema.parse({})).toEqual({ path: ".", depth: 2 });
    expect(listDirSchema.parse({ path: "src", depth: 4 }).depth).toBe(4);
    expect(listDirSchema.safeParse({ depth: 5 }).success).toBe(false);
    expect(listDirSchema.safeParse({ depth: 0 }).success).toBe(false);
  });

  it("caps search maxResults at 100 and requires a pattern", () => {
    expect(searchSchema.parse({ pattern: "foo" })).toEqual({ pattern: "foo", maxResults: 50 });
    expect(searchSchema.safeParse({ pattern: "foo", maxResults: 101 }).success).toBe(false);
    expect(searchSchema.safeParse({ pattern: "" }).success).toBe(false);
    expect(searchSchema.safeParse({}).success).toBe(false);
  });

  it("caps write_file content at 1MB", () => {
    expect(writeFileSchema.safeParse({ path: "a.txt", content: "hi" }).success).toBe(true);
    expect(
      writeFileSchema.safeParse({ path: "a.txt", content: "x".repeat(1_000_001) }).success,
    ).toBe(false);
  });

  it("requires non-empty old string for edit_file and caps sizes", () => {
    expect(editFileSchema.safeParse({ path: "a.txt", old: "a", new: "b" }).success).toBe(true);
    expect(editFileSchema.safeParse({ path: "a.txt", old: "", new: "b" }).success).toBe(false);
    expect(
      editFileSchema.safeParse({ path: "a.txt", old: "x".repeat(200_001), new: "b" }).success,
    ).toBe(false);
  });

  it("caps run_command timeout at 300 seconds", () => {
    expect(runCommandSchema.parse({ command: "bun test" })).toEqual({
      command: "bun test",
      timeout: 120,
    });
    expect(runCommandSchema.safeParse({ command: "bun test", timeout: 301 }).success).toBe(false);
    expect(runCommandSchema.safeParse({ command: "bun test", timeout: 0 }).success).toBe(false);
    expect(runCommandSchema.safeParse({ command: "" }).success).toBe(false);
  });

  it("validates run_tests filter and finish payload", () => {
    expect(runTestsSchema.parse({})).toEqual({});
    expect(runTestsSchema.parse({ filter: "agent" })).toEqual({ filter: "agent" });
    expect(finishInputSchema.parse({ summary: "done", testsRun: true, risks: [] })).toEqual({
      summary: "done",
      testsRun: true,
      risks: [],
    });
    expect(finishInputSchema.safeParse({ summary: "", testsRun: true }).success).toBe(false);
    expect(
      finishInputSchema.safeParse({ summary: "s", testsRun: true, risks: ["x".repeat(501)] })
        .success,
    ).toBe(false);
  });

  it("rejects unknown fields on every tool schema (strict)", () => {
    for (const schema of Object.values(toolSchemas)) {
      const result = schema.safeParse({ notAField: true });
      expect(result.success).toBe(false);
    }
  });

  it("rejects unsafe paths in file tools", () => {
    for (const bad of ["../outside", "/etc/passwd", "a\0b", "a\\b", "..", ""]) {
      expect(readFileSchema.safeParse({ path: bad }).success).toBe(false);
      expect(writeFileSchema.safeParse({ path: bad, content: "x" }).success).toBe(false);
    }
  });

  it("exposes exactly the nine tool names", () => {
    expect([...toolNames].sort()).toEqual(
      [
        "edit_file",
        "finish",
        "git_status",
        "list_dir",
        "read_file",
        "run_command",
        "run_tests",
        "search",
        "write_file",
      ].sort(),
    );
  });
});

describe("toolCallSchema and parseToolCall", () => {
  it("validates name and input together", () => {
    const result = toolCallSchema.parse({ name: "read_file", input: { path: "a.txt" } });
    expect(result).toEqual({ name: "read_file", input: { path: "a.txt" } });
  });

  it("rejects unknown tools and mismatched inputs", () => {
    expect(toolCallSchema.safeParse({ name: "http_request", input: {} }).success).toBe(false);
    expect(parseToolCallSafe({ name: "read_file", input: {} }).success).toBe(false);
    expect(parseToolCallSafe({ name: "read_file" }).success).toBe(false);
  });

  it("parseToolCall round-trips valid calls and throws EkaError otherwise", () => {
    expect(
      parseToolCall({ name: "finish", input: { summary: "s", testsRun: false, risks: [] } }),
    ).toEqual({
      name: "finish",
      input: { summary: "s", testsRun: false, risks: [] },
    });
    expect(() => parseToolCall({ name: "nope" })).toThrowError(/Unknown tool|Invalid tool call/);
    expect(() => parseToolCall("junk")).toThrowError(/VALIDATION_ERROR|Invalid tool call/);
    expect(() => parseToolCall({ name: "read_file", input: { path: "/etc/passwd" } })).toThrow();
  });

  it("parseToolCall errors carry the VALIDATION_ERROR code", () => {
    try {
      parseToolCall({ name: "read_file", input: {} });
      throw new Error("should have thrown");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("VALIDATION_ERROR");
    }
  });
});
