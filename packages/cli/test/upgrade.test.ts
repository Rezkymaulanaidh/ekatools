import { APP_VERSION, EkaError } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkForUpdate,
  compareVersions,
  executeUpgrade,
  isInstalledEkaBinary,
} from "../src/commands/upgrade";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

type FetchHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function fakeFetch(handler: FetchHandler): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface CheckOutput {
  current: string;
  latest: string;
  updateAvailable: boolean;
  newerInstalled: boolean;
  channel: string;
  installCommand: string;
}

interface RunOutput extends CheckOutput {
  dryRun: boolean;
  updated: boolean;
  installerOutput?: { stdout: string; stderr: string };
}

describe("upgrade helpers", () => {
  it("compares stable and prerelease versions with semver ordering", () => {
    expect(compareVersions("0.6.0", "0.7.0")).toBe(-1);
    expect(compareVersions("v0.6.0", "0.6.0")).toBe(0);
    expect(compareVersions("0.7.0", "0.7.0-beta.1")).toBe(1);
    expect(compareVersions("0.7.0-beta.1", "0.7.0-beta.2")).toBe(-1);
    expect(compareVersions("0.7.0-beta.2", "0.7.0-beta.10")).toBe(-1);
    expect(compareVersions("0.7.0-alpha", "0.7.0-beta")).toBe(-1);
    expect(compareVersions("0.7.0", "0.7.0+build.5")).toBe(0);
  });

  it("detects standalone installed binaries by executable name", () => {
    expect(isInstalledEkaBinary("/home/user/.local/bin/eka")).toBe(true);
    expect(isInstalledEkaBinary("C:\\Users\\user\\eka.exe")).toBe(true);
    expect(isInstalledEkaBinary("/usr/bin/bun")).toBe(false);
  });
});

describe("eka upgrade --check", () => {
  it("reports an available prerelease update and the install command", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse([
        { tag_name: "v9.9.9", prerelease: false, draft: false },
        { tag_name: "v9.9.10-beta.1", prerelease: true, draft: false },
        { tag_name: "v9.9.10", prerelease: true, draft: false },
      ]),
    );
    const result = await runEka(["upgrade", "--check", "--json"], {
      cwd: tempDir(),
      env: {},
      fetchImpl,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const output = parseJsonOutput<CheckOutput>(result.stdout);
    expect(calls).toEqual([
      "https://api.github.com/repos/Rezkymaulanaidh/ekatools/releases?per_page=100",
    ]);
    expect(output.current).toBe(APP_VERSION);
    expect(output.latest).toBe("9.9.10-beta.1");
    expect(output.updateAvailable).toBe(true);
    expect(output.newerInstalled).toBe(false);
    expect(output.channel).toBe("pre-release");
    expect(output.installCommand).toBe(
      "curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- upgrade --channel pre-release",
    );
  });

  it("reports up to date on the release channel using the latest stable endpoint", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      jsonResponse({ tag_name: `v${APP_VERSION}`, prerelease: false, draft: false }),
    );
    const result = await runEka(["upgrade", "--check", "--channel", "release", "--json"], {
      cwd: tempDir(),
      env: {},
      fetchImpl,
    });
    expect(result.code).toBe(0);
    const output = parseJsonOutput<CheckOutput>(result.stdout);
    expect(calls).toEqual([
      "https://api.github.com/repos/Rezkymaulanaidh/ekatools/releases/latest",
    ]);
    expect(output.channel).toBe("release");
    expect(output.latest).toBe(APP_VERSION);
    expect(output.updateAvailable).toBe(false);
    expect(output.newerInstalled).toBe(false);
    expect(output.installCommand).toContain("upgrade --channel release");
  });

  it("flags when the installed version is newer than the latest release", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ tag_name: "v0.0.1", prerelease: false }));
    const result = await runEka(["upgrade", "--check", "--channel", "stable", "--json"], {
      cwd: tempDir(),
      env: {},
      fetchImpl,
    });
    expect(result.code).toBe(0);
    const output = parseJsonOutput<CheckOutput>(result.stdout);
    expect(output.channel).toBe("release");
    expect(output.latest).toBe("0.0.1");
    expect(output.updateAvailable).toBe(false);
    expect(output.newerInstalled).toBe(true);
  });

  it("returns a clear validation error for an invalid channel without fetching", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse([]));
    const result = await runEka(["upgrade", "--check", "--channel", "nightly", "--json"], {
      cwd: tempDir(),
      env: {},
      fetchImpl,
    });
    expect(result.code).toBe(1);
    expect(calls).toEqual([]);
    const error = parseErrorOutput(result.stderr).error;
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.message).toContain("nightly");
  });

  it("reports GitHub failures as errors", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ message: "boom" }, 500));
    const result = await runEka(["upgrade", "--check", "--json"], {
      cwd: tempDir(),
      env: {},
      fetchImpl,
    });
    expect(result.code).toBe(2);
    const error = parseErrorOutput(result.stderr).error;
    expect(error.code).toBe("INTERNAL_ERROR");
    expect(error.message).toContain("HTTP 500");
  });

  it("reports a missing stable release with actionable remediation", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ message: "Not Found" }, 404));
    await expect(
      checkForUpdate({ channel: "release", fetchImpl, currentVersion: "0.6.0" }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: expect.stringContaining("No stable release"),
    });
  });
});

