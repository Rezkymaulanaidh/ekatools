import { describe, expect, it } from "vitest";
import {
  applyTheme,
  DEFAULT_THEME,
  getStoredTheme,
  resolveTheme,
  setStoredTheme,
  THEME_STORAGE_KEY,
  toggleTheme,
} from "../src/lib/theme";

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

describe("theme helpers", () => {
  it("defaults to light and resolves unknown values to light", () => {
    expect(DEFAULT_THEME).toBe("light");
    expect(resolveTheme(null)).toBe("light");
    expect(resolveTheme("system")).toBe("light");
    expect(resolveTheme("dark")).toBe("dark");
    expect(resolveTheme("light")).toBe("light");
  });

  it("reads and persists the theme preference", () => {
    const storage = memoryStorage();
    expect(getStoredTheme(storage)).toBe("light");
    setStoredTheme("dark", storage);
    expect(storage.data.get(THEME_STORAGE_KEY)).toBe("dark");
    expect(getStoredTheme(storage)).toBe("dark");
    setStoredTheme("light", storage);
    expect(getStoredTheme(storage)).toBe("light");
  });

  it("survives storage errors and missing storage", () => {
    expect(getStoredTheme(null)).toBe("light");
    expect(() => setStoredTheme("dark", null)).not.toThrow();
    const throwing = {
      getItem(): string | null {
        throw new Error("blocked");
      },
      setItem(): void {
        throw new Error("blocked");
      },
    };
    expect(getStoredTheme(throwing)).toBe("light");
    expect(() => setStoredTheme("dark", throwing)).not.toThrow();
  });

  it("toggles light and dark", () => {
    expect(toggleTheme("light")).toBe("dark");
    expect(toggleTheme("dark")).toBe("light");
    expect(toggleTheme("system" as never)).toBe("dark");
  });

  it("applies the theme to a document root safely", () => {
    const root: {
      dataset: Record<string, string | undefined>;
      style: { colorScheme?: string };
    } = { dataset: {}, style: {} };
    expect(applyTheme("dark", root)).toBe("dark");
    expect(root.dataset.theme).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
    expect(applyTheme("light", root)).toBe("light");
    expect(root.dataset.theme).toBe("light");
    expect(root.style.colorScheme).toBe("light");
    expect(applyTheme("dark", null)).toBe("dark");
  });
});
