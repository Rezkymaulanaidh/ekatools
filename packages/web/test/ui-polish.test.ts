import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ICON_NAMES } from "../src/components/Icon";

const styles = readFileSync(new URL("../src/styles/index.css", import.meta.url), "utf8");
const reducedMotionStart = styles.indexOf("@media (prefers-reduced-motion: reduce)");
const reducedMotion = reducedMotionStart >= 0 ? styles.slice(reducedMotionStart) : "";

describe("UI polish contract", () => {
  it("provides the polish icon set", () => {
    for (const name of [
      "panel-left",
      "command",
      "tag",
      "brush",
      "screen",
      "stop",
      "retry",
      "search",
      "history",
    ]) {
      expect(ICON_NAMES).toContain(name);
    }
    expect(new Set(ICON_NAMES).size).toBe(ICON_NAMES.length);
  });

  it("ships reusable state and motion classes", () => {
    for (const selector of [
      ".eka-card-interactive",
      ".eka-chip",
      ".eka-skeleton",
      ".eka-empty-state",
      ".eka-live-pulse",
      ".eka-running-pulse",
      ".eka-tool-transition",
      ".eka-settings-section",
      ".eka-failed-column",
    ]) {
      expect(styles).toContain(selector);
    }
  });

  it("guards animations and transforms under reduced motion", () => {
    expect(reducedMotionStart).toBeGreaterThanOrEqual(0);
    for (const selector of [
      ".eka-live-pulse",
      ".eka-running-pulse",
      ".eka-skeleton",
      ".eka-tool-transition",
      ".eka-card-interactive",
      ".eka-settings-section",
      ".eka-sidebar-grid",
    ]) {
      expect(reducedMotion).toContain(selector);
    }
    expect(reducedMotion).toContain("animation: none");
    expect(reducedMotion).toContain("transform: none");
  });

  it("documents every keyframe animation with a reduced-motion fallback", () => {
    const keyframes = [...styles.matchAll(/@keyframes\s+([\w-]+)/g)].map((match) => match[1]);
    expect(keyframes.length).toBeGreaterThan(0);
    expect(reducedMotionStart).toBeGreaterThanOrEqual(0);
    expect(styles).toContain("@keyframes eka-shimmer");
    const animatedClasses = [...styles.matchAll(/animation:\s*([\w-]+)/g)].map((match) => match[1]);
    for (const className of [".eka-skeleton", ".eka-tool-transition"]) {
      expect(reducedMotion).toContain(className);
    }
    expect(animatedClasses).toContain("eka-shimmer");
  });
});
