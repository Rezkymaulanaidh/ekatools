#!/usr/bin/env bun
/**
 * Verify that every `eka ...` command in docs/*.md exists in the CLI.
 *
 * The command/flag registry is derived from the CLI source:
 *   packages/cli/src/index.ts lists the registered command modules,
 *   each module's `.command(...)` / `.option(...)` / `.requiredOption(...)`
 *   calls define the command tree and flags.
 *
 * Usage: bun scripts/verify-docs.ts [--docs-dir docs]
 * Exit code 1 when a documented command or flag is unknown.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const CLI_INDEX = join(ROOT, "packages", "cli", "src", "index.ts");
const CLI_COMMANDS_DIR = join(ROOT, "packages", "cli", "src", "commands");

export const GLOBAL_FLAGS: readonly string[] = ["--json", "--version", "-v", "--help", "-h"];

export interface CommandSpec {
  /** Full command path, e.g. "config set-key" or "build". */
  path: string;
  /** Long/short flags accepted by this command (e.g. "--yes", "--no-open"). */
  flags: Set<string>;
  /** True when the command has registered subcommands. */
  hasSubcommands: boolean;
  /** True when the command itself defines an action (can be invoked bare). */
  hasAction: boolean;
}

export type CommandRegistry = Map<string, CommandSpec>;

export interface SourceFile {
  path: string;
  source: string;
}

export interface DocCommand {
  /** 1-based line number in the markdown file. */
  line: number;
  /** Raw command text (without the leading `$ ` prompt). */
  raw: string;
  /** Tokenized argv including the leading "eka". */
  argv: string[];
}

export interface DocViolation {
  file: string;
  line: number;
  command: string;
  message: string;
}

interface FencedBlock {
  /** 1-based line number of the first content line. */
  startLine: number;
  content: string;
}

const FENCE_OPEN = /^\s*```(bash|sh|shell)\s*$/;
const FENCE_CLOSE = /^\s*```\s*$/;

/** Extract fenced bash/sh/shell blocks with their starting line numbers. */
export function extractBashBlocks(markdown: string): FencedBlock[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: FencedBlock[] = [];
  let inBlock = false;
  let startLine = 0;
  let buffer: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!inBlock) {
      if (FENCE_OPEN.test(line)) {
        inBlock = true;
        startLine = index + 2;
        buffer = [];
      }
      continue;
    }
    if (FENCE_CLOSE.test(line)) {
      blocks.push({ startLine, content: buffer.join("\n") });
      inBlock = false;
      buffer = [];
      continue;
    }
    buffer.push(line);
  }
  return blocks;
}

/** Split a shell line into segments on &&, ||, ; and | outside quotes. */
function splitSegments(line: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] ?? "";
    if (quote !== null) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    const two = line.slice(index, index + 2);
    if (two === "&&" || two === "||") {
      segments.push(current);
      current = "";
      index += 1;
      continue;
    }
    if (char === ";" || char === "|") {
      segments.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  segments.push(current);
  return segments.map((segment) => segment.trim()).filter((segment) => segment.length > 0);
}

/** Tokenize a shell segment, honoring single and double quotes. */
export function tokenizeShell(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let hasToken = false;
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index] ?? "";
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      hasToken = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += char;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

/** Collect `eka ...` invocations from a fenced block. */
export function extractEkaCommands(block: FencedBlock): DocCommand[] {
  const commands: DocCommand[] = [];
  const lines = block.content.split(/\r?\n/);
  for (let offset = 0; offset < lines.length; offset += 1) {
    let line = (lines[offset] ?? "").trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    if (line.startsWith("$ ")) line = line.slice(2).trim();
    for (const segment of splitSegments(line)) {
      const tokens = tokenizeShell(segment);
      // Strip leading VAR=value environment assignments.
      let start = 0;
      while (start < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[start] ?? "")) {
        start += 1;
      }
      const argv = tokens.slice(start);
      if (argv[0] !== "eka") continue;
      commands.push({ line: block.startLine + offset, raw: segment, argv });
    }
  }
  return commands;
}

/** Extract every `eka` command from a markdown document. */
export function extractDocCommands(markdown: string): DocCommand[] {
  const commands: DocCommand[] = [];
  for (const block of extractBashBlocks(markdown)) {
    commands.push(...extractEkaCommands(block));
  }
  return commands;
}

function commandNameFromDeclaration(declaration: string): string {
  const first = declaration.trim().split(/\s+/)[0] ?? "";
  return first;
}

function optionFlagFromDeclaration(declaration: string): string | null {
  const match = /^(-{1,2}[A-Za-z0-9][A-Za-z0-9-]*)/.exec(declaration.trim());
  return match?.[1] ?? null;
}

