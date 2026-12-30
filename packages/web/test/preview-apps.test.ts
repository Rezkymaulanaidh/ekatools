import type { PreviewApp } from "@ekatools/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PreviewAppSelector } from "../src/components/PreviewAppSelector";
import { previewStartPayload } from "../src/lib/preview-apps";

const APPS: PreviewApp[] = [
  {
    id: "web",
    label: "Web app",
    dir: "apps/web",
    framework: "vite",
    command: ["bun", "run", "dev"],
    defaultPort: 5173,
  },
  {
    id: "api",
    label: "API",
    dir: "packages/api",
    framework: "hono",
    command: ["bun", "run", "dev"],
    defaultPort: 3000,
  },
];

describe("previewStartPayload", () => {
  it("includes appId only when an app is selected", () => {
    expect(previewStartPayload("web")).toEqual({ appId: "web", installFirst: false });
    expect(previewStartPayload(undefined)).toEqual({ installFirst: false });
    expect(previewStartPayload("")).toEqual({ installFirst: false });
  });
});

describe("PreviewAppSelector", () => {
  it("renders a selector with labels and option values for multiple apps", () => {
    const html = renderToStaticMarkup(
      createElement(PreviewAppSelector, {
        apps: APPS,
        selectedAppId: "web",
        onSelect: () => {},
      }),
    );
    expect(html).toContain('<select id="preview-app-select"');
    expect(html).toContain('value="web"');
    expect(html).toContain('value="api"');
    expect(html).toContain("Web app (apps/web)");
    expect(html).toContain("API (packages/api)");
    expect(html).not.toContain("Choose a preview app before starting.");
  });

  it("renders a single app label without a select element", () => {
    const html = renderToStaticMarkup(
      createElement(PreviewAppSelector, { apps: [APPS[0] as PreviewApp], selectedAppId: "web" }),
    );
    expect(html).toContain("Preview app");
    expect(html).toContain("Web app");
    expect(html).toContain("apps/web · vite");
    expect(html).not.toContain("<select");
  });

  it("shows a required-selection alert when multiple apps have no selection", () => {
    const html = renderToStaticMarkup(
      createElement(PreviewAppSelector, { apps: APPS, selectedAppId: "" }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Choose a preview app before starting.");
  });

  it("renders loading and error states", () => {
    const loading = renderToStaticMarkup(
      createElement(PreviewAppSelector, { apps: [], loading: true }),
    );
    expect(loading).toContain("Detecting preview apps");
    const error = renderToStaticMarkup(
      createElement(PreviewAppSelector, { apps: [], error: "Could not detect apps" }),
    );
    expect(error).toContain("Could not detect apps");
  });
});
