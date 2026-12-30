import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MermaidDiagram } from "../src/components/MermaidDiagram";
import { moduleMapSummary } from "../src/lib/insights";
import {
  copyMermaid,
  downloadPng,
  downloadSvg,
  extractSvgDimensions,
  pngDimensions,
} from "../src/lib/mermaid-export";
import { ModuleMapPanel } from "../src/routes/InsightsView";

const SAMPLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200"></svg>';

describe("MermaidDiagram toolbar", () => {
  it("renders export controls disabled before the diagram is ready", () => {
    const html = renderToStaticMarkup(
      createElement(MermaidDiagram, { code: "graph TD; A-->B", title: "Module map" }),
    );
    expect(html).toContain('aria-label="Module map"');
    expect(html).toContain("Copy Mermaid");
    expect(html).toContain("Download SVG");
    expect(html).toContain("Download PNG");
    expect(html).toContain("Expand");
    const copyButton = html.match(/<button[^>]*>Copy Mermaid<\/button>/)?.[0] ?? "";
    expect(copyButton).toContain("disabled");
  });

  it("defaults the title to Task dependency graph", () => {
    const html = renderToStaticMarkup(createElement(MermaidDiagram, { code: "graph TD; A-->B" }));
    expect(html).toContain('aria-label="Task dependency graph"');
  });
});

describe("moduleMapSummary", () => {
  it("reports counts and a visible warning when truncated", () => {
    expect(moduleMapSummary({ nodeCount: 120, edgeCount: 80, truncated: true })).toEqual({
      subtitle: "120 nodes · 80 edges",
      warning: "Showing the first files and packages only.",
    });
    expect(moduleMapSummary({ nodeCount: 12, edgeCount: 4, truncated: false })).toEqual({
      subtitle: "12 nodes · 4 edges",
      warning: null,
    });
    expect(moduleMapSummary(undefined)).toEqual({ subtitle: "Imports", warning: null });
  });
});

describe("ModuleMapPanel", () => {
  it("shows counts and the truncation warning when the graph is truncated", () => {
    const html = renderToStaticMarkup(
      createElement(ModuleMapPanel, {
        module: {
          mermaid: "graph TD; A-->B",
          nodeCount: 120,
          edgeCount: 80,
          truncated: true,
        },
      }),
    );
    expect(html).toContain("120 nodes · 80 edges");
    expect(html).toContain("Showing the first files and packages only.");
    expect(html).toContain('aria-label="Module map"');
  });
});

describe("mermaid export helpers", () => {
  it("copies Mermaid source through the provided clipboard", async () => {
    const writes: string[] = [];
    await expect(
      copyMermaid("graph TD; A-->B", {
        writeText: async (text) => {
          writes.push(text);
        },
      }),
    ).resolves.toBe(true);
    expect(writes).toEqual(["graph TD; A-->B"]);
    await expect(
      copyMermaid("graph", {
        writeText: async () => {
          throw new Error("denied");
        },
      }),
    ).resolves.toBe(false);
    await expect(copyMermaid("graph", null)).resolves.toBe(false);
  });

  it("downloads SVG through an injected URL and anchor hooks", async () => {
    const downloads: Array<{ href: string; filename: string }> = [];
    const revoked: string[] = [];
    const captured: { blob: Blob | null } = { blob: null };
    await downloadSvg(SAMPLE_SVG, "diagram.svg", {
      createObjectURL: (blob) => {
        captured.blob = blob;
        return "blob:svg";
      },
      revokeObjectURL: (url) => revoked.push(url),
      triggerDownload: (href, filename) => downloads.push({ href, filename }),
    });
    expect(captured.blob?.type).toContain("image/svg+xml");
    expect(downloads).toEqual([{ href: "blob:svg", filename: "diagram.svg" }]);
    expect(revoked).toEqual(["blob:svg"]);
  });

  it("extracts size and scales PNG export by two", async () => {
    expect(extractSvgDimensions(SAMPLE_SVG)).toEqual({ width: 300, height: 200 });
    expect(pngDimensions(300, 200)).toEqual({ width: 600, height: 400 });

    const events: string[] = [];
    const drawCalls: number[][] = [];
    const downloads: Array<{ href: string; filename: string }> = [];
    const images: Array<{ width: number; height: number }> = [];
    await downloadPng(SAMPLE_SVG, "diagram.png", {
      loadImage: async () => ({ width: 300, height: 200 }),
      createCanvas: (width, height) => {
        events.push(`canvas:${width}x${height}`);
        return {
          width,
          height,
          getContext: () => ({
            drawImage: (image, dx, dy, dw, dh) => {
              images.push(image);
              drawCalls.push([dx, dy, dw, dh]);
            },
          }),
          toBlob: (callback, type) => {
            events.push(`blob:${type}`);
            callback(new Blob(["png"], { type: "image/png" }));
          },
        };
      },
      createObjectURL: () => "blob:png",
      revokeObjectURL: (url) => events.push(`revoke:${url}`),
      triggerDownload: (href, filename) => downloads.push({ href, filename }),
    });
    expect(events).toEqual(["canvas:600x400", "blob:image/png", "revoke:blob:png"]);
    expect(images).toEqual([{ width: 300, height: 200 }]);
    expect(drawCalls).toEqual([[0, 0, 600, 400]]);
    expect(downloads).toEqual([{ href: "blob:png", filename: "diagram.png" }]);
  });
});
