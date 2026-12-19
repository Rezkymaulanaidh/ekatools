import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseDotenv, readEnvFile, writeEnvVars } from "../../src/config/env-file";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-env-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("parseDotenv", () => {
  it("parses comments, blanks, export, quotes and skips invalid lines", () => {
    const content = [
      "# comment",
      "",
      "PLAIN=value",
      "export EXPORTED=yes",
      "SINGLE='quoted value'",
      'DOUBLE="line1\\nline2"',
      "INVALID LINE",
      "=nokey",
      "EMPTY=",
      "SPACED = trimmed ",
    ].join("\n");

    expect(parseDotenv(content)).toEqual({
      PLAIN: "value",
      EXPORTED: "yes",
      SINGLE: "quoted value",
      DOUBLE: "line1\nline2",
      EMPTY: "",
      SPACED: "trimmed",
    });
  });
});

describe("readEnvFile", () => {
  it("returns an empty object for a missing file", () => {
    const dir = tempDir();
    expect(readEnvFile(join(dir, "missing.env"))).toEqual({});
  });
});

describe("writeEnvVars", () => {
  it("creates parent directories, merges, removes null keys and sets mode 0600", () => {
    const dir = tempDir();
    const file = join(dir, "nested", "deeper", ".env.local");

    writeEnvVars(file, { OPENAI_API_KEY: "sk-one", PLAIN: "value" });
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readEnvFile(file)).toEqual({ OPENAI_API_KEY: "sk-one", PLAIN: "value" });

    writeEnvVars(file, { PLAIN: null, ANTHROPIC_API_KEY: "sk-ant" });
    expect(readEnvFile(file)).toEqual({
      ANTHROPIC_API_KEY: "sk-ant",
      OPENAI_API_KEY: "sk-one",
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    expect(lines).toEqual(['ANTHROPIC_API_KEY="sk-ant"', 'OPENAI_API_KEY="sk-one"']);
  });

  it("round-trips values with quotes, backslashes, commas and newlines", () => {
    const dir = tempDir();
    const file = join(dir, ".env.local");
    const tricky = 'he said "hi"\nnext\tline\\end';

    writeEnvVars(file, { TRICKY: tricky, OTHER: "a=b,c" });

    const parsed = readEnvFile(file);
    expect(parsed.TRICKY).toBe(tricky);
    expect(parsed.OTHER).toBe("a=b,c");
  });
});
