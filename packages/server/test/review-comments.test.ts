import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ReviewCommentDto, TaskDiff } from "@ekatools/shared";
import { MANAGED_GITIGNORE_BLOCK } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, readError, seedPlan, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function git(dir: string, args: string[]): void {
  const proc = Bun.spawnSync(["git", "-C", dir, ...args], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
  }
}

function makeRepo(dir: string): void {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test User"]);
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  writeFileSync(join(dir, "README.md"), "# test\n");
  git(dir, ["add", ".gitignore", "README.md"]);
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
}

function writeRel(base: string, rel: string, content: string): void {
  const target = join(base, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

async function planned() {
  const dir = tempDir("eka-review-");
  makeRepo(dir);
  const seeded = await seedPlan({ projectRoot: dir });
  const testApp = await createTestApp({ projectRoot: dir, homeDir: seeded.homeDir, init: false });
  const started = await jsonRequest(testApp.app, "/api/tasks/T-01/start", {
    method: "POST",
    body: {},
  });
  expect(started.status).toBe(201);
  const body = (await started.json()) as { worktree: { worktreePath: string } };
  return { testApp, worktree: body.worktree.worktreePath };
}

describe("review comment routes", () => {
  it("creates, lists, resolves and deletes inline comments", async () => {
    const { testApp, worktree } = await planned();
    try {
      writeRel(worktree, "src/invoice.ts", "export const total = 1;\n");
      const diff = (await (
        await jsonRequest(testApp.app, "/api/tasks/T-01/diff")
      ).json()) as TaskDiff;
      const hunk = diff.files.find((file) => file.path === "src/invoice.ts")?.hunks[0];
      expect(hunk).toBeTruthy();

      const created = await jsonRequest(testApp.app, "/api/tasks/T-01/comments", {
        method: "POST",
        body: {
          filePath: "src/invoice.ts",
          hunkId: hunk?.id,
          line: 2,
          body: "Rename this value",
        },
      });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as { comment: ReviewCommentDto };
      expect(createdBody.comment).toMatchObject({
        taskId: "T-01",
        filePath: "src/invoice.ts",
        hunkId: hunk?.id,
        line: 2,
        body: "Rename this value",
        author: "user",
        resolved: false,
        stale: false,
      });

      const listed = await jsonRequest(testApp.app, "/api/tasks/T-01/comments");
      expect(listed.status).toBe(200);
      const listedBody = (await listed.json()) as { comments: ReviewCommentDto[] };
      expect(listedBody.comments.map((comment) => comment.id)).toEqual([createdBody.comment.id]);

      const patched = await jsonRequest(
        testApp.app,
        `/api/tasks/T-01/comments/${createdBody.comment.id}`,
        { method: "PATCH", body: { resolved: true, body: "Updated note" } },
      );
      expect(patched.status).toBe(200);
      const patchedBody = (await patched.json()) as { comment: ReviewCommentDto };
      expect(patchedBody.comment).toMatchObject({
        resolved: true,
        body: "Updated note",
      });

      const deleted = await jsonRequest(
        testApp.app,
        `/api/tasks/T-01/comments/${createdBody.comment.id}`,
        { method: "DELETE" },
      );
      expect(deleted.status).toBe(200);
      expect(await deleted.json()).toEqual({ deleted: true, id: createdBody.comment.id });
      const after = await jsonRequest(testApp.app, "/api/tasks/T-01/comments");
      expect(((await after.json()) as { comments: ReviewCommentDto[] }).comments).toEqual([]);
    } finally {
      testApp.close();
    }
  });

  it("marks comments stale when the diff hunk changes and rejects cross-task access", async () => {
    const { testApp, worktree } = await planned();
    try {
      writeRel(worktree, "src/invoice.ts", "export const total = 1;\n");
      const diff = (await (
        await jsonRequest(testApp.app, "/api/tasks/T-01/diff")
      ).json()) as TaskDiff;
      const hunkId = diff.files.find((file) => file.path === "src/invoice.ts")?.hunks[0]?.id;
      const created = await jsonRequest(testApp.app, "/api/tasks/T-01/comments", {
        method: "POST",
        body: { filePath: "src/invoice.ts", hunkId, body: "Check this" },
      });
      const comment = ((await created.json()) as { comment: ReviewCommentDto }).comment;

      const wrongTask = await jsonRequest(testApp.app, `/api/tasks/T-02/comments/${comment.id}`, {
        method: "PATCH",
        body: { resolved: true },
      });
      expect(wrongTask.status).toBe(404);
      expect((await readError(wrongTask)).error.code).toBe("NOT_FOUND");

      writeRel(worktree, "src/invoice.ts", "export const total = 2;\nexport const tax = 1;\n");
      const listed = await jsonRequest(testApp.app, "/api/tasks/T-01/comments");
      const comments = ((await listed.json()) as { comments: ReviewCommentDto[] }).comments;
      expect(comments[0]?.stale).toBe(true);
    } finally {
      testApp.close();
    }
  });

  it("validates comment payloads", async () => {
    const { testApp } = await planned();
    try {
      const response = await jsonRequest(testApp.app, "/api/tasks/T-01/comments", {
        method: "POST",
        body: { filePath: "../escape", body: "" },
      });
      expect(response.status).toBe(400);
      expect((await readError(response)).error.code).toBe("VALIDATION_ERROR");
    } finally {
      testApp.close();
    }
  });
});
