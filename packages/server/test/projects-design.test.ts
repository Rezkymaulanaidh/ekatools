import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getDesignTemplate } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, readError } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

interface DesignBody {
  exists: boolean;
  content: string | null;
  truncated: boolean;
  maxBytes: number;
}

describe("project DESIGN.md routes", () => {
  it("reads an absent guide and writes, reads, and deletes template and imported content", async () => {
    const app = await createTestApp({ init: false });
    try {
      const created = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Design Project" },
      });
      const { project } = (await created.json()) as { project: { id: string; rootPath: string } };
      const path = `/api/projects/${project.id}/design`;

      const absent = await jsonRequest(app.app, path);
      expect(absent.status).toBe(200);
      expect(await absent.json()).toEqual({
        exists: false,
        content: null,
        truncated: false,
        maxBytes: 64 * 1024,
      });

      const templateBody = getDesignTemplate("clean-product").content;
      const putTemplate = await jsonRequest(app.app, path, {
        method: "PUT",
        body: { template: "clean-product" },
      });
      expect(putTemplate.status).toBe(200);
      const templateRead = (await putTemplate.json()) as DesignBody;
      expect(templateRead.exists).toBe(true);
      expect(templateRead.content).toBe(templateBody);
      expect(templateRead.truncated).toBe(false);

      const imported = "# Custom\r\n\r\nUse warm paper tones.\r\n";
      const putContent = await jsonRequest(app.app, path, {
        method: "PUT",
        body: { content: imported },
      });
      expect(putContent.status).toBe(200);
      const contentRead = (await putContent.json()) as DesignBody;
      expect(contentRead.content).toBe(imported);

      const fetched = await jsonRequest(app.app, path);
      expect(((await fetched.json()) as DesignBody).content).toBe(imported);

      const removed = await jsonRequest(app.app, path, { method: "DELETE" });
      expect(removed.status).toBe(200);
      expect(await removed.json()).toEqual({ removed: true });
      const removedAgain = await jsonRequest(app.app, path, { method: "DELETE" });
      expect(await removedAgain.json()).toEqual({ removed: false });
      expect(existsSync(join(project.rootPath, "DESIGN.md"))).toBe(false);
    } finally {
      app.close();
    }
  });

  it("rejects invalid design payloads, oversized content, and symlinks", async () => {
    const app = await createTestApp({ init: false });
    try {
      const created = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Validation Project" },
      });
      const { project } = (await created.json()) as { project: { id: string; rootPath: string } };
      const path = `/api/projects/${project.id}/design`;

      for (const body of [
        {},
        { template: "clean-product", content: "# both" },
        { content: "   \n" },
        { content: "has\u0000nul" },
        { content: "a".repeat(64 * 1024 + 1) },
      ]) {
        const response = await jsonRequest(app.app, path, { method: "PUT", body });
        expect(response.status).toBe(400);
        expect((await readError(response)).error.code).toBe("VALIDATION_ERROR");
      }

      const target = join(project.rootPath, "target.md");
      writeFileSync(target, "# Target\n");
      symlinkSync(target, join(project.rootPath, "DESIGN.md"));
      const symlinkPut = await jsonRequest(app.app, path, {
        method: "PUT",
        body: { content: "# Replace\n" },
      });
      expect(symlinkPut.status).toBe(400);
      expect((await readError(symlinkPut)).error.message).toContain("symbolic links");
      expect(readFileSync(target, "utf8")).toBe("# Target\n");

      const symlinkRead = await jsonRequest(app.app, path);
      expect(symlinkRead.status).toBe(400);
      const symlinkDelete = await jsonRequest(app.app, path, { method: "DELETE" });
      expect(symlinkDelete.status).toBe(400);
      expect(readFileSync(target, "utf8")).toBe("# Target\n");
    } finally {
      app.close();
    }
  });

  it("supports design templates and content on project creation with conflict protection", async () => {
    const app = await createTestApp({ init: false });
    try {
      const templated = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Templated", path: "templated", design: { template: "bold-launch" } },
      });
      expect(templated.status).toBe(201);
      const templatedBody = (await templated.json()) as {
        project: { rootPath: string };
      };
      expect(readFileSync(join(templatedBody.project.rootPath, "DESIGN.md"), "utf8")).toBe(
        getDesignTemplate("bold-launch").content,
      );

      const customDir = join(app.dir, "custom");
      mkdirSync(customDir, { recursive: true });
      const custom = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Custom", path: "custom", design: { content: "# Custom\n" } },
      });
      expect(custom.status).toBe(201);
      expect(readFileSync(join(customDir, "DESIGN.md"), "utf8")).toBe("# Custom\n");

      const conflictDir = join(app.dir, "conflict");
      mkdirSync(conflictDir, { recursive: true });
      const existingContent = "# Existing\n";
      writeFileSync(join(conflictDir, "DESIGN.md"), existingContent);
      const conflict = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Conflict", path: "conflict", design: { content: "# New\n" } },
      });
      expect(conflict.status).toBe(400);
      expect((await readError(conflict)).error.code).toBe("VALIDATION_ERROR");
      expect(existsSync(join(conflictDir, ".ekatools"))).toBe(false);
      const listAfterConflict = await jsonRequest(app.app, "/api/projects");
      const listed = (await listAfterConflict.json()) as { projects: Array<{ name: string }> };
      expect(listed.projects.some((project) => project.name === "Conflict")).toBe(false);

      const keepExisting = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Conflict", path: "conflict" },
      });
      expect(keepExisting.status).toBe(201);
      expect(readFileSync(join(conflictDir, "DESIGN.md"), "utf8")).toBe(existingContent);
    } finally {
      app.close();
    }
  });

  it("enforces auth and CSRF on design mutations", async () => {
    const app = await createTestApp({ init: false });
    try {
      const created = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Guarded" },
      });
      const { project } = (await created.json()) as { project: { id: string } };
      const path = `/api/projects/${project.id}/design`;

      const noAuth = await jsonRequest(app.app, path, {
        method: "PUT",
        body: { content: "# Guarded\n" },
        auth: false,
      });
      expect(noAuth.status).toBe(401);

      const noCsrf = await jsonRequest(app.app, path, {
        method: "PUT",
        body: { content: "# Guarded\n" },
        csrf: false,
      });
      expect(noCsrf.status).toBe(403);

      const noCsrfDelete = await jsonRequest(app.app, path, {
        method: "DELETE",
        csrf: false,
      });
      expect(noCsrfDelete.status).toBe(403);
    } finally {
      app.close();
    }
  });
});
