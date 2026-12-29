import { describe, expect, it } from "vitest";
import {
  readSidebarCollapsed,
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  writeSidebarCollapsed,
} from "../src/lib/sidebar";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
  };
}

describe("sidebar collapsed preference", () => {
  it("defaults to expanded and reads persisted collapsed values", () => {
    expect(SIDEBAR_COLLAPSED_STORAGE_KEY).toBe("ekatools.sidebar.collapsed");
    const storage = memoryStorage();
    expect(readSidebarCollapsed(storage)).toBe(false);
    writeSidebarCollapsed(true, storage);
    expect(storage.data.get(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe("1");
    expect(readSidebarCollapsed(storage)).toBe(true);
    writeSidebarCollapsed(false, storage);
    expect(storage.data.get(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe("0");
    expect(readSidebarCollapsed(storage)).toBe(false);
    expect(readSidebarCollapsed(memoryStorage({ [SIDEBAR_COLLAPSED_STORAGE_KEY]: "true" }))).toBe(
      true,
    );
  });

  it("treats corrupted or unknown values as expanded", () => {
    for (const value of ["", "false", "2", "expanded", "yes-columns"]) {
      expect(readSidebarCollapsed(memoryStorage({ [SIDEBAR_COLLAPSED_STORAGE_KEY]: value }))).toBe(
        false,
      );
    }
  });

  it("survives missing or throwing storage environments", () => {
    expect(readSidebarCollapsed(null)).toBe(false);
    expect(() => writeSidebarCollapsed(true, null)).not.toThrow();
    const throwing = {
      getItem(): string | null {
        throw new Error("blocked");
      },
      setItem(): void {
        throw new Error("blocked");
      },
    };
    expect(readSidebarCollapsed(throwing)).toBe(false);
    expect(() => writeSidebarCollapsed(true, throwing)).not.toThrow();
  });
});
