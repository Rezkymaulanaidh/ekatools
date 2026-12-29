import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/client";
import { runMigrations } from "../src/db/migrations";
import { readProjectConfig } from "../src/projects/config";
import { initProject } from "../src/projects/init";
import { registerWorkspaceProject } from "../src/projects/workspace";
import { makeTempDir, removeDir } from "./helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function temp(prefix = "eka-org-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("project organization persistence", () => {
  it("persists explicit category and tags on init", async () => {
    const dir = temp();
    const result = await initProject({
      rootPath: dir,
      name: "Org",
      category: "ai-data",
      tags: ["#ML", "ml", "Data_Science"],
    });
    expect(result.config.category).toBe("ai-data");
    expect(result.config.tags).toEqual(["ml", "data-science"]);
    const raw = JSON.parse(readFileSync(join(dir, ".ekatools", "project.json"), "utf8"));
    expect(raw.category).toBe("ai-data");
    expect(raw.tags).toEqual(["ml", "data-science"]);
  });

  it("defaults category from the template and honors explicit override", async () => {
    const dir = temp();
    const fromTemplate = await initProject({
      rootPath: join(dir, "api"),
      name: "API",
      template: "hono-api",
    });
    expect(fromTemplate.config.category).toBe("backend-api");
    expect(fromTemplate.config.tags).toEqual([]);

    const override = await initProject({
      rootPath: join(dir, "custom"),
      name: "Custom",
      template: "hono-api",
      category: "automation-bot",
    });
    expect(override.config.category).toBe("automation-bot");

    const blank = await initProject({ rootPath: join(dir, "blank"), name: "Blank" });
    expect(blank.config.category).toBe("other");
  });

  it("persists organization in workspace registration", async () => {
    const workspaceRoot = temp();
    const handle = createDb(join(workspaceRoot, ".ekatools", "state.db"));
    handles.push(handle);
    runMigrations(handle.raw);

    const result = await registerWorkspaceProject(handle.db, {
      workspaceRoot,
      rootPath: "web",
      name: "Web",
      template: "next-saas",
      tags: ["SaaS"],
    });
    expect(readProjectConfig(result.project.rootPath)).toMatchObject({
      category: "fullstack-web",
      tags: ["saas"],
    });

    const custom = await registerWorkspaceProject(handle.db, {
      workspaceRoot,
      rootPath: "custom",
      name: "Custom",
      category: "game-graphics",
      tags: ["Arcade"],
    });
    expect(readProjectConfig(custom.project.rootPath)).toMatchObject({
      category: "game-graphics",
      tags: ["arcade"],
    });
  });
});
