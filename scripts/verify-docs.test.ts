import { describe, expect, it } from "vitest";
import {
  type CommandRegistry,
  extractBashBlocks,
  extractDocCommands,
  parseCommandRegistry,
  type SourceFile,
  validateCommand,
  validateMarkdown,
} from "./verify-docs";

const SAMPLE_SOURCE: SourceFile[] = [
  {
    path: "fake.ts",
    source: `
      program.command("init [path]").option("--name <name>", "name").option("--idea <text>", "idea");
      const config = program.command("config").description("config");
      config.command("set-key <provider> [key]").description("set key");
      config.command("list-keys").description("list keys");
      program.command("open").option("--port <port>", "port").option("--no-open", "no open");
      program.command("deploy").option("--provider <provider>", "provider").option("--yes", "yes");
      const deploy = program.command("deploy");
      deploy.command("rollback <id>").option("--yes", "yes");
    `,
  },
];

function registry(): CommandRegistry {
  return parseCommandRegistry(SAMPLE_SOURCE);
}

describe("extractBashBlocks", () => {
  it("extracts bash, sh and shell fences with line numbers", () => {
    const md = [
      "# Title",
      "",
      "```bash",
      "eka init",
      "```",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "```sh",
      "eka doctor",
      "```",
    ].join("\n");
    const blocks = extractBashBlocks(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.startLine).toBe(4);
    expect(blocks[0]?.content).toBe("eka init");
    expect(blocks[1]?.startLine).toBe(12);
    expect(blocks[1]?.content).toBe("eka doctor");
  });

  it("ignores non-shell fences", () => {
    const md = '```json\n{"a":1}\n```\n```\neka init\n```';
    expect(extractBashBlocks(md)).toHaveLength(0);
  });
});

describe("extractDocCommands", () => {
  it("collects eka invocations, strips prompts and env assignments", () => {
    const md = [
      "```bash",
      "$ eka init --name demo",
      "EKA_MODEL=openai/gpt-4.1 eka plan",
      "bun install",
      "# eka ignored",
      "```",
    ].join("\n");
    const commands = extractDocCommands(md);
    expect(commands.map((c) => c.argv)).toEqual([
      ["eka", "init", "--name", "demo"],
      ["eka", "plan"],
    ]);
    expect(commands[0]?.line).toBe(2);
    expect(commands[1]?.line).toBe(3);
  });

  it("splits chained commands and keeps quoted arguments intact", () => {
    const md = [
      "```bash",
      'eka init && eka plan --idea "Invoice app for freelancers"',
      "eka config set-key openai | cat",
      "```",
    ].join("\n");
    const commands = extractDocCommands(md);
    expect(commands).toHaveLength(3);
    expect(commands[1]?.argv).toEqual(["eka", "plan", "--idea", "Invoice app for freelancers"]);
    expect(commands[2]?.argv).toEqual(["eka", "config", "set-key", "openai"]);
  });

  it("ignores lines that do not invoke eka", () => {
    const md = "```bash\necho eka init\ncurl http://127.0.0.1:4321/api/health\n```";
    expect(extractDocCommands(md)).toHaveLength(0);
  });
});

describe("parseCommandRegistry", () => {
  it("registers top-level commands, subcommands and flags", () => {
    const reg = registry();
    expect(reg.get("init")?.flags.has("--name")).toBe(true);
    expect(reg.get("init")?.flags.has("--idea")).toBe(true);
    expect(reg.get("config")?.hasSubcommands).toBe(true);
    expect(reg.get("config set-key")?.flags.size).toBe(0);
    expect(reg.get("config list-keys")).toBeDefined();
    expect(reg.get("open")?.flags.has("--no-open")).toBe(true);
    expect(reg.get("deploy rollback")?.flags.has("--yes")).toBe(true);
  });
});

describe("parseCommandRegistry dynamic subcommands", () => {
  it("expands loop-registered commands from a literal actions array", () => {
    const dynamicSource: SourceFile[] = [
      {
        path: "dynamic.ts",
        source: `
          const continuous = program.command("continuous");
          continuous.command("status").action(() => {});
          const actions: Array<{ action: string; description: string }> = [
            { action: "start", description: "start" },
            { action: "stop", description: "stop" },
          ];
          for (const { action, description } of actions) {
            continuous.command(action).description(description).action(() => {});
          }
        `,
      },
    ];
    const reg = parseCommandRegistry(dynamicSource);
    expect(reg.get("continuous")?.hasSubcommands).toBe(true);
    expect(reg.get("continuous start")?.hasAction).toBe(true);
    expect(reg.get("continuous stop")?.hasAction).toBe(true);
    const result = validateMarkdown(
      "```bash\neka continuous status\neka continuous start\neka continuous stop\n```",
      reg,
      "doc.md",
    );
    expect(result.violations).toEqual([]);
  });
});

describe("validateCommand", () => {
  it("accepts known commands, subcommands and flags", () => {
    const reg = registry();
    const md = [
      "```bash",
      "eka init --name demo --idea 'An app'",
      "eka config set-key openai",
      "eka config list-keys",
      "eka open --port 4321 --no-open",
      "eka deploy --provider vercel --yes",
      "eka deploy rollback dpl_1 --yes",
      "eka --version",
      "```",
    ].join("\n");
    expect(validateMarkdown(md, reg, "doc.md").violations).toEqual([]);
  });

  it("reports unknown commands with file and line", () => {
    const reg = registry();
    const md = "```bash\neka frobnicate\n```";
    const result = validateMarkdown(md, reg, "doc.md");
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toMatchObject({
      file: "doc.md",
      line: 2,
      message: 'unknown command "eka frobnicate"',
    });
  });

  it("reports unknown flags", () => {
    const reg = registry();
    const md = "```bash\neka init --bogus\n```";
    const result = validateMarkdown(md, reg, "doc.md");
    expect(result.violations[0]?.message).toBe('unknown flag "--bogus" for "eka init"');
  });

  it("reports unknown subcommands and missing subcommands", () => {
    const reg = registry();
    const unknown = validateMarkdown("```bash\neka config nope\n```", reg, "doc.md");
    expect(unknown.violations[0]?.message).toBe('unknown subcommand "eka config nope"');
    const missing = validateMarkdown("```bash\neka config\n```", reg, "doc.md");
    expect(missing.violations[0]?.message).toBe('"eka config" requires a subcommand');
  });

  it("accepts --flag=value syntax and global flags", () => {
    const reg = registry();
    const md = "```bash\neka open --port=4321\neka init --json\n```";
    expect(validateMarkdown(md, reg, "doc.md").violations).toEqual([]);
  });

  it("rejects unknown global flags", () => {
    const reg = registry();
    const result = validateCommand(
      { line: 1, raw: "eka --nope", argv: ["eka", "--nope"] },
      reg,
      "doc.md",
    );
    expect(result[0]?.message).toBe('unknown global flag "--nope"');
  });
});
