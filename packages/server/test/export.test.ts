import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExportResult, PrdArtifact } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { prdContent } from "./fixtures";
import { cleanupDirs, createTestApp, jsonRequest, readError, seedPlan, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function createAppOn(dir: string, homeDir: string) {
  return createTestApp({ projectRoot: dir, homeDir, init: false });
}

describe("export route", () => {
  it("exports markdown and json bundles from persisted artifacts", async () => {
    const seeded = await seedPlan();
    const testApp = await createAppOn(seeded.dir, seeded.homeDir);
    try {
      const { app } = testApp;
      const dryRun = await jsonRequest(app, "/api/export", {
        method: "POST",
        body: { format: "markdown", dryRun: true },
      });
      expect(dryRun.status).toBe(200);
      const dryBody = (await dryRun.json()) as ExportResult;
      expect(dryBody.dryRun).toBe(true);
      expect(dryBody.files.map((file) => file.path)).toEqual([
        "docs/plan/prd.md",
        "docs/plan/stack.md",
        "docs/plan/tasks.md",
        "docs/plan/README.md",
      ]);
      expect(existsSync(join(seeded.dir, "docs", "plan", "prd.md"))).toBe(false);

      const markdown = await jsonRequest(app, "/api/export", {
        method: "POST",
        body: { format: "markdown" },
      });
      expect(markdown.status).toBe(200);
      const markdownBody = (await markdown.json()) as ExportResult;
      expect(markdownBody.dryRun).toBe(false);
      for (const file of markdownBody.files) {
        expect(existsSync(join(seeded.dir, file.path))).toBe(true);
      }
      const prdMd = readFileSync(join(seeded.dir, "docs", "plan", "prd.md"), "utf8");
      expect(prdMd).toContain("R-01");

      const json = await jsonRequest(app, "/api/export", {
        method: "POST",
        body: { format: "json" },
      });
      expect(json.status).toBe(200);
      const jsonBody = (await json.json()) as ExportResult;
      expect(jsonBody.files[0]?.path).toBe(".ekatools/export/plan.json");
      const exported = JSON.parse(
        readFileSync(join(seeded.dir, ".ekatools", "export", "plan.json"), "utf8"),
      ) as { artifacts: { prd: { problem: string } } };
      expect(exported.artifacts.prd.problem).toBe(prdContent.problem);
    } finally {
      testApp.close();
    }
  });

  it("blocks exports containing secret patterns and writes no files", async () => {
    const secretPrd: PrdArtifact = {
      ...prdContent,
      problem: "Leaked key sk-abcdefghijklmnopqrstuvwxyz123456 here",
    };
    const seeded = await seedPlan({ prd: secretPrd });
    const testApp = await createAppOn(seeded.dir, seeded.homeDir);
    try {
      const response = await jsonRequest(testApp.app, "/api/export", {
        method: "POST",
        body: { format: "markdown" },
      });
      expect(response.status).toBe(422);
      const body = await readError(response);
      expect(body.error.code).toBe("POLICY_SECRET_DETECTED");
      expect(existsSync(join(seeded.dir, "docs", "plan", "prd.md"))).toBe(false);
      expect(existsSync(join(seeded.dir, ".ekatools", "export", "plan.json"))).toBe(false);
    } finally {
      testApp.close();
    }
  });

  it("returns 404 when artifacts are missing", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await jsonRequest(app, "/api/export", {
        method: "POST",
        body: { format: "markdown" },
      });
      expect(response.status).toBe(404);
      expect((await readError(response)).error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });

  it("exports from a project root containing spaces and unicode", async () => {
    const dir = tempDir("eka proj ü ");
    const seeded = await seedPlan({ projectRoot: dir });
    const testApp = await createAppOn(seeded.dir, seeded.homeDir);
    try {
      const response = await jsonRequest(testApp.app, "/api/export", {
        method: "POST",
        body: { format: "markdown", outDir: "out dir" },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as ExportResult;
      expect(body.files[0]?.path).toBe("out dir/prd.md");
      expect(existsSync(join(dir, "out dir", "prd.md"))).toBe(true);
    } finally {
      testApp.close();
    }
  });
});
