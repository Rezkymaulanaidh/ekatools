import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("../packages/cli/src/index.ts", import.meta.url));
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempProject(): { root: string; home: string } {
  const base = mkdtempSync(join(tmpdir(), "ekatools-e2e-"));
  dirs.push(base);
  const root = join(base, "project");
  mkdirSync(root, { recursive: true });
  return { root, home: join(base, "home") };
}

async function eka(
  args: string[],
  opts: { cwd: string; home: string },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const bun = Bun.which("bun") ?? "bun";
  const proc = Bun.spawn([bun, CLI, ...args], {
    cwd: opts.cwd,
    env: { ...process.env, HOME: opts.home, NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

describe("CLI end-to-end flow", () => {
  it("initializes a project, then inspects stats, graph and the database", async () => {
    const { root, home } = tempProject();
    const opts = { cwd: root, home };

    const init = await eka(
      [
        "init",
        "--name",
        "E2E App",
        "--idea",
        "A tiny notes app",
        "--output-language",
        "en",
        "--json",
      ],
      opts,
    );
    expect(init.stderr).toBe("");
    expect(init.code).toBe(0);
    const initBody = JSON.parse(init.stdout) as { project: { id: string } };
    expect(initBody.project.id).toMatch(/^prj_/);

    const board = await eka(["board", "--json"], opts);
    expect(board.code).toBe(0);
    expect(JSON.parse(board.stdout)).toMatchObject({ tasks: [] });

    const stats = await eka(["stats", "--json"], opts);
    expect(stats.code).toBe(0);
    expect(JSON.parse(stats.stdout)).toMatchObject({
      tasks: { total: 0 },
      usage: { runs: 0 },
      funnel: { init: true, plan: false, build: false },
    });

    const graph = await eka(["graph", "tasks", "--format", "json"], opts);
    expect(graph.code).toBe(0);
    const graphBody = JSON.parse(graph.stdout) as { task: { mermaid: string } };
    expect(graphBody.task.mermaid).toContain("flowchart TD");

    const exported = await eka(["db", "export"], opts);
    expect(exported.code).toBe(0);
    const dump = JSON.parse(exported.stdout) as { tables: Record<string, unknown[]> };
    expect(dump.tables.projects).toHaveLength(1);

    const vacuum = await eka(["db", "vacuum", "--json"], opts);
    expect(vacuum.code).toBe(0);
    expect(JSON.parse(vacuum.stdout)).toMatchObject({ bytesSaved: expect.any(Number) });

    const prune = await eka(["db", "prune", "--json"], opts);
    expect(prune.code).toBe(0);
    expect(JSON.parse(prune.stdout)).toMatchObject({ compactedRuns: 0, deletedEvents: 0 });
  });
});