describe("eka upgrade execution", () => {
  it("allows --dry-run from source without executing the installer", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse([{ tag_name: "v9.0.0", prerelease: true, draft: false }]),
    );
    const result = await runEka(["upgrade", "--dry-run", "--json"], {
      cwd: tempDir(),
      env: {},
      fetchImpl,
    });
    expect(result.code).toBe(0);
    const output = parseJsonOutput<RunOutput>(result.stdout);
    expect(output.dryRun).toBe(true);
    expect(output.updated).toBe(false);
    expect(output.installerOutput).toBeUndefined();
    expect(output.installCommand).toContain("upgrade --channel pre-release");
  });

  it("refuses to execute an upgrade when running from source", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse([]));
    const result = await runEka(["upgrade", "--json"], {
      cwd: tempDir(),
      env: {},
      fetchImpl,
    });
    expect(result.code).toBe(1);
    expect(calls).toEqual([]);
    const error = parseErrorOutput(result.stderr).error;
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.message).toContain("installed standalone binary");
  });

  it("delegates an available update to the official install.sh command", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse([{ tag_name: "v9.0.0", prerelease: true, draft: false }]),
    );
    const commands: string[] = [];
    const output = await executeUpgrade({
      currentVersion: "0.6.0",
      channel: "pre-release",
      fetchImpl,
      installedBinary: () => true,
      runner: (command) => {
        commands.push(command);
        return { exitCode: 0, stdout: "installed 9.0.0\n", stderr: "" };
      },
    });
    expect(commands).toEqual([
      "curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- upgrade --channel pre-release",
    ]);
    expect(output.updated).toBe(true);
    expect(output.dryRun).toBe(false);
    expect(output.current).toBe("0.6.0");
    expect(output.latest).toBe("9.0.0");
    expect(output.installerOutput).toEqual({ stdout: "installed 9.0.0\n", stderr: "" });
  });

  it("skips the installer when already up to date", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse([{ tag_name: "v0.7.0", prerelease: true, draft: false }]),
    );
    let ran = false;
    const output = await executeUpgrade({
      currentVersion: "0.7.0",
      channel: "pre-release",
      fetchImpl,
      installedBinary: true,
      runner: () => {
        ran = true;
        return { exitCode: 0 };
      },
    });
    expect(ran).toBe(false);
    expect(output.updated).toBe(false);
    expect(output.updateAvailable).toBe(false);
    expect(output.newerInstalled).toBe(false);
  });

  it("refuses a newer installed version instead of downgrading", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse([{ tag_name: "v0.6.0", prerelease: true, draft: false }]),
    );
    let ran = false;
    let caught: unknown;
    try {
      await executeUpgrade({
        currentVersion: "0.7.0",
        channel: "pre-release",
        fetchImpl,
        installedBinary: true,
        runner: () => {
          ran = true;
          return { exitCode: 0 };
        },
      });
    } catch (error) {
      caught = error;
    }
    expect(ran).toBe(false);
    expect(caught).toBeInstanceOf(EkaError);
    expect((caught as EkaError).code).toBe("VALIDATION_ERROR");
    expect((caught as EkaError).message).toContain("newer than the latest");
    expect((caught as EkaError).remediation).toContain("downgrade");
  });

  it("surfaces installer failures with output details and remediation", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse([{ tag_name: "v9.0.0", prerelease: true, draft: false }]),
    );
    let caught: unknown;
    try {
      await executeUpgrade({
        currentVersion: "0.6.0",
        channel: "pre-release",
        fetchImpl,
        installedBinary: true,
        runner: () => ({ exitCode: 1, stdout: "", stderr: "checksum mismatch" }),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    const error = caught as EkaError;
    expect(error.code).toBe("INTERNAL_ERROR");
    expect(error.message).toContain("exit code 1");
    expect(error.details).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "checksum mismatch",
    });
    expect(error.remediation).toContain("install.sh");
  });
});
