import { describe, expect, it } from "vitest";
import { createProjectRequestSchema } from "../src/schemas/api";
import { defaultProjectConfig, projectConfigSchema } from "../src/schemas/project";

describe("project organization config", () => {
  it("fills category and tags defaults for legacy configs", () => {
    const config = defaultProjectConfig({ id: "prj_legacy", name: "legacy" });
    const { category: _category, tags: _tags, ...legacy } = config;
    const parsed = projectConfigSchema.parse(legacy);
    expect(parsed.category).toBe("other");
    expect(parsed.tags).toEqual([]);
  });

  it("normalizes and dedupes tags", () => {
    const config = defaultProjectConfig({
      id: "prj_1",
      name: "demo",
      category: "frontend-web",
      tags: [" #UI ", "ui", "My_App"],
    });
    expect(config.category).toBe("frontend-web");
    expect(config.tags).toEqual(["ui", "my-app"]);
  });

  it("validates create requests", () => {
    const parsed = createProjectRequestSchema.parse({
      name: "Demo",
      category: "backend-api",
      tags: ["#API", "api", "hono"],
    });
    expect(parsed.category).toBe("backend-api");
    expect(parsed.tags).toEqual(["api", "hono"]);
    expect(createProjectRequestSchema.safeParse({ name: "Demo", category: "nope" }).success).toBe(
      false,
    );
  });
});
