import { describe, expect, it } from "vitest";
import {
  DEPLOY_PROVIDERS,
  type DeployEnvironment,
  deploymentStatusStyle,
  formatDeployDuration,
  groupLogLines,
  maskEnvValue,
  parseDeployUrl,
  providerLabel,
} from "../src/lib/deploy";

describe("DEPLOY_PROVIDERS", () => {
  it("lists Vercel, Netlify and Cloudflare Pages in order", () => {
    expect(DEPLOY_PROVIDERS.map((provider) => provider.id)).toEqual([
      "vercel",
      "netlify",
      "cloudflare",
    ]);
    expect(DEPLOY_PROVIDERS.map((provider) => provider.label)).toEqual([
      "Vercel",
      "Netlify",
      "Cloudflare Pages",
    ]);
  });
});

describe("providerLabel", () => {
  it("resolves known providers and echoes unknown ids", () => {
    expect(providerLabel("vercel")).toBe("Vercel");
    expect(providerLabel("netlify")).toBe("Netlify");
    expect(providerLabel("cloudflare")).toBe("Cloudflare Pages");
    expect(providerLabel("render")).toBe("render");
  });
});

describe("deploymentStatusStyle", () => {
  it("maps queued and building to warn", () => {
    expect(deploymentStatusStyle("queued")).toBe(
      "border-status-warn-border bg-status-warn-bg text-status-warn-text",
    );
    expect(deploymentStatusStyle("building")).toBe(
      "border-status-warn-border bg-status-warn-bg text-status-warn-text",
    );
  });

  it("maps ready to ok", () => {
    expect(deploymentStatusStyle("ready")).toBe(
      "border-status-ok-border bg-status-ok-bg text-status-ok-text",
    );
  });

  it("maps failed and cancelled to danger", () => {
    expect(deploymentStatusStyle("failed")).toBe(
      "border-status-danger-border bg-status-danger-bg text-status-danger-text",
    );
    expect(deploymentStatusStyle("cancelled")).toBe(
      "border-status-danger-border bg-status-danger-bg text-status-danger-text",
    );
  });

  it("falls back to neutral for unknown statuses", () => {
    expect(deploymentStatusStyle("mystery")).toBe(
      "border-status-neutral-border bg-status-neutral-bg text-status-neutral-text",
    );
  });
});

describe("formatDeployDuration", () => {
  const start = "2026-12-22T10:00:00Z";

  it("formats sub-minute durations in seconds", () => {
    expect(formatDeployDuration(start, "2026-12-22T10:00:42Z")).toBe("42s");
  });

  it("formats minutes with zero-padded seconds", () => {
    expect(formatDeployDuration(start, "2026-12-22T10:02:05Z")).toBe("2m 05s");
  });

  it("formats hours with minutes", () => {
    expect(formatDeployDuration(start, "2026-12-22T11:03:00Z")).toBe("1h 03m");
  });

  it("returns an em dash when the deployment has not finished", () => {
    expect(formatDeployDuration(start, null)).toBe("—");
  });

  it("returns an em dash for invalid or negative spans", () => {
    expect(formatDeployDuration("not-a-date", "2026-12-22T10:00:10Z")).toBe("—");
    expect(formatDeployDuration(start, "2026-12-22T09:59:00Z")).toBe("—");
    expect(formatDeployDuration(start, "nope")).toBe("—");
  });
});

describe("maskEnvValue", () => {
  it("stars short values completely", () => {
    expect(maskEnvValue("abc")).toBe("***");
    expect(maskEnvValue("12345678")).toBe("********");
  });

  it("keeps the first and last four characters of long values", () => {
    expect(maskEnvValue("postgres://user:pass@host/db")).toBe("post…t/db");
    expect(maskEnvValue("123456789")).toBe("1234…6789");
  });

  it("handles empty input", () => {
    expect(maskEnvValue("")).toBe("");
  });
});

describe("groupLogLines", () => {
  it("groups lines into build, upload and system phases in order of appearance", () => {
    const groups = groupLogLines([
      "[build] bun run build",
      "[build] compiling 12 modules",
      "[upload] 3 files",
      "Upload complete",
      "[build] done",
      "[preview] https://app.vercel.app",
    ]);
    expect(groups).toEqual([
      { phase: "build", lines: ["[build] bun run build", "[build] compiling 12 modules"] },
      { phase: "upload", lines: ["[upload] 3 files", "Upload complete"] },
      { phase: "build", lines: ["[build] done"] },
      { phase: "system", lines: ["[preview] https://app.vercel.app"] },
    ]);
  });

  it("classifies unprefixed lines as system", () => {
    const groups = groupLogLines(["starting", "[deploy] build exited with code 1"]);
    expect(groups).toEqual([
      { phase: "system", lines: ["starting", "[deploy] build exited with code 1"] },
    ]);
  });

  it("is case-insensitive and accepts bare phase words", () => {
    const groups = groupLogLines(["BUILD starting", "Uploading files", " uploading 1/3"]);
    expect(groups).toEqual([
      { phase: "build", lines: ["BUILD starting"] },
      { phase: "upload", lines: ["Uploading files", " uploading 1/3"] },
    ]);
  });

  it("returns an empty list for no lines", () => {
    expect(groupLogLines([])).toEqual([]);
  });
});

describe("parseDeployUrl", () => {
  it("finds the first http(s) URL in provider output", () => {
    expect(parseDeployUrl("Deployment ready: https://invoice-app.vercel.app")).toBe(
      "https://invoice-app.vercel.app",
    );
    expect(parseDeployUrl("site: https://invoice.netlify.app/\nmore text")).toBe(
      "https://invoice.netlify.app/",
    );
  });

  it("ignores prose without a URL", () => {
    expect(parseDeployUrl("build finished in 12s")).toBeNull();
    expect(parseDeployUrl("")).toBeNull();
  });

  it("only accepts http and https schemes", () => {
    expect(parseDeployUrl("ftp://example.com/file")).toBeNull();
    expect(parseDeployUrl("see http://localhost:3000 for details")).toBe("http://localhost:3000");
  });

  it("trims trailing punctuation from the captured URL", () => {
    expect(parseDeployUrl("visit https://invoice-app.vercel.app.")).toBe(
      "https://invoice-app.vercel.app",
    );
    expect(parseDeployUrl("(see https://invoice-app.vercel.app)")).toBe(
      "https://invoice-app.vercel.app",
    );
  });
});

describe("DeployEnvironment", () => {
  it("covers the three supported environments", () => {
    const environments: DeployEnvironment[] = ["production", "preview", "development"];
    expect(environments).toHaveLength(3);
  });
});
