import {
  listTasks,
  moduleMapMermaid,
  progressSummary,
  scanModuleMap,
  taskGraphMermaid,
} from "@ekatools/core";
import {
  EkaError,
  type GraphKind,
  type GraphResponse,
  type TaskArtifact,
  type TaskDto,
} from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

interface GraphCommandOptions {
  kind?: string;
  format?: string;
}

function toTaskArtifact(task: TaskDto): TaskArtifact {
  const priority = task.priority === 1 || task.priority === 3 ? task.priority : 2;
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    dependsOn: task.dependsOn,
    requirementIds: task.requirementIds,
    acceptance: task.acceptance,
    filesHint: task.filesHint,
    priority,
    estimateRuns: task.estimateRuns,
  };
}

function parseKind(raw: string): GraphKind {
  if (raw === "task" || raw === "module" || raw === "both") return raw;
  throw new EkaError("VALIDATION_ERROR", `Invalid graph kind "${raw}"`, {
    details: { issues: [`kind: expected task, module or both (received "${raw}")`] },
    remediation: "Use --kind task, --kind module or --kind both.",
  });
}

function parseFormat(raw: string): "mermaid" | "json" {
  if (raw === "mermaid" || raw === "json") return raw;
  throw new EkaError("VALIDATION_ERROR", `Invalid graph format "${raw}"`, {
    details: { issues: [`format: expected mermaid or json (received "${raw}")`] },
    remediation: "Use --format mermaid or --format json.",
  });
}

async function renderGraph(
  ctx: CliContext,
  kind: GraphKind,
  format: "mermaid" | "json",
): Promise<void> {
  const opened = openProjectContext(ctx);
  try {
    const project = opened.project.project;
    const response: GraphResponse = {};
    if (kind === "task" || kind === "both") {
      const tasks = await listTasks(opened.project.dbHandle.db, project.id);
      response.task = {
        mermaid: taskGraphMermaid(tasks.map(toTaskArtifact)),
        progress: progressSummary(tasks),
      };
    }
    if (kind === "module" || kind === "both") {
      const map = await scanModuleMap(opened.project.rootPath);
      response.module = {
        mermaid: moduleMapMermaid(map),
        nodeCount: map.nodes.length,
        edgeCount: map.edges.length,
        truncated: map.truncated,
      };
    }
    if (ctx.json || format === "json") {
      writeJson(ctx, response);
      return;
    }
    const blocks: string[] = [];
    if (response.task) {
      blocks.push("## Task graph", "", "```mermaid", response.task.mermaid, "```");
    }
    if (response.module) {
      blocks.push("## Module map", "", "```mermaid", response.module.mermaid, "```");
    }
    writeHuman(ctx, blocks.join("\n\n"));
  } finally {
    opened.close();
  }
}

export function registerGraphCommand(program: Command, ctx: CliContext): void {
  const graph = program
    .command("graph")
    .description("Render the task dependency graph and module map as Mermaid")
    .option("--kind <kind>", "task, module or both", "both")
    .option("--format <format>", "mermaid or json", "mermaid")
    .action(async (opts: GraphCommandOptions) => {
      const kind = parseKind(opts.kind ?? "both");
      const format = parseFormat(opts.format ?? "mermaid");
      await renderGraph(ctx, kind, format);
    });

  graph
    .command("tasks")
    .description("Render the task dependency graph")
    .option("--format <format>", "mermaid or json", "mermaid")
    .action(async (_opts: unknown, command: Command) => {
      const merged = command.optsWithGlobals() as { format?: string };
      await renderGraph(ctx, "task", parseFormat(merged.format ?? "mermaid"));
    });
}
