import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  PROJECT_TEMPLATE_IDS,
  projectTemplateSummaries,
  stackSchema,
  tasksArtifactSchema,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { getArtifactByKind } from "../../src/db/repositories/artifacts";
import { getSetting } from "../../src/db/repositories/settings";
import { listTasks } from "../../src/db/repositories/tasks";
import { openProject } from "../../src/projects/config";
import { initProject } from "../../src/projects/init";
import {
  getProjectTemplate,
  listProjectTemplates,
  scaffoldProjectTemplate,
} from "../../src/projects/templates";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-templates-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

const PAID_SERVICE_PATTERN =
  /(stripe|paypal|openai|anthropic|supabase|firebase|clerk|auth0|vercel|netlify|cloudflare|aws|azure)/i;

describe("project template catalog", () => {
  it("lists the same summaries as shared metadata", () => {
    expect(listProjectTemplates()).toEqual(projectTemplateSummaries);
  });

  it("ships safe scaffold paths, valid stack and tasks, and no paid-service requirement", () => {
    for (const id of PROJECT_TEMPLATE_IDS) {
      const template = getProjectTemplate(id);
      expect(template.summary.id).toBe(id);
      expect(template.scaffoldFiles.length).toBeGreaterThan(0);
      for (const file of template.scaffoldFiles) {
        expect(file.path.startsWith("/")).toBe(false);
        expect(file.path.includes("\\")).toBe(false);
        expect(file.path.split("/")).not.toContain("..");
        expect(file.path.split("/")).not.toContain(".");
        expect(file.content.length).toBeGreaterThan(0);
      }
      expect(stackSchema.safeParse(template.stack).success).toBe(true);
      expect(tasksArtifactSchema.safeParse(template.tasks).success).toBe(true);
      expect(template.tasks.tasks.length).toBeGreaterThanOrEqual(3);
      expect(template.tasks.tasks.length).toBeLessThanOrEqual(5);
      const taskIds = new Set(template.tasks.tasks.map((task) => task.id));
      for (const task of template.tasks.tasks) {
        for (const dependency of task.dependsOn) {
          expect(taskIds.has(dependency)).toBe(true);
        }
      }
      expect(JSON.stringify(template)).not.toMatch(PAID_SERVICE_PATTERN);
    }
  });

  it("rejects unknown template ids with VALIDATION_ERROR", () => {
    expect(() => getProjectTemplate("missing-template")).toThrowError(
      expect.objectContaining({ code: "VALIDATION_ERROR" }),
    );
  });

  it("refuses unsafe scaffold paths and existing files without overwriting", () => {
    const template = getProjectTemplate("vite-spa");
    expect(() =>
      scaffoldProjectTemplate(tempDir(), {
        ...template,
        scaffoldFiles: [{ path: "../escape.txt", content: "no" }],
      }),
    ).toThrowError(expect.objectContaining({ code: "VALIDATION_ERROR" }));

    const root = tempDir();
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "package.json"), '{"keep":true}\n');
    const before = readFileSync(join(root, "package.json"), "utf8");
    expect(() => scaffoldProjectTemplate(root, template)).toThrowError(
      expect.objectContaining({ code: "CONFLICT_ALREADY_EXISTS" }),
    );
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe(before);
    expect(existsSync(join(root, "vite.config.ts"))).toBe(false);
  });
});

describe("initProject with templates", () => {
  it.each([
    ["next-saas", "next", "package.json"],
    ["hono-api", "hono", "src/index.ts"],
    ["vite-spa", "vite", "vite.config.ts"],
    ["astro-site", "astro", "astro.config.mjs"],
    ["fullstack-vite-hono", "vite", "client/vite.config.ts"],
    ["fullstack-next-sqlite", "next", "next.config.ts"],
    ["bun-cli", "unknown", "src/index.ts"],
  ] as const)(
    "scaffolds %s before detection and seeds stack plus tasks",
    async (templateId, framework, scaffoldPath) => {
      const root = tempDir();
      const result = await initProject({
        rootPath: root,
        name: `Template ${templateId}`,
        template: templateId,
        outputLanguage: "en",
      });

      expect(result.template?.id).toBe(templateId);
      expect(result.detection.framework).toBe(framework);
      expect(existsSync(join(root, scaffoldPath))).toBe(true);
      expect(existsSync(join(root, ".ekatools", "project.json"))).toBe(true);

      const opened = openProject(root);
      try {
        const db = opened.dbHandle.db;
        const idea = await getSetting(db, "idea");
        expect(idea).toBe(getProjectTemplate(templateId).summary.idea);

        const stack = await getArtifactByKind(db, result.project.id, "stack");
        expect(stack?.currentVersion).toBe(1);
        expect(stack?.content).toMatchObject({
          version: 1,
          primary: { framework: getProjectTemplate(templateId).stack.primary.framework },
        });

        const tasksArtifact = await getArtifactByKind(db, result.project.id, "tasks");
        expect(tasksArtifact?.currentVersion).toBe(1);
        expect(tasksArtifactSchema.safeParse(tasksArtifact?.content).success).toBe(true);

        const tasks = await listTasks(db, result.project.id);
        expect(tasks.length).toBe(getProjectTemplate(templateId).tasks.tasks.length);
        expect(tasks.length).toBeGreaterThanOrEqual(3);
        expect(tasks.map((task) => task.id)).toContain("T-01");
      } finally {
        opened.dbHandle.close();
      }
    },
  );

  it("validates the template before creating the target directory", async () => {
    const parent = tempDir();
    const target = join(parent, "unknown-template-target");
    await expect(
      initProject({ rootPath: target, name: "Unknown", template: "missing-template" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(existsSync(target)).toBe(false);
  });

  it("fails without overwriting a pre-existing scaffold file", async () => {
    const root = tempDir();
    writeFileSync(join(root, "package.json"), '{"name":"existing"}\n');
    await expect(
      initProject({ rootPath: root, name: "Collision", template: "hono-api" }),
    ).rejects.toMatchObject({ code: "CONFLICT_ALREADY_EXISTS" });
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe('{"name":"existing"}\n');
    expect(existsSync(join(root, "src", "index.ts"))).toBe(false);
    expect(existsSync(join(root, ".ekatools", "project.json"))).toBe(false);
  });
});
