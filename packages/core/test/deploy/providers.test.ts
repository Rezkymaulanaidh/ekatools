import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEPLOY_PROVIDER_SPECS,
  detectProviderCli,
  findOnPath,
  parseDeployProviderId,
  parseDeployUrl,
} from "../../src/deploy/providers";
import { makeTempDir, removeDir } from "../helpers";

function stubBin(dir: string, name: string, body: string): string {
  const binDir = join(dir, "bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, name), body, { mode: 0o755 });
  return binDir;
}

describe("DEPLOY_PROVIDER_SPECS", () => {
  it("builds vercel upload args with --prod and --yes", () => {
    const args = DEPLOY_PROVIDER_SPECS.vercel.uploadArgs({
      outputDir: "dist",
      prod: true,
    });
    expect(args[0]).toBe("deploy");
    expect(args).toContain("--prod");
    expect(args).toContain("--yes");
    expect(args).toContain("dist");
    expect(DEPLOY_PROVIDER_SPECS.vercel.tokenEnvKey).toBe("VERCEL_TOKEN");
  });

  it("builds netlify upload args with --dir and --site", () => {
    const args = DEPLOY_PROVIDER_SPECS.netlify.uploadArgs({
      outputDir: "out",
      siteId: "site_123",
      prod: true,
    });
    expect(args).toEqual(["deploy", "--dir", "out", "--prod", "--site", "site_123"]);
    expect(DEPLOY_PROVIDER_SPECS.netlify.tokenEnvKey).toBe("NETLIFY_AUTH_TOKEN");
  });

  it("builds cloudflare upload args with --project-name", () => {
    const args = DEPLOY_PROVIDER_SPECS.cloudflare.uploadArgs({
      outputDir: "dist",
      projectName: "invoice-app",
      prod: true,
    });
    expect(args).toEqual(["pages", "deploy", "dist", "--project-name", "invoice-app"]);
    expect(DEPLOY_PROVIDER_SPECS.cloudflare.extraConfigKeys).toContain("CLOUDFLARE_ACCOUNT_ID");
  });

  it("omits --prod for non-production environments", () => {
    const vercel = DEPLOY_PROVIDER_SPECS.vercel.uploadArgs({ outputDir: "dist", prod: false });
    expect(vercel).not.toContain("--prod");
    const netlify = DEPLOY_PROVIDER_SPECS.netlify.uploadArgs({ outputDir: "dist", prod: false });
    expect(netlify).not.toContain("--prod");
  });
});

describe("parseDeployUrl", () => {
  it("extracts the vercel URL", () => {
    const output = "Production: https://deploy-app-abc123.vercel.app\nDeployment id: dpl_1";
    expect(parseDeployUrl(output, "vercel")).toBe("https://deploy-app-abc123.vercel.app");
  });

  it("extracts the netlify URL", () => {
    expect(parseDeployUrl("Website URL: https://deploy-app.netlify.app", "netlify")).toBe(
      "https://deploy-app.netlify.app",
    );
  });

  it("extracts the cloudflare URL", () => {
    expect(parseDeployUrl("Take a peek at https://deploy-app.pages.dev now", "cloudflare")).toBe(
      "https://deploy-app.pages.dev",
    );
  });

  it("returns null when no URL is present", () => {
    expect(parseDeployUrl("no url here", "vercel")).toBeNull();
  });

  it("parses provider deployment ids", () => {
    expect(parseDeployProviderId("Deployment id: dpl_abc", "vercel")).toBe("dpl_abc");
    expect(parseDeployProviderId("Deploy ID: 65f0abc", "netlify")).toBe("65f0abc");
    expect(parseDeployProviderId("Deployment ID: abc123", "cloudflare")).toBe("abc123");
  });
});

describe("findOnPath / detectProviderCli", () => {
  it("finds a binary in the injected PATH", () => {
    const dir = makeTempDir("eka-deploy-bin-");
    try {
      const binDir = stubBin(dir, "vercel", "#!/bin/sh\necho fake\n");
      expect(findOnPath("vercel", binDir)).toBe(join(binDir, "vercel"));
      expect(findOnPath("netlify", binDir)).toBeNull();
    } finally {
      removeDir(dir);
    }
  });

  it("detects an available CLI and reads its version", async () => {
    const dir = makeTempDir("eka-deploy-bin-");
    try {
      const binDir = stubBin(dir, "vercel", "#!/bin/sh\necho 'Vercel CLI 41.2.0'\n");
      const result = await detectProviderCli("vercel", { pathEnv: binDir });
      expect(result.available).toBe(true);
      expect(result.version).toBe("Vercel CLI 41.2.0");
    } finally {
      removeDir(dir);
    }
  });

  it("reports unavailable when the binary is not on PATH", async () => {
    const dir = makeTempDir("eka-deploy-bin-");
    try {
      const result = await detectProviderCli("netlify", { pathEnv: dir });
      expect(result).toEqual({ available: false, version: null });
    } finally {
      removeDir(dir);
    }
  });

  it("times out a hanging --version call", async () => {
    const dir = makeTempDir("eka-deploy-bin-");
    try {
      const binDir = stubBin(dir, "wrangler", "#!/bin/sh\nsleep 30\n");
      const result = await detectProviderCli("cloudflare", { pathEnv: binDir, timeoutMs: 200 });
      expect(result.available).toBe(true);
      expect(result.version).toBeNull();
    } finally {
      removeDir(dir);
    }
  });
});
