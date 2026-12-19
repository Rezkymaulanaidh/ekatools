import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function makeTempDir(prefix = "ekatools-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function removeDir(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

export function runGit(dir: string, args: string[]): string {
  const proc = Bun.spawnSync(["git", "-C", dir, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

export function makeGitRepo(dir: string, opts: { branch?: string } = {}): void {
  const branch = opts.branch ?? "main";
  runGit(dir, ["init", "-b", branch]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  runGit(dir, ["config", "user.name", "Test User"]);
  writeFileSync(join(dir, "README.md"), "# test\n");
  runGit(dir, ["add", "."]);
  runGit(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
}
