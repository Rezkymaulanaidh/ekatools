import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import {
  deleteEnvVar,
  generateEnvExample,
  getEnvValues,
  listEnvVars,
  requiredEnvMissing,
  setEnvVar,
} from "../../src/deploy/env-store";
import { makeTempDir, removeDir } from "../helpers";

const handles: DbHandle[] = [];
const dirs: string[] = [];

function freshDb(): DbHandle {
  const dir = makeTempDir("eka-env-store-");
  dirs.push(dir);
  const handle = createDb(join(dir, "state.db"));
  runMigrations(handle.raw);
  const now = new Date().toISOString();
  handle.raw
    .query(
      "INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("prj_1", "Demo", dir, now, now);
  handles.push(handle);
  return handle;
}

function freshHome(): string {
  const dir = makeTempDir("eka-env-home-");
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("setEnvVar / listEnvVars", () => {
  it("stores an encrypted value and lists only a masked value", async () => {
    const homeDir = freshHome();
    const handle = freshDb();
    const record = await setEnvVar(
      handle.db,
      { projectId: "prj_1", key: "DATABASE_URL", value: "postgres://user:pass@host/db" },
      { homeDir },
    );
    expect(record).toMatchObject({
      projectId: "prj_1",
      key: "DATABASE_URL",
      provider: null,
      environment: null,
    });
    expect(record.maskedValue).toBe("post…t/db");
    const raw = handle.raw.query("SELECT value_enc FROM env_vars WHERE id = ?").get(record.id) as {
      value_enc: string;
    };
    expect(raw.value_enc).not.toContain("postgres://");
    const listed = await listEnvVars(handle.db, "prj_1", undefined, { homeDir });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.maskedValue).toBe(record.maskedValue);
    expect(JSON.stringify(listed)).not.toContain("postgres://user:pass");
  });

  it("decrypts for deploy injection with the same machine key", async () => {
    const homeDir = freshHome();
    const handle = freshDb();
    await setEnvVar(
      handle.db,
      { projectId: "prj_1", key: "API_TOKEN", value: "tok-abcdef123456", provider: "vercel" },
      { homeDir },
    );
    const values = await getEnvValues(
      handle.db,
      { projectId: "prj_1", provider: "vercel" },
      { homeDir },
    );
    expect(values).toEqual({ API_TOKEN: "tok-abcdef123456" });
    await expect(
      getEnvValues(handle.db, { projectId: "prj_1" }, { homeDir: freshHome() }),
    ).rejects.toThrow();
  });

  it("scopes by provider and environment", async () => {
    const homeDir = freshHome();
    const handle = freshDb();
    await setEnvVar(
      handle.db,
      { projectId: "prj_1", key: "API_URL", value: "https://prod.example.com" },
      { homeDir },
    );
    await setEnvVar(
      handle.db,
      {
        projectId: "prj_1",
        key: "API_URL",
        value: "https://preview.example.com",
        provider: "vercel",
        environment: "preview",
      },
      { homeDir },
    );
    await setEnvVar(
      handle.db,
      {
        projectId: "prj_1",
        key: "API_URL",
        value: "https://netlify.example.com",
        provider: "netlify",
        environment: "production",
      },
      { homeDir },
    );
    const all = await listEnvVars(handle.db, "prj_1", undefined, { homeDir });
    expect(all).toHaveLength(3);
    const netlify = await listEnvVars(handle.db, "prj_1", { provider: "netlify" }, { homeDir });
    expect(netlify.map((row) => row.environment)).toEqual(["production"]);
    const preview = await listEnvVars(
      handle.db,
      "prj_1",
      {
        provider: "vercel",
        environment: "preview",
      },
      { homeDir },
    );
    expect(preview).toHaveLength(1);
    expect(preview[0]?.provider).toBe("vercel");
    const previewValues = await getEnvValues(
      handle.db,
      { projectId: "prj_1", provider: "vercel", environment: "preview" },
      { homeDir },
    );
    expect(previewValues).toEqual({ API_URL: "https://preview.example.com" });
    const globalValues = await getEnvValues(
      handle.db,
      { projectId: "prj_1", provider: "vercel" },
      { homeDir },
    );
    expect(globalValues).toEqual({ API_URL: "https://preview.example.com" });
  });

  it("upserts on the same project + key + provider + environment", async () => {
    const homeDir = freshHome();
    const handle = freshDb();
    const first = await setEnvVar(
      handle.db,
      { projectId: "prj_1", key: "TOKEN", value: "old-value-123456", provider: "vercel" },
      { homeDir },
    );
    const second = await setEnvVar(
      handle.db,
      { projectId: "prj_1", key: "TOKEN", value: "new-value-654321", provider: "vercel" },
      { homeDir },
    );
    expect(second.id).toBe(first.id);
    expect(second.maskedValue).toBe("new-…4321");
    const values = await getEnvValues(
      handle.db,
      { projectId: "prj_1", provider: "vercel" },
      { homeDir },
    );
    expect(values).toEqual({ TOKEN: "new-value-654321" });
    expect(await listEnvVars(handle.db, "prj_1", undefined, { homeDir })).toHaveLength(1);
  });

  it("round-trips an empty value", async () => {
    const homeDir = freshHome();
    const handle = freshDb();
    const record = await setEnvVar(
      handle.db,
      { projectId: "prj_1", key: "EMPTY_VAR", value: "" },
      { homeDir },
    );
    expect(record.maskedValue).toBe("");
    expect(await getEnvValues(handle.db, { projectId: "prj_1" }, { homeDir })).toEqual({
      EMPTY_VAR: "",
    });
  });

  it("prefers a scoped value over the project-wide default for the same key", async () => {
    const homeDir = freshHome();
    const handle = freshDb();
    await setEnvVar(
      handle.db,
      { projectId: "prj_1", key: "API_URL", value: "https://default" },
      { homeDir },
    );
    await setEnvVar(
      handle.db,
      {
        projectId: "prj_1",
        key: "API_URL",
        value: "https://scoped",
        provider: "vercel",
        environment: "production",
      },
      { homeDir },
    );
    const values = await getEnvValues(
      handle.db,
      { projectId: "prj_1", provider: "vercel", environment: "production" },
      { homeDir },
    );
    expect(values).toEqual({ API_URL: "https://scoped" });
  });

  it("rejects empty keys", async () => {
    const handle = freshDb();
    await expect(
      setEnvVar(handle.db, { projectId: "prj_1", key: "  ", value: "x" }, { homeDir: freshHome() }),
    ).rejects.toThrow();
  });
});

describe("deleteEnvVar", () => {
  it("removes the var from the next lookup", async () => {
    const homeDir = freshHome();
    const handle = freshDb();
    const record = await setEnvVar(
      handle.db,
      { projectId: "prj_1", key: "TO_DELETE", value: "value-123456" },
      { homeDir },
    );
    expect(await deleteEnvVar(handle.db, record.id)).toBe(true);
    expect(await deleteEnvVar(handle.db, record.id)).toBe(false);
    expect(await listEnvVars(handle.db, "prj_1", undefined, { homeDir })).toEqual([]);
    expect(await getEnvValues(handle.db, { projectId: "prj_1" }, { homeDir })).toEqual({});
  });
});

describe("generateEnvExample", () => {
  it("lists keys without values, deduplicated and sorted", async () => {
    const homeDir = freshHome();
    const handle = freshDb();
    await setEnvVar(
      handle.db,
      { projectId: "prj_1", key: "Z_TOKEN", value: "z-value-123456", provider: "vercel" },
      { homeDir },
    );
    await setEnvVar(
      handle.db,
      { projectId: "prj_1", key: "A_URL", value: "https://a.example.com" },
      { homeDir },
    );
    await setEnvVar(
      handle.db,
      {
        projectId: "prj_1",
        key: "Z_TOKEN",
        value: "z-preview-123456",
        provider: "netlify",
        environment: "preview",
      },
      { homeDir },
    );
    const example = await generateEnvExample(handle.db, "prj_1");
    expect(example).toBe("A_URL=\nZ_TOKEN=\n");
    expect(example).not.toContain("z-value");
    expect(example).not.toContain("example.com");
  });

  it("returns an empty string when no vars exist", async () => {
    const handle = freshDb();
    expect(await generateEnvExample(handle.db, "prj_1")).toBe("");
  });
});

describe("requiredEnvMissing", () => {
  it("lists required keys that are absent or empty", () => {
    expect(
      requiredEnvMissing("prj_1", ["A", "B", "C"], { A: "set", B: "", C: "also-set" }),
    ).toEqual(["B"]);
    expect(requiredEnvMissing("prj_1", ["A"], {})).toEqual(["A"]);
    expect(requiredEnvMissing("prj_1", [], {})).toEqual([]);
  });
});
