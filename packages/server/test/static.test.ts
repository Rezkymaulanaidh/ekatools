import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, readError, tempDir } from "./helpers";

const distDirs: string[] = [];

function makeWebDist(): string {
  const dir = mkdtempSync(join(tmpdir(), "ekatools-dist-"));
  distDirs.push(dir);
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<!doctype html><html><body>eka web shell</body></html>");
  writeFileSync(join(dir, "assets", "app.js"), 'console.log("eka asset");');
  return dir;
}

afterEach(() => {
  cleanupDirs();
  for (const dir of distDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("static web serving", () => {
  it("serves index.html, assets and spa fallbacks", async () => {
    const dist = makeWebDist();
    const { app, close } = await createTestApp({ webDistPath: dist });
    try {
      const root = await app.request("/");
      expect(root.status).toBe(200);
      expect(root.headers.get("content-type")).toContain("text/html");
      expect(await root.text()).toContain("eka web shell");

      const asset = await app.request("/assets/app.js");
      expect(asset.status).toBe(200);
      expect(asset.headers.get("content-type")).toContain("javascript");
      expect(await asset.text()).toContain("eka asset");

      const spa = await app.request("/p/prj_123/plan");
      expect(spa.status).toBe(200);
      expect(await spa.text()).toContain("eka web shell");

      const missingAsset = await app.request("/assets/missing.js");
      expect(missingAsset.status).toBe(404);
    } finally {
      close();
    }
  });

  it("rejects path traversal outside the web dist directory", async () => {
    const parent = tempDir("ekatools-traversal-");
    const dist = join(parent, "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "index.html"), "<html>shell</html>");
    writeFileSync(join(parent, "secret.txt"), "TOP SECRET");
    const { app, close } = await createTestApp({ webDistPath: dist });
    try {
      const response = await app.request("/..%2fsecret.txt");
      expect([400, 403, 404]).toContain(response.status);
      const text = await response.text();
      expect(text).not.toContain("TOP SECRET");
    } finally {
      close();
    }
  });

  it("returns instructions when the web dist is not built", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      const text = await response.text();
      expect(text).toContain("Web UI not built");
      expect(text).toContain("bun run build:web");
    } finally {
      close();
    }
  });

  it("keeps unknown api routes as json 404s", async () => {
    const dist = makeWebDist();
    const { app, close } = await createTestApp({ webDistPath: dist });
    try {
      const response = await app.request("/api/nope", {
        headers: { Authorization: "Bearer test-token-0123456789abcdef" },
      });
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain("application/json");
      const body = await readError(response);
      expect(body.error.code).toBe("NOT_FOUND");
      expect(body.error.requestId.length).toBeGreaterThan(0);
    } finally {
      close();
    }
  });
});
