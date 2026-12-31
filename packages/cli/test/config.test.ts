import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { initProject } from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const KEY = "test-key-1234567890";

async function initialized(): Promise<{ dir: string; home: string }> {
  const dir = tempDir();
  const home = tempDir();
  await initProject({ rootPath: dir, name: "Config App", idea: "Manage invoices" });
  return { dir, home };
}

interface KeyStatus {
  provider: string;
  envKey: string;
  configured: boolean;
  source: string;
  masked: string | null;
}

describe("cli config commands", () => {
  it("stores a provider key with mode 0600 and prints only the mask", async () => {
    const { dir, home } = await initialized();
    const result = await runEka(["config", "set-key", "openai", KEY, "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain(KEY);
    const body = parseJsonOutput<{
      provider: string;
      masked: string;
      storage: string;
      fallbackReason?: string;
    }>(result.stdout);
    expect(body.provider).toBe("openai");
    expect(body.masked).toContain("test");
    expect(body.masked).toContain("(len 19)");
    expect(body.storage).toBe("env");
    expect(body.fallbackReason).toContain("unavailable");

    const envPath = join(dir, ".ekatools", ".env.local");
    expect(existsSync(envPath)).toBe(true);
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(envPath, "utf8")).toContain(KEY);
  });

  it("lists provider key statuses as a masked json array", async () => {
    const { dir, home } = await initialized();
    await runEka(["config", "set-key", "openai", KEY, "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    const result = await runEka(["config", "list-keys", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain(KEY);
    const statuses = parseJsonOutput<KeyStatus[]>(result.stdout);
    expect(Array.isArray(statuses)).toBe(true);
    expect(statuses).toHaveLength(7);
    const openai = statuses.find((status) => status.provider === "openai");
    expect(openai?.configured).toBe(true);
    expect(openai?.masked).toContain("test");
  });

  it("accepts EKA_KEY for non-interactive key input", async () => {
    const { dir, home } = await initialized();
    const result = await runEka(["config", "set-key", "anthropic", "--json"], {
      cwd: dir,
      homeDir: home,
      env: { EKA_KEY: "env-key-123456789" },
    });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain("env-key-123456789");
    expect(readFileSync(join(dir, ".ekatools", ".env.local"), "utf8")).toContain(
      "env-key-123456789",
    );
  });

  it("removes a stored key", async () => {
    const { dir, home } = await initialized();
    await runEka(["config", "set-key", "openai", KEY, "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    const removed = await runEka(["config", "remove-key", "openai", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(removed.code).toBe(0);
    expect(parseJsonOutput<{ provider: string; removed: boolean }>(removed.stdout)).toEqual({
      provider: "openai",
      removed: true,
    });
    expect(readFileSync(join(dir, ".ekatools", ".env.local"), "utf8")).not.toContain(KEY);

    const again = await runEka(["config", "remove-key", "openai", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(again.code).toBe(0);
    expect(parseJsonOutput<{ removed: boolean }>(again.stdout).removed).toBe(false);
  });

  it("rejects an unknown provider", async () => {
    const { dir, home } = await initialized();
    const result = await runEka(["config", "set-key", "nope", KEY, "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(result.code).toBe(1);
    expect(parseErrorOutput(result.stderr).error.code).toBe("VALIDATION_ERROR");
  });

  it("gets and sets nested config values", async () => {
    const { dir, home } = await initialized();
    const setLanguage = await runEka(["config", "set", "outputLanguage", "id", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(setLanguage.code).toBe(0);
    expect(parseJsonOutput<{ outputLanguage: string }>(setLanguage.stdout).outputLanguage).toBe(
      "id",
    );

    const setModel = await runEka(["config", "set", "model.planner", "openai/gpt-4.1", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(setModel.code).toBe(0);

    const setBudget = await runEka(["config", "set", "budget.tokensPerRun", "12345", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(setBudget.code).toBe(0);

    const getModel = await runEka(["config", "get", "model.planner", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(getModel.code).toBe(0);
    expect(parseJsonOutput<string>(getModel.stdout)).toBe("openai/gpt-4.1");

    const getBudget = await runEka(["config", "get", "budget.tokensPerRun", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(parseJsonOutput<number>(getBudget.stdout)).toBe(12345);

    const getAll = await runEka(["config", "get", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    const config = parseJsonOutput<{
      outputLanguage: string;
      model: { planner: string | null };
      budget: { tokensPerRun: number };
    }>(getAll.stdout);
    expect(config.outputLanguage).toBe("id");
    expect(config.model.planner).toBe("openai/gpt-4.1");
    expect(config.budget.tokensPerRun).toBe(12345);

    const listed = await runEka(["config", "list", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(listed.code).toBe(0);
    expect(parseJsonOutput<{ outputLanguage: string }>(listed.stdout).outputLanguage).toBe("id");

    const onDisk = JSON.parse(readFileSync(join(dir, ".ekatools", "project.json"), "utf8")) as {
      model: { planner: string | null };
    };
    expect(onDisk.model.planner).toBe("openai/gpt-4.1");
  });

  it("rejects invalid config values", async () => {
    const { dir, home } = await initialized();
    const invalidEnum = await runEka(["config", "set", "outputLanguage", "fr", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(invalidEnum.code).toBe(1);
    expect(parseErrorOutput(invalidEnum.stderr).error.code).toBe("VALIDATION_ERROR");

    const unknownPath = await runEka(["config", "get", "model.missing", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(unknownPath.code).toBe(1);
  });

  it("requires an initialized project", async () => {
    const cwd = tempDir();
    const result = await runEka(["config", "get", "--json"], { cwd, env: {} });
    expect(result.code).toBe(1);
    expect(parseErrorOutput(result.stderr).error.code).toBe("NOT_FOUND");
  });
});
