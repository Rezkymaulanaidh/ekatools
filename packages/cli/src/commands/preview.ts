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
  install?: boolean;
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
    .description("Start a preview from a task worktree")
    .requiredOption("--task <taskId>", "task id whose worktree is previewed")
    .option("--install", "install dependencies before starting", false)
    .action(async (opts: PreviewStartOptions) => {
      const taskId = opts.task;
      if (taskId === undefined || taskId.trim().length === 0) {
        throw new EkaError("VALIDATION_ERROR", "task id is required", {});
      }
      const client = requireApiClient(ctx);
      const { preview: started } = await client.startPreview(taskId.trim(), {
        ...(opts.install === true ? { installFirst: true } : {}),
      });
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
