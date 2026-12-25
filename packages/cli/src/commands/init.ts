import { basename, resolve } from "node:path";
import { isCancel, text } from "@clack/prompts";
import { initProject } from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import type { CliContext } from "../context";
import { writeHuman, writeJson } from "../context";
import { formatInitHuman } from "../render/output";

interface InitOptions {
  name?: string;
  idea?: string;
  outputLanguage?: string;
  template?: string;
}

function parseOutputLanguage(value: string | undefined): "en" | "id" | "auto" | undefined {
  if (value === undefined) return undefined;
  if (value === "en" || value === "id" || value === "auto") return value;
  throw new EkaError("VALIDATION_ERROR", `Invalid output language "${value}"`, {
    details: { issues: [`outputLanguage: expected en, id, or auto (received "${value}")`] },
    remediation: "Use --output-language en, id, or auto.",
  });
}

export function registerInitCommand(program: Command, ctx: CliContext): void {
  program
    .command("init [path]")
    .description("Initialize an ekatools project")
    .option("--name <name>", "project name (defaults to the directory name)")
    .option("--idea <text>", "product idea to plan")
    .option("--output-language <lang>", "en, id, or auto")
    .option("--template <id>", "project template preset id")
    .action(async (pathArg: string | undefined, opts: InitOptions) => {
      const rootPath = resolve(ctx.io.cwd, pathArg ?? ".");
      const name = (opts.name ?? basename(rootPath)).trim() || "project";
      let idea = opts.idea;
      if (idea === undefined && !ctx.json && process.stdin.isTTY && process.stdout.isTTY) {
        const answer = await text({
          message: "What do you want to build?",
          placeholder: "Describe your product idea",
        });
        if (!isCancel(answer) && answer.trim().length > 0) {
          idea = answer.trim();
        }
      }
      const outputLanguage = parseOutputLanguage(opts.outputLanguage);
      const result = await initProject({
        rootPath,
        name,
        ...(idea !== undefined ? { idea } : {}),
        ...(outputLanguage !== undefined ? { outputLanguage } : {}),
        ...(opts.template !== undefined ? { template: opts.template } : {}),
      });
      if (ctx.json) {
        writeJson(ctx, result);
      } else {
        writeHuman(ctx, formatInitHuman(result));
      }
    });
}
