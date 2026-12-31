import { initProject } from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => cleanupDirs());

describe("eka queue", () => {
  it("lists an empty merge queue with --json", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Queue", idea: "Queue merges" });
    const result = await runEka(["queue", "--json"], { cwd: dir, homeDir: home, env: {} });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(parseJsonOutput<unknown[]>(result.stdout)).toEqual([]);
  });
});
