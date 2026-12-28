export type ThemeMode = "light" | "dark";

export const THEME_STORAGE_KEY = "eka_theme";
export const DEFAULT_THEME: ThemeMode = "light";

export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ThemeRoot {
  dataset: Record<string, string | undefined>;
  style?: { colorScheme?: string };
}

function defaultStorage(): ThemeStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function defaultRoot(): ThemeRoot | null {
  return typeof document === "undefined"
    ? null
    : (document.documentElement as unknown as ThemeRoot);
}

export function resolveTheme(value: unknown): ThemeMode {
  return value === "dark" ? "dark" : DEFAULT_THEME;
}

export function getStoredTheme(storage: ThemeStorage | null = defaultStorage()): ThemeMode {
  if (!storage) return DEFAULT_THEME;
  try {
    return resolveTheme(storage.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME;
  }
}

export function setStoredTheme(
  theme: ThemeMode,
  storage: ThemeStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(THEME_STORAGE_KEY, resolveTheme(theme));
  } catch {
    // Storage may be unavailable in private browsing; the UI still switches in memory.
  }
}

export function applyTheme(
  theme: ThemeMode,
  root: ThemeRoot | null | undefined = undefined,
): ThemeMode {
  const resolved = resolveTheme(theme);
  const target = root === undefined ? defaultRoot() : root;
  if (target) {
    target.dataset.theme = resolved;
    if (target.style) target.style.colorScheme = resolved;
  }
  return resolved;
}

export function toggleTheme(theme: ThemeMode): ThemeMode {
  return resolveTheme(theme) === "dark" ? "light" : "dark";
}
