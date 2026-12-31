import { APP_VERSION } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseErrorOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

describe("contract: CLI envelope", () => {
  it("prints the bare application version for --version and -v", async () => {
    for (const flag of ["--version", "-v"]) {
      const result = await runEka([flag], { cwd: tempDir(), env: {} });
      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(`${APP_VERSION}\n`);
      expect(result.stdout.replace(APP_VERSION, "<version>")).toMatchInlineSnapshot(`
        "<version>
        "
      `);
    }
  });

  it("writes --json errors as one stderr envelope with no stack trace", async () => {
    const result = await runEka(
      ["config", "set-key", "missing-provider", "secret-value", "--json"],
      { cwd: tempDir(), env: {} },
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    const body = parseErrorOutput(result.stderr);
    expect(Object.keys(body)).toEqual(["error"]);
    expect(Object.keys(body.error).sort()).toEqual(["code", "details", "message", "remediation"]);
    expect(body).toMatchInlineSnapshot(`
      {
        "error": {
          "code": "VALIDATION_ERROR",
          "details": {
            "supportedProviders": [
              "openai",
              "anthropic",
              "google",
              "openrouter",
              "groq",
              "mistral",
              "ollama",
            ],
          },
          "message": "Unknown provider "missing-provider"",
          "remediation": "Supported providers: openai, anthropic, google, openrouter, groq, mistral, ollama.",
        },
      }
    `);
  });
});
