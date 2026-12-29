export const SIDEBAR_COLLAPSED_STORAGE_KEY = "ekatools.sidebar.collapsed";

export interface SidebarStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): SidebarStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readSidebarCollapsed(
  storage: Pick<SidebarStorage, "getItem"> | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    const value = storage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
    return value === "1" || value === "true";
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(
  collapsed: boolean,
  storage: Pick<SidebarStorage, "setItem"> | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // Storage may be unavailable; the sidebar still toggles in memory.
  }
}
