#!/usr/bin/env bun
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

interface BuildOptions {
  target?: string;
  outfile: string;
}

function usage(): string {
  return `Usage: bun scripts/build-binary.ts [--target <bun-target>] [--outfile <path>]

Builds the web assets dependency check and compiles a standalone eka binary with
packages/web/dist embedded. Run \`bun run build:web\` first (or use \`bun run build\`).`;
}

function fail(message: string): never {
  console.error(`build-binary: ${message}`);
  process.exit(1);
}

function parseArgs(argv: string[]): BuildOptions {
  let target: string | undefined;
  let outfile = "dist/eka";
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "-h" || arg === "--help") {
      console.log(usage());
      process.exit(0);
    }
    if (arg === "--target" || arg === "--outfile") {
      const value = argv[index + 1];
      if (!value) fail(`${arg} requires a value.`);
      if (arg === "--target") target = value;
      else outfile = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--target=")) {
      target = arg.slice("--target=".length);
      if (!target) fail("--target requires a value.");
      continue;
    }
    if (arg.startsWith("--outfile=")) {
      outfile = arg.slice("--outfile=".length);
      if (!outfile) fail("--outfile requires a value.");
      continue;
    }
    fail(`Unknown argument: ${arg}\n\n${usage()}`);
  }
  return { ...(target !== undefined ? { target } : {}), outfile };
}

const root = resolve(import.meta.dir, "..");
const options = parseArgs(process.argv.slice(2));
const webDist = join(root, "packages", "web", "dist");
if (!existsSync(join(webDist, "index.html"))) {
  fail("packages/web/dist/index.html is missing. Run `bun run build:web` first.");
}

const outputPath = resolve(root, options.outfile);
mkdirSync(dirname(outputPath), { recursive: true });

const compileArgs = [
  "bun",
  "build",
  "--compile",
  "packages/cli/src/index.ts",
  "--asset",
  "packages/web/dist",
  "--outfile",
  outputPath,
];
if (options.target !== undefined) compileArgs.push(`--target=${options.target}`);

const result = Bun.spawnSync(compileArgs, {
  cwd: root,
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});

if (result.exitCode !== 0) {
  console.error(`Failed to build ${outputPath} (exit code ${result.exitCode ?? "unknown"})`);
  process.exit(result.exitCode ?? 1);
}

const size = statSync(outputPath).size;
const displayPath = relative(root, outputPath) || outputPath;
console.log(`Built ${displayPath} (${(size / (1024 * 1024)).toFixed(2)} MB)`);
