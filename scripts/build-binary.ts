#!/usr/bin/env bun
import { mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
mkdirSync(join(root, "dist"), { recursive: true });

const result = Bun.spawnSync(
  ["bun", "build", "--compile", "packages/cli/src/index.ts", "--outfile", "dist/eka"],
  {
    cwd: root,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  },
);

if (result.exitCode !== 0) {
  console.error(`Failed to build dist/eka (exit code ${result.exitCode ?? "unknown"})`);
  process.exit(result.exitCode ?? 1);
}

const size = statSync(join(root, "dist", "eka")).size;
console.log(`Built dist/eka (${(size / (1024 * 1024)).toFixed(2)} MB)`);
