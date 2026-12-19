import { startServer } from "@ekatools/server";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import type { CliContext } from "../context";
import { writeHuman, writeJson } from "../context";
import { defaultOpenBrowser, formatOpenUrl, resolveWebDistPath } from "../daemon";

interface OpenOptions {
  port?: string;
  open?: boolean;
}

function parsePort(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new EkaError("VALIDATION_ERROR", `Invalid port "${raw}"`, {
      remediation: "Use an integer port between 0 and 65535.",
    });
  }
  const port = Number.parseInt(raw, 10);
  if (port < 0 || port > 65535) {
    throw new EkaError("VALIDATION_ERROR", `Invalid port "${raw}"`, {
      remediation: "Use an integer port between 0 and 65535.",
    });
  }
  return port;
}

export function registerOpenCommand(program: Command, ctx: CliContext): void {
  program
    .command("open")
    .description("Start the local studio server and open it in a browser")
    .option("--port <port>", "port to listen on (default 4321)")
    .option("--no-open", "print the URL without launching a browser")
    .action(async (opts: OpenOptions) => {
      const port = parsePort(opts.port);
      const webDistPath = resolveWebDistPath({ cwd: ctx.io.cwd, env: ctx.io.env });
      const server = await startServer({
        projectRoot: ctx.io.cwd,
        env: ctx.io.env,
        homeDir: ctx.io.homeDir,
        ...(port !== undefined ? { port } : {}),
        ...(webDistPath !== undefined ? { webDistPath } : {}),
      });
      const url = formatOpenUrl(server.url, server.token);
      if (ctx.json) {
        writeJson(ctx, { url, port: server.port, token: server.token });
      } else {
        writeHuman(ctx, `eka studio ready at ${url}`);
      }
      const shouldOpen = opts.open !== false && !ctx.json;
      if (shouldOpen) {
        (ctx.io.openBrowser ?? defaultOpenBrowser)(url);
      }
      await new Promise<void>((resolve) => {
        const stop = () => resolve();
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      await server.stop();
    });
}
