import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const INSTALLER = fileURLToPath(new URL("../install.sh", import.meta.url));
const ASSETS = ["eka-linux-x64", "eka-linux-arm64", "eka-darwin-x64", "eka-darwin-arm64"];

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const FAKE_CURL = `#!/usr/bin/env bash
set -euo pipefail
out=""
url=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o|--output) out="$2"; shift 2 ;;
    --retry|--retry-delay|-H|--header) shift 2 ;;
    -fsSL|--fail|--silent|--show-error|--location|-f|-s|-S|-L) shift ;;
    https://*|http://*) url="$1"; shift ;;
    *) printf 'fake curl: unexpected arg %s\\n' "$1" >&2; exit 2 ;;
  esac
done
file=""
case "$url" in
  https://api.github.com/repos/*/releases/latest)
    file="$FAKE_FIXTURES/latest.json"
    ;;
  https://api.github.com/repos/*/releases\\?per_page=*)
    file="$FAKE_FIXTURES/releases.json"
    ;;
  https://github.com/*/releases/download/*)
    rel="\${url#*/releases/download/}"
    file="$FAKE_FIXTURES/downloads/$rel"
    ;;
  *)
    printf 'fake curl: unexpected URL %s\\n' "$url" >&2
    exit 22
    ;;
esac
if [ ! -f "$file" ]; then
  printf 'fake curl: 404 %s\\n' "$url" >&2
  exit 22
fi
if [ -n "$out" ]; then
  cat "$file" > "$out"
else
  cat "$file"
fi
`;

const FAKE_UNAME = `#!/usr/bin/env bash
case "\${1:-}" in
  -s) printf '%s\\n' "\${FAKE_UNAME_S:-Linux}" ;;
  -m) printf '%s\\n' "\${FAKE_UNAME_M:-x86_64}" ;;
  *) exec /usr/bin/uname "$@" ;;
esac
`;

interface Release {
  tag: string;
  prerelease: boolean;
}

interface Fixture {
  root: string;
  bin: string;
  fixtures: string;
  installDir: string;
  target: string;
}

function sha256(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function makeFixture(options: { releases: Release[]; latestTag?: string }): Fixture {
  const root = mkdtempSync(join(tmpdir(), "ekatools-install-test-"));
  dirs.push(root);
  const bin = join(root, "bin");
  const fixtures = join(root, "fixtures");
  const installDir = join(root, "bin-install");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(fixtures, "downloads"), { recursive: true });

  writeFileSync(join(bin, "curl"), FAKE_CURL);
  writeFileSync(join(bin, "uname"), FAKE_UNAME);
  chmodSync(join(bin, "curl"), 0o755);
  chmodSync(join(bin, "uname"), 0o755);

  writeFileSync(
    join(fixtures, "releases.json"),
    `${JSON.stringify(
      options.releases.map((release) => ({
        tag_name: release.tag,
        prerelease: release.prerelease,
        draft: false,
      })),
    )}\n`,
  );
  if (options.latestTag) {
    writeFileSync(
      join(fixtures, "latest.json"),
      `${JSON.stringify({ tag_name: options.latestTag, prerelease: false, draft: false })}\n`,
    );
  }

  for (const release of options.releases) {
    const releaseDir = join(fixtures, "downloads", release.tag);
    mkdirSync(releaseDir, { recursive: true });
    const version = release.tag.replace(/^v/, "");
    const binary = `#!/usr/bin/env bash\nprintf '%s\\n' '${version}'\n`;
    const sums: string[] = [];
    for (const asset of ASSETS) {
      writeFileSync(join(releaseDir, asset), binary);
      sums.push(`${sha256(binary)}  ${asset}`);
    }
    writeFileSync(join(releaseDir, "SHA256SUMS"), `${sums.join("\n")}\n`);
  }

  return { root, bin, fixtures, installDir, target: join(installDir, "eka") };
}

