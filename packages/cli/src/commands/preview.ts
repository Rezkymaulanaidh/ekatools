import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import type { ApiClient, PreviewDtoLike } from "../lib/api";
import { SseParser } from "../lib/sse";
import { requireApiClient } from "./build";

const DEFAULT_START_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 500;

export interface PreviewStartOptions {
  task?: string;
  base?: boolean;
  project?: string;
  install?: boolean;
  app?: string;
}

function readProjectId(ctx: CliContext, explicit: string | undefined): string {
  if (explicit !== undefined && explicit.trim().length > 0) return explicit.trim();
  const path = join(ctx.io.cwd, ".ekatools", "project.json");
  if (!existsSync(path)) {
    throw new EkaError("VALIDATION_ERROR", "No project id: run `eka init` or pass --project", {
      remediation: "Run `eka init` first, or pass the project id with --project.",
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new EkaError("VALIDATION_ERROR", "Invalid .ekatools/project.json", {
      remediation: "Fix the project config or pass the project id with --project.",
    });
  }
  const id =
    typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>).id
      : undefined;
  if (typeof id !== "string" || id.length === 0) {
    throw new EkaError("VALIDATION_ERROR", "Missing project id in .ekatools/project.json", {
      remediation: "Fix the project config or pass the project id with --project.",
    });
  }
  return id;
}

export interface PreviewListOptions {
  taskId?: string;
}

export interface PreviewLogOptions {
  lines?: string;
  follow?: boolean;
}

export function formatPreviewsTable(rows: PreviewDtoLike[]): string {
  const header = ["ID", "TASK", "STATUS", "PORT", "URL"];
  const cells = rows.map((row) => [row.id, row.taskId, row.status, String(row.port), row.url]);
  const widths = header.map((column, index) =>
    Math.max(column.length, ...cells.map((row) => row[index]?.length ?? 0)),
  );
  const line = (values: string[]): string =>
    values
      .map((value, index) => value.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();
  const lines = [line(header), widths.map((width) => "-".repeat(width)).join("  ")];
  for (const row of cells) lines.push(line(row));
  return lines.join("\n");
}

async function waitForReady(
  client: ApiClient,
  preview: PreviewDtoLike,
  timeoutMs: number,
): Promise<PreviewDtoLike> {
  const deadline = Date.now() + timeoutMs;
  let current = preview;
  while (Date.now() < deadline) {
    if (
      current.status === "ready" ||
      current.status === "crashed" ||
      current.status === "stopped"
    ) {
      return current;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    current = (await client.getPreview(preview.id)).preview;
  }
  return current;
}

async function followPreviewEvents(
  ctx: CliContext,
  client: ApiClient,
  previewId: string,
): Promise<void> {
  const response = await client.streamPreviewEvents(previewId);
  if (!response.ok || response.body === null) {
    throw new EkaError(
      "STREAM_FAILED",
      `Preview event stream failed with status ${response.status}`,
      {},
    );
  }
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
      let payload: unknown = null;
      try {
        payload = JSON.parse(frame.data);
      } catch {
        payload = null;
      }
      if (ctx.json) {
        writeJson(ctx, payload ?? frame.data);
      } else if (
        typeof payload === "object" &&
        payload !== null &&
        typeof (payload as { status?: unknown }).status === "string"
      ) {
        writeHuman(ctx, `preview ${(payload as { status: string }).status}`);
      } else {
        writeHuman(ctx, frame.data);
      }
    }
  }
}

export function registerPreviewCommand(program: Command, ctx: CliContext): void {
  const preview = program
    .command("preview")
    .description("Start, stop and inspect live previews for task worktrees");

  preview
    .command("start")
    .description("Start a preview from a task worktree or the base branch")
    .option("--task <taskId>", "task id whose worktree is previewed")
    .option("--base", "preview the base branch from the project root", false)
    .option("--project <projectId>", "project id for --base (defaults to .ekatools/project.json)")
    .option("--install", "install dependencies before starting", false)
    .option("--app <appId>", "preview app id when the worktree has multiple apps")
    .action(async (opts: PreviewStartOptions) => {
      const hasTask = opts.task !== undefined && opts.task.trim().length > 0;
      if (opts.base === true && hasTask) {
        throw new EkaError("VALIDATION_ERROR", "Use either --task or --base, not both", {});
      }
      if (opts.base !== true && !hasTask) {
        throw new EkaError("VALIDATION_ERROR", "Pass --task <taskId> or --base", {});
      }
      const request = {
        ...(opts.install === true ? { installFirst: true } : {}),
        ...(opts.app !== undefined && opts.app.trim().length > 0 ? { appId: opts.app.trim() } : {}),
      };
      const client = requireApiClient(ctx);
      const { preview: started } =
        opts.base === true
          ? await client.startBasePreview(readProjectId(ctx, opts.project), request)
          : await client.startPreview(opts.task?.trim() ?? "", request);
      const ready = await waitForReady(client, started, DEFAULT_START_TIMEOUT_MS);
      if (ctx.json) {
        writeJson(ctx, ready);
        return;
      }
      if (ready.status === "ready") {
        writeHuman(ctx, `${pc.green("✓")} Preview ready: ${ready.url}`);
        writeHuman(ctx, `  framework ${ready.framework} on port ${ready.port}`);
      } else {
        writeHuman(
          ctx,
          `${pc.red("✗")} Preview ${ready.status} (${ready.id}) — check \`eka preview log ${ready.id}\``,
        );
      }
      if (ready.status === "crashed") {
        throw new EkaError("PREVIEW_CRASHED", `Preview ${ready.id} crashed`, {
          details: { previewId: ready.id },
        });
      }
    });

  preview
    .command("stop <previewId>")
    .description("Stop a running preview")
    .action(async (previewId: string) => {
      const client = requireApiClient(ctx);
      const { preview: stopped } = await client.stopPreview(previewId);
      if (ctx.json) {
        writeJson(ctx, stopped);
      } else {
        writeHuman(ctx, `${pc.green("✓")} Preview ${stopped.id} ${stopped.status}`);
      }
    });

  preview
    .command("status <previewId>")
    .description("Show the status of a preview")
    .action(async (previewId: string) => {
      const client = requireApiClient(ctx);
      const { preview: current } = await client.getPreview(previewId);
      if (ctx.json) {
        writeJson(ctx, current);
        return;
      }
      writeHuman(
        ctx,
        [
          `ID        ${current.id}`,
          `Task      ${current.taskId}`,
          `Status    ${current.status}`,
          `Framework ${current.framework}`,
          `Port      ${current.port}`,
          `URL       ${current.url}`,
        ].join("\n"),
      );
    });

  preview
    .command("list [taskId]")
    .description("List previews, optionally filtered by task")
    .action(async (taskId: string | undefined, _opts: PreviewListOptions) => {
      const client = requireApiClient(ctx);
      const { previews } = await client.listPreviews(taskId);
      if (ctx.json) {
        writeJson(ctx, { previews });
        return;
      }
      if (previews.length === 0) {
        writeHuman(ctx, "No previews running.");
        return;
      }
      writeHuman(ctx, formatPreviewsTable(previews));
    });

  preview
    .command("log <previewId>")
    .description("Print a preview log, optionally following it")
    .option("--lines <n>", "number of trailing lines to show")
    .option("--follow", "stream status events as they happen", false)
    .action(async (previewId: string, opts: PreviewLogOptions) => {
      const client = requireApiClient(ctx);
      const log = await client.previewLog(previewId, opts.lines);
      if (ctx.json) {
        writeJson(ctx, { previewId, log });
      } else if (log.length > 0) {
        writeHuman(ctx, log.replace(/\n$/, ""));
      }
      if (opts.follow === true) {
        await followPreviewEvents(ctx, client, previewId);
      }
    });
}