/**
 * Parse command modules into a registry keyed by command path.
 * Handles `program.command("x")`, `const v = program.command("x")` and
 * `v.command("sub")`, attaching `.option(...)`/`.requiredOption(...)` to the
 * most recently declared command in the file.
 */
export function parseCommandRegistry(files: readonly SourceFile[]): CommandRegistry {
  const registry: CommandRegistry = new Map();
  for (const file of files) {
    const variables = new Map<string, string>();
    const loopVariables = new Map<string, string[]>();
    const actionArrays = new Map<string, string[]>();
    for (const arrayMatch of file.source.matchAll(
      /(?:const|let)\s+(\w+)[^=]*=\s*\[([\s\S]*?)\]\s*;/g,
    )) {
      const name = arrayMatch[1];
      const body = arrayMatch[2];
      if (name === undefined || body === undefined) continue;
      const actions = [...body.matchAll(/\baction\s*:\s*"([^"]+)"/g)]
        .map((match) => match[1])
        .filter((action): action is string => action !== undefined);
      if (actions.length > 0) actionArrays.set(name, actions);
    }
    for (const loopMatch of file.source.matchAll(
      /for\s*\(\s*const\s*\{\s*(\w+)\s*(?:,[^}]*)?\}\s+of\s+(\w+)\s*\)/g,
    )) {
      const variable = loopMatch[1];
      const arrayName = loopMatch[2];
      if (variable === undefined || arrayName === undefined) continue;
      const actions = actionArrays.get(arrayName);
      if (actions !== undefined) loopVariables.set(variable, actions);
    }
    let currentPath: string | null = null;
    const pattern =
      /(?:const|let)\s+(\w+)\s*=\s*program\s*\.command\(\s*"([^"]+)"\s*\)|program\s*\.command\(\s*"([^"]+)"\s*\)|(\w+)\s*\.command\(\s*"([^"]+)"\s*\)|\.(?:option|requiredOption)\(\s*"([^"]+)"|(\.action\()/g;
    for (const match of file.source.matchAll(pattern)) {
      if (match[1] !== undefined && match[2] !== undefined) {
        const name = commandNameFromDeclaration(match[2]);
        variables.set(match[1], name);
        currentPath = name;
        ensureSpec(registry, name);
      } else if (match[3] !== undefined) {
        const name = commandNameFromDeclaration(match[3]);
        currentPath = name;
        ensureSpec(registry, name);
      } else if (match[4] !== undefined && match[5] !== undefined) {
        const parent = variables.get(match[4]);
        if (parent !== undefined) {
          const name = commandNameFromDeclaration(match[5]);
          const path = `${parent} ${name}`;
          currentPath = path;
          ensureSpec(registry, path);
          const parentSpec = registry.get(parent);
          if (parentSpec !== undefined) parentSpec.hasSubcommands = true;
        }
      } else if (match[6] !== undefined && currentPath !== null) {
        const flag = optionFlagFromDeclaration(match[6]);
        if (flag !== null) registry.get(currentPath)?.flags.add(flag);
      } else if (match[7] !== undefined && currentPath !== null) {
        const spec = registry.get(currentPath);
        if (spec !== undefined) spec.hasAction = true;
      }
    }
    // Commander also accepts a variable in `.command(variable)` when it is
    // populated by iterating a literal array of `{ action: "..." }` entries.
    for (const dynamicMatch of file.source.matchAll(/(\w+)\s*\.command\(\s*(\w+)\s*\)/g)) {
      const parent = variables.get(dynamicMatch[1] ?? "");
      const actions = loopVariables.get(dynamicMatch[2] ?? "");
      if (parent === undefined || actions === undefined) continue;
      const parentSpec = registry.get(parent);
      if (parentSpec !== undefined) parentSpec.hasSubcommands = true;
      for (const action of actions) {
        const path = `${parent} ${action}`;
        ensureSpec(registry, path).hasAction = true;
      }
    }
  }
  return registry;
}

function ensureSpec(registry: CommandRegistry, path: string): CommandSpec {
  let spec = registry.get(path);
  if (spec === undefined) {
    spec = { path, flags: new Set(), hasSubcommands: false, hasAction: false };
    registry.set(path, spec);
  }
  return spec;
}

/** Read the CLI command modules referenced by packages/cli/src/index.ts. */
export function loadCliSources(): SourceFile[] {
  const indexSource = readFileSync(CLI_INDEX, "utf8");
  const imports = [
    ...new Set(
      [
        ...indexSource.matchAll(/from\s+"\.\/commands\/([A-Za-z0-9_-]+)"/g),
        ...indexSource.matchAll(/import\(\s*"\.\/commands\/([A-Za-z0-9_-]+)"\s*\)/g),
      ].map((match) => match[1] ?? ""),
    ),
  ];
  const files: SourceFile[] = [];
  for (const name of imports) {
    const path = join(CLI_COMMANDS_DIR, `${name}.ts`);
    files.push({ path, source: readFileSync(path, "utf8") });
  }
  return files;
}

export interface ValidationResult {
  ok: boolean;
  violations: DocViolation[];
}

/** Validate one extracted command against the registry. */
export function validateCommand(
  command: DocCommand,
  registry: CommandRegistry,
  file: string,
): DocViolation[] {
  const violations: DocViolation[] = [];
  const args = command.argv.slice(1);
  const first = args[0];
  if (first === undefined || first.startsWith("-")) {
    // `eka --version` / `eka --help` are global invocations.
    if (first !== undefined && !GLOBAL_FLAGS.includes(first)) {
      violations.push({
        file,
        line: command.line,
        command: command.raw,
        message: `unknown global flag "${first}"`,
      });
    }
    return violations;
  }
  const top = registry.get(first);
  if (top === undefined) {
    violations.push({
      file,
      line: command.line,
      command: command.raw,
      message: `unknown command "eka ${first}"`,
    });
    return violations;
  }
  let spec = top;
  let rest = args.slice(1);
  if (top.hasSubcommands) {
    const second = rest[0];
    if (second === undefined) {
      if (top.hasAction) {
        // Commands may define both an action and subcommands (for example
        // `eka plan` and `eka plan edit`). A bare invocation is valid.
        return violations;
      }
      violations.push({
        file,
        line: command.line,
        command: command.raw,
        message: `"eka ${first}" requires a subcommand`,
      });
      return violations;
    }
    if (!second.startsWith("-")) {
      const sub = registry.get(`${first} ${second}`);
      if (sub === undefined) {
        violations.push({
          file,
          line: command.line,
          command: command.raw,
          message: `unknown subcommand "eka ${first} ${second}"`,
        });
        return violations;
      }
      spec = sub;
      rest = rest.slice(1);
    }
  }
  for (const token of rest) {
    if (!token.startsWith("-") || token === "-") continue;
    const flag = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
    if (GLOBAL_FLAGS.includes(flag)) continue;
    if (!spec.flags.has(flag)) {
      violations.push({
        file,
        line: command.line,
        command: command.raw,
        message: `unknown flag "${flag}" for "eka ${spec.path}"`,
      });
    }
  }
  return violations;
}

/** Validate all `eka` commands in a markdown document. */
export function validateMarkdown(
  markdown: string,
  registry: CommandRegistry,
  file: string,
): ValidationResult {
  const violations: DocViolation[] = [];
  for (const command of extractDocCommands(markdown)) {
    violations.push(...validateCommand(command, registry, file));
  }
  return { ok: violations.length === 0, violations };
}

export interface VerifyOptions {
  docsDir: string;
  registry: CommandRegistry;
}

export interface VerifyReport {
  ok: boolean;
  files: string[];
  commandCount: number;
  violations: DocViolation[];
}

/** Verify every markdown file in a docs directory. */
export function verifyDocs(opts: VerifyOptions): VerifyReport {
  const entries = readdirSync(opts.docsDir)
    .filter((name) => name.endsWith(".md"))
    .sort();
  const violations: DocViolation[] = [];
  let commandCount = 0;
  for (const name of entries) {
    const file = join(opts.docsDir, name);
    const markdown = readFileSync(file, "utf8");
    commandCount += extractDocCommands(markdown).length;
    violations.push(...validateMarkdown(markdown, opts.registry, file).violations);
  }
  return { ok: violations.length === 0, files: entries, commandCount, violations };
}

function parseArgs(argv: string[]): { docsDir: string } {
  let docsDir = join(ROOT, "docs");
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--docs-dir") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--docs-dir requires a path");
      docsDir = resolve(process.cwd(), value);
      index += 1;
    } else if (arg?.startsWith("--docs-dir=")) {
      docsDir = resolve(process.cwd(), arg.slice("--docs-dir=".length));
    }
  }
  return { docsDir };
}

function main(): number {
  const { docsDir } = parseArgs(process.argv.slice(2));
  const registry = parseCommandRegistry(loadCliSources());
  const report = verifyDocs({ docsDir, registry });
  if (report.ok) {
    console.log(
      `verify-docs: ${report.commandCount} eka command(s) in ${report.files.length} file(s) OK`,
    );
    return 0;
  }
  for (const violation of report.violations) {
    console.error(`${violation.file}:${violation.line}: ${violation.message}`);
    console.error(`  ${violation.command}`);
  }
  console.error(`verify-docs: ${report.violations.length} violation(s)`);
  return 1;
}

if (import.meta.main) {
  process.exit(main());
}
