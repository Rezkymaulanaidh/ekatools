import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGED_GITIGNORE_BLOCK } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  seedPlan,
  type TestApp,
  tempDir,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function git(dir: string, args: string[]): string {
  const proc = Bun.spawnSync(["git", "-C", dir, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

function makeIgnoredRepo(dir: string): void {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test User"]);
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  writeFileSync(join(dir, "README.md"), "# test\n");
  git(dir, ["add", ".gitignore", "README.md"]);
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
}

interface BoardTest {
  testApp: TestApp;
  projectId: string;
}

async function planned(): Promise<BoardTest> {
  const dir = tempDir("eka-board-");
  makeIgnoredRepo(dir);
  const seeded = await seedPlan({ projectRoot: dir });
  const testApp = await createTestApp({ projectRoot: dir, homeDir: seeded.homeDir, init: false });
  return { testApp, projectId: seeded.projectId };
}

describe("board route", () => {
  it("returns 404 for unknown and foreign projects", async () => {
    const first = await planned();
    try {
      const second = await planned();
      try {
        const unknown = await jsonRequest(second.testApp.app, "/api/projects/prj_unknown/board");
        expect(unknown.status).toBe(404);
        expect((await readError(unknown)).error.code).toBe("NOT_FOUND");

        const foreign = await jsonRequest(
          second.testApp.app,
          `/api/projects/${first.projectId}/board`,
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

  it("shows derived board statuses, blockers and progress", async () => {
    const { testApp, projectId } = await planned();
    try {
      const response = await jsonRequest(testApp.app, `/api/projects/${projectId}/board`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        projectId: string;
        counts: Record<string, number>;
        progress: { done: number; total: number; percent: number };
        tasks: Array<{ id: string; boardStatus: string; blockedBy: Array<{ id: string }> }>;
      };
      expect(body.projectId).toBe(projectId);
      expect(body.counts).toMatchObject({ backlog: 0, blocked: 2, ready: 1 });
      expect(body.progress).toEqual({ done: 0, total: 3, percent: 0 });
      expect(body.tasks[0]).toMatchObject({ id: "T-01", boardStatus: "ready" });
      expect(body.tasks[1]?.blockedBy.map((entry) => entry.id)).toEqual(["T-01"]);
      expect(body.tasks[2]?.blockedBy.map((entry) => entry.id)).toEqual(["T-02"]);
    } finally {
      testApp.close();
    }
  });

  it("moves a started task into review and unblocks nothing until it is done", async () => {
    const { testApp, projectId } = await planned();
    try {
      const started = await jsonRequest(testApp.app, "/api/tasks/T-01/start", {
        method: "POST",
        body: {},
      });
      expect(started.status).toBe(201);

      const board = await jsonRequest(testApp.app, `/api/projects/${projectId}/board`);
      expect(board.status).toBe(200);
      const body = (await board.json()) as {
        counts: Record<string, number>;
        tasks: Array<{ id: string; boardStatus: string }>;
      };
      expect(body.counts).toMatchObject({ review: 1, blocked: 2, ready: 0 });
      expect(body.tasks.map((task) => task.boardStatus)).toEqual(["review", "blocked", "blocked"]);
    } finally {
      testApp.close();
    }
  });

  it("requires auth on the board route", async () => {
    const { testApp, projectId } = await planned();
    try {
      const response = await testApp.app.request(`/api/projects/${projectId}/board`);
      expect(response.status).toBe(401);
      expect((await readError(response)).error.code).toBe("AUTH_MISSING_TOKEN");
    } finally {
      testApp.close();
    }
  });
});
