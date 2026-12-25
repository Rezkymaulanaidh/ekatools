import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

interface ProjectsListBody {
  projects: Array<{ id: string; name: string; rootPath: string }>;
}

describe("projects workspace command", () => {
  it("lists, adds and safely removes workspace projects", async () => {
    const cwd = tempDir("eka-projects-");
    const init = await runEka(["init", "workspace", "--name", "Workspace"], { cwd });
    expect(init.code).toBe(0);

    const workspace = join(cwd, "workspace");
    const initial = await runEka(["--json", "projects", "list"], { cwd: workspace });
    expect(initial.code).toBe(0);
    const initialBody = parseJsonOutput<ProjectsListBody>(initial.stdout);
    expect(initialBody.projects.map((p) => p.name)).toEqual(["Workspace"]);

    const addedResult = await runEka(
      ["--json", "projects", "add", "nested api", "--name", "API", "--template", "hono-api"],
      { cwd: workspace },
    );
    expect(addedResult.code).toBe(0);
    const added = parseJsonOutput<{
      project: { id: string; rootPath: string };
      template: { id: string } | null;
    }>(addedResult.stdout);
    expect(added.project.rootPath).toBe(join(workspace, "nested api"));
    expect(added.template?.id).toBe("hono-api");
    expect(existsSync(join(added.project.rootPath, "src", "index.ts"))).toBe(true);

    const duplicate = await runEka(["--json", "projects", "add", "nested api"], { cwd: workspace });
    expect(duplicate.code).toBe(1);
    expect(parseErrorOutput(duplicate.stderr).error.code).toBe("CONFLICT_ALREADY_EXISTS");

    const listed = await runEka(["--json", "projects", "list"], { cwd: workspace });
    expect(listed.code).toBe(0);
    expect(parseJsonOutput<ProjectsListBody>(listed.stdout).projects).toHaveLength(2);

    const denied = await runEka(["--json", "projects", "remove", added.project.id], {
      cwd: workspace,
    });
    expect(denied.code).toBe(1);
    expect(parseErrorOutput(denied.stderr).error.code).toBe("CONFIRMATION_REQUIRED");

    const removed = await runEka(["--json", "projects", "remove", added.project.id, "--yes"], {
      cwd: workspace,
    });
    expect(removed.code).toBe(0);
    expect(parseJsonOutput<{ removed: boolean }>(removed.stdout).removed).toBe(true);
    expect(existsSync(join(added.project.rootPath, ".ekatools", "project.json"))).toBe(true);

    const after = await runEka(["--json", "projects", "list"], { cwd: workspace });
    expect(parseJsonOutput<ProjectsListBody>(after.stdout).projects.map((p) => p.name)).toEqual([
      "Workspace",
    ]);
  });
});
