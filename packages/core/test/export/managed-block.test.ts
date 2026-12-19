import { EkaError } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import { managedMarkers, upsertManagedBlock } from "../../src/export/managed-block";

const PLAN_START = "<!-- >>> ekatools:plan >>> -->";
const PLAN_END = "<!-- <<< ekatools:plan <<< -->";

describe("managedMarkers", () => {
  it("builds exact markers for an id", () => {
    expect(managedMarkers("plan")).toEqual({ start: PLAN_START, end: PLAN_END });
  });
});

describe("upsertManagedBlock", () => {
  it("appends a managed block into empty content", () => {
    const result = upsertManagedBlock("", "plan", "hello");
    expect(result).toBe(`${PLAN_START}\nhello\n${PLAN_END}\n`);
  });

  it("appends while preserving existing user text with separation", () => {
    const withoutNewline = upsertManagedBlock("# My notes", "plan", "body");
    expect(withoutNewline).toBe(`# My notes\n\n${PLAN_START}\nbody\n${PLAN_END}\n`);

    const withNewline = upsertManagedBlock("# My notes\n", "plan", "body");
    expect(withNewline).toBe(`# My notes\n\n${PLAN_START}\nbody\n${PLAN_END}\n`);
  });

  it("replaces content between markers only and is idempotent", () => {
    const existing = `prefix text\n${PLAN_START}\nold body\n${PLAN_END}\nsuffix text`;
    const once = upsertManagedBlock(existing, "plan", "new body");
    expect(once).toBe(`prefix text\n${PLAN_START}\nnew body\n${PLAN_END}\nsuffix text`);
    expect(upsertManagedBlock(once, "plan", "new body")).toBe(once);
  });

  it("preserves text before and after the managed block", () => {
    const existing = `before\n${PLAN_START}\nold\n${PLAN_END}\nafter`;
    const result = upsertManagedBlock(existing, "plan", "updated");
    expect(result.startsWith("before\n")).toBe(true);
    expect(result.endsWith("\nafter")).toBe(true);
    expect(result).toContain("updated");
    expect(result).not.toContain("old");
  });

  it("throws VALIDATION_ERROR for unbalanced markers", () => {
    for (const existing of [
      `text\n${PLAN_START}\nbody`,
      `body\n${PLAN_END}\ntext`,
      `${PLAN_END}\nbody\n${PLAN_START}`,
    ]) {
      let caught: unknown;
      try {
        upsertManagedBlock(existing, "plan", "body");
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(EkaError);
      expect((caught as EkaError).code).toBe("VALIDATION_ERROR");
    }
  });
});
