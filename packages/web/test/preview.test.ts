import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PreviewFrame } from "../src/components/PreviewFrame";
import {
  type ConsoleEntry,
  DEVICE_PRESETS,
  groupConsoleErrors,
  parseConsoleText,
  previewStatusStyle,
} from "../src/lib/preview";

function entry(text: string, id = 1): ConsoleEntry {
  return { id, text, at: "2026-12-22T10:00:00Z" };
}

describe("DEVICE_PRESETS", () => {
  it("provides mobile, tablet and desktop presets", () => {
    expect(DEVICE_PRESETS.map((preset) => preset.id)).toEqual(["mobile", "tablet", "desktop"]);
  });

  it("defines concrete widths for mobile and tablet", () => {
    expect(DEVICE_PRESETS[0]?.width).toBe(390);
    expect(DEVICE_PRESETS[1]?.width).toBe(768);
    expect(DEVICE_PRESETS[2]?.width).toBeNull();
  });
});

describe("previewStatusStyle", () => {
  it("maps ready to ok", () => {
    expect(previewStatusStyle("ready")).toBe(
      "border-status-ok-border bg-status-ok-bg text-status-ok-text",
    );
  });

  it("maps crashed and stopped to danger", () => {
    expect(previewStatusStyle("crashed")).toBe(
      "border-status-danger-border bg-status-danger-bg text-status-danger-text",
    );
    expect(previewStatusStyle("stopped")).toBe(
      "border-status-danger-border bg-status-danger-bg text-status-danger-text",
    );
  });

  it("maps starting and stopping to warn", () => {
    expect(previewStatusStyle("starting")).toBe(
      "border-status-warn-border bg-status-warn-bg text-status-warn-text",
    );
    expect(previewStatusStyle("stopping")).toBe(
      "border-status-warn-border bg-status-warn-bg text-status-warn-text",
    );
  });

  it("falls back to info for unknown statuses", () => {
    expect(previewStatusStyle("something-else")).toBe(
      "border-status-info-border bg-status-info-bg text-status-info-text",
    );
  });
});

describe("parseConsoleText", () => {
  it("extracts a bare file:line reference", () => {
    expect(parseConsoleText("Uncaught TypeError: x is not a function (LineItems.tsx:42)")).toBe(
      "LineItems.tsx:42",
    );
  });

  it("extracts a path with line and column", () => {
    expect(parseConsoleText("Error: boom at src/lib/cart.ts:12:5")).toBe("src/lib/cart.ts:12:5");
  });

  it("ignores line numbers without a file name", () => {
    expect(parseConsoleText("Error at line 42 of nowhere")).toBeNull();
  });

  it("returns null when no reference exists", () => {
    expect(parseConsoleText("Something went wrong")).toBeNull();
  });
});

describe("PreviewFrame", () => {
  it("sandboxes the preview iframe without same-origin access and strips referrers", () => {
    const markup = renderToStaticMarkup(
      createElement(PreviewFrame, {
        preview: {
          id: "pv_T-1_test",
          taskId: "T-1",
          port: 5173,
          url: "http://127.0.0.1:5173",
          status: "ready",
          framework: "vite",
          startedAt: "2026-12-22T10:00:00Z",
          lastActivityAt: "2026-12-22T10:00:05Z",
        },
        consoleEntries: [],
        onStop: () => undefined,
        onRestart: () => undefined,
        stopPending: false,
        restartPending: false,
        onOpenConsole: () => undefined,
      }),
    );
    expect(markup).toContain('sandbox="allow-scripts allow-forms"');
    expect(markup).not.toContain("allow-same-origin");
    expect(markup.toLowerCase()).toContain('referrerpolicy="no-referrer"');
  });
});

describe("groupConsoleErrors", () => {
  it("groups entries by their parsed file", () => {
    const groups = groupConsoleErrors([
      entry("boom in (App.tsx:10)", 1),
      entry("another in (App.tsx:10)", 2),
      entry("boom in (LineItems.tsx:42)", 3),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.file).toBe("App.tsx:10");
    expect(groups[0]?.entries.map((e) => e.id)).toEqual([1, 2]);
    expect(groups[1]?.file).toBe("LineItems.tsx:42");
  });

  it("keeps duplicate entries grouped", () => {
    const groups = groupConsoleErrors([
      entry("Uncaught Error: x (a.ts:1)", 1),
      entry("Uncaught Error: x (a.ts:1)", 2),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.entries).toHaveLength(2);
  });

  it("puts unattributed entries in a null-file group", () => {
    const groups = groupConsoleErrors([entry("(a.ts:1) fine", 1), entry("no reference here", 2)]);
    expect(groups).toHaveLength(2);
    expect(groups[1]?.file).toBeNull();
    expect(groups[1]?.entries.map((e) => e.id)).toEqual([2]);
  });

  it("returns an empty list for no entries", () => {
    expect(groupConsoleErrors([])).toEqual([]);
  });
});
