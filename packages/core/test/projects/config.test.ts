import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openProject, readProjectConfig, writeProjectConfig } from "../../src/projects/config";
import { initProject } from "../../src/projects/init";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-config-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("project config", () => {
  it("throws NOT_FOUND with init remediation when the project is missing", () => {
    const dir = tempDir();
    try {
      openProject(dir);
      throw new Error("expected openProject to throw");
    } catch (error) {
      expect(error).toMatchObject({ code: "NOT_FOUND" });
      expect((error as { remediation?: string }).remediation).toContain("eka init");
    }
  });

  it("opens an initialized project with config, project row and working db", async () => {
    const dir = tempDir();
    await initProject({ rootPath: dir, name: "Openable" });

    const opened = openProject(dir);
    try {
      expect(opened.rootPath).toBe(dir);
      expect(opened.config.name).toBe("Openable");
      expect(opened.project.id).toBe(opened.config.id);
      const row = await opened.dbHandle.db.selectFrom("projects").selectAll().executeTakeFirst();
      expect(row?.name).toBe("Openable");
    } finally {
      opened.dbHandle.close();
    }
  });

  it("writes project config atomically and replaces existing content", async () => {
    const dir = tempDir();
    await initProject({ rootPath: dir, name: "Before" });

    const config = readProjectConfig(dir);
    config.name = "After";
    writeProjectConfig(dir, config);

    expect(readProjectConfig(dir).name).toBe("After");
    const raw = JSON.parse(readFileSync(join(dir, ".ekatools", "project.json"), "utf8")) as {
      name: string;
    };
    expect(raw.name).toBe("After");
  });

  it("rejects an invalid project.json with VALIDATION_ERROR", async () => {
    const dir = tempDir();
    await initProject({ rootPath: dir, name: "Valid" });
    writeFileSync(
      join(dir, ".ekatools", "project.json"),
      JSON.stringify({ schemaVersion: 1, name: "Broken" }),
    );

    try {
      readProjectConfig(dir);
      throw new Error("expected readProjectConfig to throw");
    } catch (error) {
      expect(error).toMatchObject({ code: "VALIDATION_ERROR" });
      expect((error as { details?: unknown }).details).toBeTruthy();
    }
  });

  it("rejects malformed JSON with VALIDATION_ERROR", async () => {
    const dir = tempDir();
    await initProject({ rootPath: dir, name: "Valid" });
    writeFileSync(join(dir, ".ekatools", "project.json"), "{ not json");

    try {
      readProjectConfig(dir);
      throw new Error("expected readProjectConfig to throw");
    } catch (error) {
      expect(error).toMatchObject({ code: "VALIDATION_ERROR" });
    }
  });

  it("works for paths containing spaces", async () => {
    const dir = tempDir("ekatools config ");
    await initProject({ rootPath: dir, name: "Spaced Config" });
    const opened = openProject(dir);
    try {
      expect(opened.config.name).toBe("Spaced Config");
      expect(opened.rootPath).toBe(dir);
    } finally {
      opened.dbHandle.close();
    }
  });
});
