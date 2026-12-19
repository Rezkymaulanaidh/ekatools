import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, readError } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

describe("config routes", () => {
  it("returns 404 before the project is initialized", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const response = await jsonRequest(app, "/api/config");
      expect(response.status).toBe(404);
      expect((await readError(response)).error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });

  it("reads and merges config updates into project.json", async () => {
    const { app, dir, init, close } = await createTestApp();
    try {
      const initial = await jsonRequest(app, "/api/config");
      expect(initial.status).toBe(200);
      const initialBody = (await initial.json()) as {
        config: {
          id: string;
          name: string;
          outputLanguage: string;
          budget: { tokensPerRun: number };
        };
      };
      expect(initialBody.config.id).toBe(init?.project.id);
      expect(initialBody.config.name).toBe("Invoice App");
      expect(initialBody.config.outputLanguage).toBe("en");

      const updated = await jsonRequest(app, "/api/config", {
        method: "PUT",
        body: {
          name: "Invoice Studio",
          outputLanguage: "id",
          model: { planner: "openai/gpt-4.1" },
          budget: { tokensPerRun: 150000 },
          policy: { mode: "strict" },
        },
      });
      expect(updated.status).toBe(200);
      const updatedBody = (await updated.json()) as {
        config: {
          name: string;
          outputLanguage: string;
          model: { planner: string | null; executor: string | null };
          budget: { tokensPerRun: number; usdPerDay: number };
          policy: { mode: string; allow: string[] };
        };
      };
      expect(updatedBody.config.name).toBe("Invoice Studio");
      expect(updatedBody.config.outputLanguage).toBe("id");
      expect(updatedBody.config.model).toEqual({
        planner: "openai/gpt-4.1",
        executor: null,
      });
      expect(updatedBody.config.budget.tokensPerRun).toBe(150000);
      expect(updatedBody.config.budget.usdPerDay).toBe(10);
      expect(updatedBody.config.policy.mode).toBe("strict");
      expect(updatedBody.config.policy.allow.length).toBeGreaterThan(0);

      const onDisk = JSON.parse(readFileSync(join(dir, ".ekatools", "project.json"), "utf8")) as {
        name: string;
        outputLanguage: string;
      };
      expect(onDisk.name).toBe("Invoice Studio");
      expect(onDisk.outputLanguage).toBe("id");

      const fetched = await jsonRequest(app, "/api/config");
      expect(((await fetched.json()) as { config: { name: string } }).config.name).toBe(
        "Invoice Studio",
      );
    } finally {
      close();
    }
  });

  it("rejects unknown fields and invalid values", async () => {
    const { app, close } = await createTestApp();
    try {
      const unknownField = await jsonRequest(app, "/api/config", {
        method: "PUT",
        body: { name: "Demo", unknown: true },
      });
      expect(unknownField.status).toBe(400);
      expect((await readError(unknownField)).error.code).toBe("VALIDATION_ERROR");

      const nestedUnknown = await jsonRequest(app, "/api/config", {
        method: "PUT",
        body: { budget: { tokensPerRun: 1000, nope: 1 } },
      });
      expect(nestedUnknown.status).toBe(400);

      const badEnum = await jsonRequest(app, "/api/config", {
        method: "PUT",
        body: { outputLanguage: "fr" },
      });
      expect(badEnum.status).toBe(400);

      const invalidMerged = await jsonRequest(app, "/api/config", {
        method: "PUT",
        body: { budget: { tokensPerRun: -5 } },
      });
      expect(invalidMerged.status).toBe(400);
      expect((await readError(invalidMerged)).error.code).toBe("VALIDATION_ERROR");
    } finally {
      close();
    }
  });
});
