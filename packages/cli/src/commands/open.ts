import { type ServerHandle, startServer } from "@ekatools/server";
import { classifyStudioHost, EkaError, type StudioHostMode, studioUrl } from "@ekatools/shared";
import type { Command } from "commander";
import type { CliContext } from "../context";
import { writeHuman, writeJson } from "../context";
import { defaultOpenBrowser, formatOpenUrl, resolveWebDistPath } from "../daemon";

interface OpenOptions {
  port?: string;
  host?: string;
  open?: boolean;
}

export interface OpenOutput {
  url: string;
  urls: Array<{ url: string; kind: "local" | "private" }>;
  host: string;
  mode: StudioHostMode;
  port: number;
  token: string;
}

export function parseOpenHost(
  flag: string | undefined,
  env: Record<string, string | undefined>,
): string {
  const raw = flag?.trim() || env.EKATOOLS_HOST?.trim() || "127.0.0.1";
  if (raw.toLowerCase() === "lan") return "lan";
  return classifyStudioHost(raw).host;
}

export function buildOpenOutput(
  server: Pick<ServerHandle, "url" | "urls" | "host" | "mode" | "port" | "token">,
): OpenOutput {
  return {
    url: formatOpenUrl(server.url, server.token),
    urls: server.urls.map((entry) => ({
      url: formatOpenUrl(entry.url, server.token),
      kind: entry.kind,
    })),
    host: server.host,
    mode: server.mode,
    port: server.port,
    token: server.token,
  };
}

export function formatOpenHuman(output: OpenOutput): string {
  const lines = [`eka studio ready at ${output.url}`];
  for (const entry of output.urls) {
    if (entry.url !== output.url) lines.push(`also available at ${entry.url}`);
  }
  if (output.mode === "private") {
    const base = studioUrl(output.host, output.port);
    lines.push(
      "Private network mode: use only a trusted Wi-Fi or hotspot.",
      "Anyone with this token URL can control the studio. Traffic is HTTP, not encrypted. Do not port-forward.",
      "Open the printed URL on your phone or another device on the same network.",
      `Other CLI commands: EKA_DAEMON_URL=${base} EKA_SESSION_TOKEN=${output.token}`,
    );
  }
  return lines.join("\n");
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
    .option("--host <host|lan>", "bind loopback, a private LAN IP, or lan (auto-detect)")
    .option("--no-open", "print the URL without launching a browser")
    .action(async (opts: OpenOptions) => {
      const port = parsePort(opts.port);
      const host = parseOpenHost(opts.host, ctx.io.env);
      const webDistPath = resolveWebDistPath({ cwd: ctx.io.cwd, env: ctx.io.env });
      const server = await startServer({
        projectRoot: ctx.io.cwd,
        env: ctx.io.env,
        homeDir: ctx.io.homeDir,
        host,
        ...(port !== undefined ? { port } : {}),
        ...(webDistPath !== undefined ? { webDistPath } : {}),
      });
      const output = buildOpenOutput(server);
      const url = output.url;
      if (ctx.json) {
        writeJson(ctx, output);
      } else {
        writeHuman(ctx, formatOpenHuman(output));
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