function install(
  fixture: Fixture,
  args: string[],
  env: Record<string, string> = {},
): { code: number; stdout: string; stderr: string } {
  const result = Bun.spawnSync(["bash", INSTALLER, ...args], {
    env: {
      ...process.env,
      HOME: fixture.root,
      TMPDIR: fixture.root,
      EKA_CHANNEL: "",
      EKA_INSTALL_DIR: "",
      FAKE_FIXTURES: fixture.fixtures,
      PATH: `${fixture.bin}:${process.env.PATH ?? ""}`,
      NO_COLOR: "1",
      ...env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function installedVersion(fixture: Fixture): string {
  const result = Bun.spawnSync([fixture.target, "--version"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
  return result.stdout.toString().trim();
}

const RELEASES: Release[] = [
  { tag: "v2.0.0-beta.1", prerelease: true },
  { tag: "v1.2.0", prerelease: false },
  { tag: "v1.1.0", prerelease: false },
  { tag: "v1.0.0", prerelease: false },
];

describe("install.sh", () => {
  it("installs the latest pre-release with checksum verification", () => {
    const fixture = makeFixture({ releases: RELEASES, latestTag: "v1.2.0" });
    const result = install(fixture, ["--channel", "pre-release", "--dir", fixture.installDir]);

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("Installing ekatools v2.0.0-beta.1 (eka-linux-x64)");
    expect(result.stdout).toContain("Version check: 2.0.0-beta.1");
    expect(existsSync(fixture.target)).toBe(true);
    expect(installedVersion(fixture)).toBe("2.0.0-beta.1");
  });

  it("selects the stable release and detects macOS arm64", () => {
    const fixture = makeFixture({ releases: RELEASES, latestTag: "v1.2.0" });
    const result = install(
      fixture,
      ["install", "--channel", "release", "--dir", fixture.installDir],
      { FAKE_UNAME_S: "Darwin", FAKE_UNAME_M: "arm64" },
    );

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("Installing ekatools v1.2.0 (eka-darwin-arm64)");
    expect(installedVersion(fixture)).toBe("1.2.0");
  });

  it("updates, upgrades, and downgrades using semantic version ordering", () => {
    const fixture = makeFixture({ releases: RELEASES, latestTag: "v1.2.0" });
    const common = ["--dir", fixture.installDir];

    const first = install(fixture, ["install", "--tag", "v1.0.0", ...common]);
    expect(first.code, first.stderr).toBe(0);
    expect(installedVersion(fixture)).toBe("1.0.0");

    const update = install(fixture, ["update", "--channel", "release", ...common]);
    expect(update.code, update.stderr).toBe(0);
    expect(update.stdout).toContain("Updating eka v1.0.0 -> v1.2.0");
    expect(installedVersion(fixture)).toBe("1.2.0");

    const again = install(fixture, ["upgrade", "--channel", "release", ...common]);
    expect(again.code, again.stderr).toBe(0);
    expect(again.stdout).toContain("Already up to date: v1.2.0");
    expect(again.stdout).not.toContain("Downloading");

    const downgrade = install(fixture, ["downgrade", "1.1.0", ...common]);
    expect(downgrade.code, downgrade.stderr).toBe(0);
    expect(downgrade.stdout).toContain("Downgrading eka v1.2.0 -> v1.1.0");
    expect(installedVersion(fixture)).toBe("1.1.0");

    const same = install(fixture, ["downgrade", "v1.1.0", ...common]);
    expect(same.code, same.stderr).toBe(0);
    expect(same.stdout).toContain("Already at v1.1.0");

    const newer = install(fixture, ["downgrade", "v2.0.0-beta.1", ...common]);
    expect(newer.code).not.toBe(0);
    expect(newer.stderr).toContain("is newer than installed v1.1.0");
    expect(installedVersion(fixture)).toBe("1.1.0");
  });

  it("reports when no stable release exists yet", () => {
    const fixture = makeFixture({
      releases: [{ tag: "v2.0.0-beta.1", prerelease: true }],
    });
    const result = install(fixture, ["--channel", "release", "--dir", fixture.installDir]);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("No stable release is available yet");
    expect(existsSync(fixture.target)).toBe(false);
  });

  it("refuses a mismatched checksum and leaves the existing install untouched", () => {
    const fixture = makeFixture({ releases: RELEASES, latestTag: "v1.2.0" });
    const first = install(fixture, ["install", "--tag", "v1.2.0", "--dir", fixture.installDir]);
    expect(first.code, first.stderr).toBe(0);
    writeFileSync(
      join(fixture.fixtures, "downloads", "v2.0.0-beta.1", "eka-linux-x64"),
      "tampered binary",
    );

    const result = install(fixture, ["--channel", "pre-release", "--dir", fixture.installDir]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("Checksum verification failed for eka-linux-x64");
    expect(installedVersion(fixture)).toBe("1.2.0");
  });

  it("rejects unsupported platforms and invalid channels", () => {
    const fixture = makeFixture({ releases: RELEASES, latestTag: "v1.2.0" });

    const windows = install(fixture, ["--channel", "pre-release", "--dir", fixture.installDir], {
      FAKE_UNAME_S: "Windows_NT",
    });
    expect(windows.code).not.toBe(0);
    expect(windows.stderr).toContain("Unsupported operating system");
    expect(windows.stderr).toContain("WSL");

    const channel = install(fixture, ["--channel", "nightly", "--dir", fixture.installDir]);
    expect(channel.code).not.toBe(0);
    expect(channel.stderr).toContain("Invalid channel 'nightly'");
  });
});
