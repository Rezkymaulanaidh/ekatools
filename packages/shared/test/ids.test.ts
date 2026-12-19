import { describe, expect, it } from "vitest";
import { newId } from "../src/ids";

const CROCKFORD_ID = /^prj_[0-9A-HJKMNP-TV-Z]{26}$/;

describe("newId", () => {
  it("builds a prefixed 26-character Crockford Base32 ULID", () => {
    const id = newId("prj", 0, new Uint8Array(10));
    expect(id).toMatch(CROCKFORD_ID);
    expect(id).toBe("prj_00000000000000000000000000");
  });

  it("is deterministic for identical inputs", () => {
    const random = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(newId("tsk", 1_700_000_000_000, random)).toBe(newId("tsk", 1_700_000_000_000, random));
  });

  it("changes when random bytes change", () => {
    const a = newId("run", 42, new Uint8Array(10).fill(1));
    const b = newId("run", 42, new Uint8Array(10).fill(2));
    expect(a).not.toBe(b);
  });

  it("sorts monotonically by timestamp", () => {
    const random = new Uint8Array(10);
    const earlier = newId("evt", 1_000, random);
    const later = newId("evt", 2_000, random);
    expect(earlier < later).toBe(true);
  });

  it("supports every id prefix", () => {
    const prefixes = ["prj", "tsk", "run", "dpl", "art", "evt"] as const;
    for (const prefix of prefixes) {
      expect(newId(prefix, 5, new Uint8Array(10)).startsWith(`${prefix}_`)).toBe(true);
    }
  });
});
