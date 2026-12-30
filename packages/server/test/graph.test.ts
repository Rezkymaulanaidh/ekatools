import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, readError, seedPlan, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

interface GraphBody {
  task?: {
    mermaid: string;
    progress: {
      counts: Record<string, number>;
      total: number;
      done: number;
      percent: number;
      blocked: number;
      ready: number;
      nextTask: { id: string } | null;
    };
  };
  module?: {
    mermaid: string;
    nodeCount: number;
    edgeCount: number;
    truncated: boolean;
  };
}

async function plannedWithSources(): Promise<{
  testApp: Awaited<ReturnType<typeof createTestApp>>;
  projectId: string;
}> {
  const dir = tempDir("eka-graph-");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "a.ts"), `import { b } from "./b";\nexport const a = b;\n`);
  writeFileSync(join(dir, "src", "b.ts"), `import { z } from "zod";\nexport const b = z;\n`);
  const seeded = await seedPlan({ projectRoot: dir });
  const testApp = await createTestApp({ projectRoot: dir, homeDir: seeded.homeDir, init: false });
  return { testApp, projectId: seeded.projectId };
}

describe("graph route", () => {
  it("returns 404 for unknown and foreign projects", async () => {
    const first = await plannedWithSources();
    try {
      const second = await plannedWithSources();
      try {
        const unknown = await jsonRequest(second.testApp.app, "/api/projects/prj_unknown/graph");
        expect(unknown.status).toBe(404);
        expect((await readError(unknown)).error.code).toBe("NOT_FOUND");

        const foreign = await jsonRequest(
          second.testApp.app,
          `/api/projects/${first.projectId}/graph`,
        );
        expect(foreign.status).toBe(404);
        expect((await readError(foreign)).error.code).toBe("NOT_FOUND");
      } finally {
        second.testApp.close();
      }
    } finally {
      first.testApp.close();
    }
  });

  it("returns task and module graphs by default", async () => {
    const { testApp, projectId } = await plannedWithSources();
    try {
      const response = await jsonRequest(testApp.app, `/api/projects/${projectId}/graph`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as GraphBody;
      expect(body.task?.mermaid).toContain("flowchart TD");
      expect(body.task?.mermaid).toContain("T_02 --> T_01");
      expect(body.task?.progress).toMatchObject({ total: 3, done: 0, percent: 0, ready: 0 });
      expect(body.task?.progress.nextTask).toBeNull();
      expect(body.module?.mermaid).toContain("flowchart LR");
      expect(body.module?.mermaid).toContain("src_a_ts --> src_b_ts");
      expect(body.module?.mermaid).toContain("pkg_zod");
      expect(body.module?.nodeCount).toBeGreaterThanOrEqual(3);
      expect(body.module?.edgeCount).toBeGreaterThanOrEqual(2);
      expect(body.module?.truncated).toBe(false);
    } finally {
      testApp.close();
    }
  });

  it("filters by kind=task and kind=module", async () => {
    const { testApp, projectId } = await plannedWithSources();
    try {
      const taskOnly = await jsonRequest(testApp.app, `/api/projects/${projectId}/graph?kind=task`);
      expect(taskOnly.status).toBe(200);
      const taskBody = (await taskOnly.json()) as GraphBody;
      expect(taskBody.task).toBeDefined();
      expect(taskBody.module).toBeUndefined();

      const moduleOnly = await jsonRequest(
        testApp.app,
        `/api/projects/${projectId}/graph?kind=module`,
      );
      expect(moduleOnly.status).toBe(200);
      const moduleBody = (await moduleOnly.json()) as GraphBody;
      expect(moduleBody.module).toBeDefined();
      expect(moduleBody.task).toBeUndefined();
    } finally {
      testApp.close();
    }
  });

  it("reports truncation when more than 400 source files exist", async () => {
    const dir = tempDir("eka-graph-truncated-");
    mkdirSync(join(dir, "src"), { recursive: true });
    for (let index = 0; index < 401; index += 1) {
      writeFileSync(
        join(dir, "src", `f${String(index).padStart(3, "0")}.ts`),
        `export const value = ${index};\n`,
      );
    }
    const seeded = await seedPlan({ projectRoot: dir });
    const testApp = await createTestApp({ projectRoot: dir, homeDir: seeded.homeDir, init: false });
    try {
      const response = await jsonRequest(
        testApp.app,
        `/api/projects/${seeded.projectId}/graph?kind=module`,
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as GraphBody;
      expect(body.module?.truncated).toBe(true);
      expect(body.module?.nodeCount).toBe(400);
      expect(body.task).toBeUndefined();
    } finally {
      testApp.close();
    }
  });

  it("rejects an invalid kind with VALIDATION_ERROR", async () => {
    const { testApp, projectId } = await plannedWithSources();
    try {
      const response = await jsonRequest(
        testApp.app,
        `/api/projects/${projectId}/graph?kind=bogus`,
      );
      expect(response.status).toBe(400);
      expect((await readError(response)).error.code).toBe("VALIDATION_ERROR");
    } finally {
      testApp.close();
    }
  });

  it("requires auth on the graph route", async () => {
    const { testApp, projectId } = await plannedWithSources();
    try {
      const response = await testApp.app.request(`/api/projects/${projectId}/graph`);
      expect(response.status).toBe(401);
      expect((await readError(response)).error.code).toBe("AUTH_MISSING_TOKEN");
    } finally {
      testApp.close();
    }
  });
});
