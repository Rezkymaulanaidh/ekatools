import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WebAccessSection } from "../src/components/settings/WebAccessSection";
import { networkBadge } from "../src/lib/network";

const PRIVATE_NETWORK = {
  host: "192.168.1.20",
  mode: "private" as const,
  port: 4321,
  urls: [{ url: "http://192.168.1.20:4321", kind: "private" as const }],
};

const LOOPBACK_NETWORK = {
  host: "127.0.0.1",
  mode: "loopback" as const,
  port: 4321,
  urls: [{ url: "http://127.0.0.1:4321", kind: "local" as const }],
};

describe("networkBadge", () => {
  it("describes loopback and private network modes", () => {
    expect(networkBadge(LOOPBACK_NETWORK)).toMatchObject({
      label: "Loopback · 127.0.0.1",
      privateNetwork: false,
    });
    const privateBadge = networkBadge(PRIVATE_NETWORK);
    expect(privateBadge.label).toBe("Private network · 192.168.1.20");
    expect(privateBadge.title).toContain("trusted Wi-Fi");
    expect(privateBadge.privateNetwork).toBe(true);
  });

  it("falls back to loopback while loading", () => {
    expect(networkBadge(undefined).label).toBe("Loopback · 127.0.0.1");
  });
});

describe("WebAccessSection", () => {
  it("shows read-only loopback status and restart instructions without token input", () => {
    const html = renderToStaticMarkup(
      createElement(WebAccessSection, { network: LOOPBACK_NETWORK }),
    );
    expect(html).toContain('id="web-access"');
    expect(html).toContain("Web access");
    expect(html).toContain("Loopback · 127.0.0.1");
    expect(html).toContain("http://127.0.0.1:4321");
    expect(html).toContain("eka open --host lan");
    expect(html).toContain("EKATOOLS_HOST");
    expect(html).toContain("Restart ekatools");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("token=");
  });

  it("shows private network warning and URLs", () => {
    const html = renderToStaticMarkup(
      createElement(WebAccessSection, { network: PRIVATE_NETWORK }),
    );
    expect(html).toContain("Private network · 192.168.1.20");
    expect(html).toContain("http://192.168.1.20:4321");
    expect(html).toContain("trusted Wi-Fi or hotspot");
    expect(html).toContain("Do not port-forward");
    expect(html).toContain("read-only");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("<select");
  });

  it("renders loading and error states", () => {
    const loading = renderToStaticMarkup(createElement(WebAccessSection, { loading: true }));
    expect(loading).toContain("Loading web access");
    const error = renderToStaticMarkup(
      createElement(WebAccessSection, { error: "Network endpoint unavailable" }),
    );
    expect(error).toContain("Network endpoint unavailable");
  });
});
