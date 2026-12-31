import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  comparePlanVariants,
  computeTraceabilityMatrix,
  diffPrdVersions,
  editTaskDependencies,
  generateAdrs,
  getArtifactByKind,
  importPlanContent,
  listAdrsForProject,
  listPlanVariantsForProject,
  mergeTasks,
  openProject,
  pickPlanVariant,
  planProject,
  type SplitTaskPiece,
  savePlanVariant,
  splitTask,
  updateAdrStatusForProject,
  updateArtifactContent,
  updateTaskTags,
} from "@ekatools/core";
import { type AdrStatus, EkaError, type TaskComplexity, type TaskRisk } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import type { CliContext } from "../context";
import { writeHuman, writeJson } from "../context";
import { formatPlanHuman } from "../render/output";

type EditableArtifact = "prd" | "stack" | "tasks";

function parseArtifactKind(raw: string): EditableArtifact {
  if (raw === "prd" || raw === "stack" || raw === "tasks") return raw;
  throw new EkaError("VALIDATION_ERROR", `Unknown artifact "${raw}"`, {
    details: { issues: [`artifact: expected prd, stack or tasks (received "${raw}")`] },
    remediation: "Use `eka plan edit prd`, `eka plan edit stack` or `eka plan edit tasks`.",
  });
}

function splitEditorCommand(raw: string): string[] {
  const parts: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of raw.matchAll(pattern)) {
    const value = match[1] ?? match[2] ?? match[3] ?? "";
    if (value.length > 0) parts.push(value);
  }
  return parts;
}

const TAG_VALUES = new Set(["low", "medium", "high"]);
const ADR_STATUSES = new Set(["proposed", "accepted", "rejected", "superseded"]);
const IMPORT_KINDS = new Set(["auto", "prd", "stack", "tasks"]);

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parsePositiveInt(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed) || Number.parseInt(trimmed, 10) < 1) {
    throw new EkaError("VALIDATION_ERROR", `${flag} must be a positive integer`, {
      details: { issues: [`${flag}: received "${raw}"`] },
    });
  }
  return Number.parseInt(trimmed, 10);
}

function parseTagOption(raw: string | undefined, flag: string): TaskRisk | null | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim().toLowerCase();
  if (value === "none") return null;
  if (TAG_VALUES.has(value)) return value as TaskRisk;
  throw new EkaError("VALIDATION_ERROR", `${flag} must be low, medium, high, or none`, {
    details: { issues: [`${flag}: received "${raw}"`] },
  });
}

function parseAdrStatus(raw: string | undefined): AdrStatus | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim().toLowerCase();
  if (ADR_STATUSES.has(value)) return value as AdrStatus;
  throw new EkaError(
    "VALIDATION_ERROR",
    "--status must be proposed, accepted, rejected, or superseded",
    { details: { issues: [`status: received "${raw}"`] } },
  );
}

function planningOpts(ctx: CliContext) {
  return { env: ctx.io.env, homeDir: ctx.io.homeDir };
}

function parseSplitPieces(opts: { pieces?: string; titles?: string }): SplitTaskPiece[] {
  if (opts.pieces !== undefined && opts.pieces.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(opts.pieces);
    } catch (error) {
      throw new EkaError("VALIDATION_ERROR", "--pieces must be valid JSON", {
        remediation: error instanceof Error ? error.message : undefined,
      });
    }
    if (!Array.isArray(parsed)) {
      throw new EkaError("VALIDATION_ERROR", "--pieces must be a JSON array", {
        remediation: 'Example: --pieces \'[{"title":"First part"},{"title":"Second part"}]\'',
      });
    }
    return parsed.map((entry, index) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw new EkaError("VALIDATION_ERROR", `Piece ${index + 1} must be an object`, {});
      }
      const record = entry as Record<string, unknown>;
      if (typeof record.title !== "string" || record.title.trim().length === 0) {
        throw new EkaError("VALIDATION_ERROR", `Piece ${index + 1} requires a title`, {});
      }
      return record as unknown as SplitTaskPiece;
    });
  }
  if (opts.titles !== undefined && opts.titles.trim().length > 0) {
    const titles = splitCsv(opts.titles);
    if (titles.length === 0) {
      throw new EkaError("VALIDATION_ERROR", "--titles requires at least one title", {});
    }
    return titles.map((title) => ({ title }));
  }
  throw new EkaError("VALIDATION_ERROR", "split requires --pieces or --titles", {
    remediation: 'Use `--titles "First part,Second part"` or `--pieces <json-array>`.',
  });
}

interface PlanCommandOptions {
  model?: string;
  regenerate?: boolean;
  idea?: string;
}

export function registerPlanCommand(program: Command, ctx: CliContext): void {
  const plan = program
    .command("plan")
    .description("Generate PRD, stack, and tasks for the project")
    .option("--model <provider/model>", "override the planner model")
    .option("--regenerate", "regenerate existing artifacts", false)
    .option("--idea <text>", "override the stored project idea");
  plan.action(async (opts: PlanCommandOptions) => {
    const result = await planProject({
      projectRoot: ctx.io.cwd,
      env: ctx.io.env,
      homeDir: ctx.io.homeDir,
      ...(opts.model !== undefined ? { model: opts.model } : {}),
      ...(opts.idea !== undefined ? { idea: opts.idea } : {}),
      regenerate: opts.regenerate ?? false,
      ...(ctx.io.llmFactory ? { llmFactory: ctx.io.llmFactory } : {}),
      onProgress: (stage) => {
        if (!ctx.json) {
          writeHuman(ctx, pc.dim(`… generating ${stage}`));
        }
      },
    });
    if (ctx.json) {
      writeJson(ctx, result);
    } else {
      writeHuman(ctx, formatPlanHuman(result));
    }
  });

  plan
    .command("edit <artifact>")
    .description("Edit a plan artifact (prd, stack or tasks) in $EDITOR")
    .action(async (artifactName: string) => {
      const kind = parseArtifactKind(artifactName);
      const opened = openProject(ctx.io.cwd, { env: ctx.io.env, homeDir: ctx.io.homeDir });
      let rootPath: string;
      let content: unknown;
      try {
        rootPath = opened.rootPath;
        const artifact = await getArtifactByKind(opened.dbHandle.db, opened.project.id, kind);
        if (!artifact) {
          throw new EkaError("NOT_FOUND", `${kind} artifact not found`, {
            remediation: "Generate a plan first with `eka plan`.",
          });
        }
        content = artifact.content;
      } finally {
        opened.dbHandle.close();
      }

      const editorRaw = ctx.io.env.EDITOR ?? ctx.io.env.VISUAL ?? "";
      if (editorRaw.trim().length === 0) {
        throw new EkaError("VALIDATION_ERROR", "EDITOR is not set", {
          remediation: "Set $EDITOR (for example `export EDITOR=vim`) and retry.",
        });
      }
      const editor = splitEditorCommand(editorRaw);
      const command = editor[0];
      if (command === undefined) {
        throw new EkaError("VALIDATION_ERROR", "EDITOR is not set", {
          remediation: "Set $EDITOR (for example `export EDITOR=vim`) and retry.",
        });
      }

      const tempDir = mkdtempSync(join(tmpdir(), "ekatools-plan-edit-"));
      const filePath = join(tempDir, `${kind}.json`);
      try {
        writeFileSync(filePath, `${JSON.stringify(content, null, 2)}\n`, "utf8");
        const childEnv: Record<string, string> = {};
        for (const [key, value] of Object.entries({ ...process.env, ...ctx.io.env })) {
          if (value !== undefined) childEnv[key] = value;
        }
        const spawned = spawnSync(command, [...editor.slice(1), filePath], {
          stdio: "inherit",
          env: childEnv,
        });
        if (spawned.error !== undefined) {
          throw new EkaError("INTERNAL_ERROR", `Could not launch editor: ${spawned.error.message}`);
        }
        if (spawned.status !== 0) {
          throw new EkaError(
            "VALIDATION_ERROR",
            `Editor exited with status ${spawned.status ?? "unknown"}`,
            {
              remediation: "Fix the artifact file in the editor and retry.",
            },
          );
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(readFileSync(filePath, "utf8"));
        } catch (error) {
          throw new EkaError("VALIDATION_ERROR", `Edited ${kind} artifact is not valid JSON`, {
            remediation: error instanceof Error ? error.message : undefined,
          });
        }
        const updated = await updateArtifactContent(rootPath, kind, parsed, {
          env: ctx.io.env,
          homeDir: ctx.io.homeDir,
        });
        if (ctx.json) {
          writeJson(ctx, {
            artifact: updated.artifact,
            staleTaskIds: updated.staleTaskIds,
          });
        } else {
          const lines = [
            `✓ Updated ${kind} to v${updated.artifact.currentVersion}`,
            `  Tasks: ${updated.tasks?.length ?? 0}`,
          ];
          if (updated.staleTaskIds.length > 0) {
            lines.push(`  Stale tasks: ${updated.staleTaskIds.join(", ")}`);
          }
          writeHuman(ctx, lines.join("\n"));
        }
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  plan
    .command("traceability")
    .description("Show requirement-to-task traceability matrix")
    .action(async () => {
      const matrix = await computeTraceabilityMatrix(ctx.io.cwd, planningOpts(ctx));
      if (ctx.json) {
        writeJson(ctx, matrix);
        return;
      }
      const lines = [
        `Traceability: ${matrix.coveredRequirements}/${matrix.totalRequirements} requirements covered`,
      ];
      for (const requirement of matrix.requirements) {
        lines.push(
          `${requirement.covered ? "✓" : "✗"} ${requirement.requirementId} ${requirement.statement}${requirement.taskIds.length > 0 ? ` → ${requirement.taskIds.join(", ")}` : " → (no tasks)"}`,
        );
      }
      if (matrix.uncoveredRequirements.length > 0) {
        lines.push(`Uncovered: ${matrix.uncoveredRequirements.join(", ")}`);
      }
      if (matrix.tasksWithoutRequirements.length > 0) {
        lines.push(`Tasks without requirements: ${matrix.tasksWithoutRequirements.join(", ")}`);
      }
      writeHuman(ctx, lines.join("\n"));
    });

  plan
    .command("diff")
    .description("Diff two versions of the PRD artifact")
    .option("--from <version>", "older PRD version")
    .option("--to <version>", "newer PRD version")
    .action(async (opts: { from?: string; to?: string }) => {
      const from = parsePositiveInt(opts.from, "--from");
      const to = parsePositiveInt(opts.to, "--to");
      const diff = await diffPrdVersions(
        ctx.io.cwd,
        { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) },
        planningOpts(ctx),
      );
      if (ctx.json) {
        writeJson(ctx, diff);
        return;
      }
      const lines = [
        `PRD diff v${diff.fromVersion} → v${diff.toVersion}`,
        `  Added requirements: ${diff.added.length > 0 ? diff.added.join(", ") : "none"}`,
        `  Removed requirements: ${diff.removed.length > 0 ? diff.removed.join(", ") : "none"}`,
        `  Changed requirements: ${diff.changed.length > 0 ? diff.changed.join(", ") : "none"}`,
        `  Lines: +${diff.lineChanges.added} -${diff.lineChanges.removed}`,
      ];
      writeHuman(ctx, lines.join("\n"));
    });

  plan
    .command("variants")
    .description("List saved plan variants")
    .action(async () => {
      const variants = await listPlanVariantsForProject(ctx.io.cwd, planningOpts(ctx));
      if (ctx.json) {
        writeJson(ctx, { variants });
        return;
      }
      if (variants.length === 0) {
        writeHuman(ctx, "No plan variants saved.");
        return;
      }
      for (const variant of variants) {
        const label = variant.label ? ` ${variant.label}` : "";
        writeHuman(ctx, `${variant.name}${label} [${variant.status}] ${variant.summary}`);
      }
    });

  plan
    .command("variant-save <name>")
    .description("Save the current plan as a named variant")
    .option("--label <label>", "short label for the variant")
    .option("--summary <summary>", "summary shown in variant listings")
    .action(async (name: string, opts: { label?: string; summary?: string }) => {
      const variant = await savePlanVariant(
        ctx.io.cwd,
        name,
        {
          ...(opts.label !== undefined ? { label: opts.label } : {}),
          ...(opts.summary !== undefined ? { summary: opts.summary } : {}),
        },
        planningOpts(ctx),
      );
      if (ctx.json) {
        writeJson(ctx, { variant });
      } else {
        writeHuman(ctx, `✓ Saved plan variant "${variant.name}"`);
      }
    });

  plan
    .command("variant-compare <left> <right>")
    .description("Compare two saved plan variants")
    .action(async (left: string, right: string) => {
      const comparison = await comparePlanVariants(ctx.io.cwd, left, right, planningOpts(ctx));
      if (ctx.json) {
        writeJson(ctx, comparison);
        return;
      }
      const lines = [
        `Compare ${comparison.left.name} → ${comparison.right.name}`,
        `  Requirements added: ${comparison.requirements.added.length > 0 ? comparison.requirements.added.join(", ") : "none"}`,
        `  Requirements removed: ${comparison.requirements.removed.length > 0 ? comparison.requirements.removed.join(", ") : "none"}`,
        `  Requirements changed: ${comparison.requirements.changed.length > 0 ? comparison.requirements.changed.join(", ") : "none"}`,
        `  Tasks: ${comparison.tasks.leftCount} → ${comparison.tasks.rightCount} (added: ${comparison.tasks.added.length > 0 ? comparison.tasks.added.join(", ") : "none"}; removed: ${comparison.tasks.removed.length > 0 ? comparison.tasks.removed.join(", ") : "none"}; changed: ${comparison.tasks.changed.length > 0 ? comparison.tasks.changed.join(", ") : "none"})`,
      ];
      writeHuman(ctx, lines.join("\n"));
    });

  plan
    .command("variant-pick <name>")
    .description("Apply a saved plan variant as the current plan")
    .action(async (name: string) => {
      const result = await pickPlanVariant(ctx.io.cwd, name, planningOpts(ctx));
      if (ctx.json) {
        writeJson(ctx, result);
      } else {
        writeHuman(ctx, `✓ Selected plan variant "${result.variant.name}"`);
      }
    });

  plan
    .command("import <file>")
    .description("Import a plan artifact from JSON or Markdown")
    .option("--kind <kind>", "artifact kind: auto, prd, stack, or tasks", "auto")
    .action(async (file: string, opts: { kind: string }) => {
      const kindRaw = opts.kind.trim().toLowerCase();
      if (!IMPORT_KINDS.has(kindRaw)) {
        throw new EkaError("VALIDATION_ERROR", "--kind must be auto, prd, stack, or tasks", {
          details: { issues: [`kind: received "${opts.kind}"`] },
        });
      }
      let content: string;
      try {
        content = readFileSync(resolve(ctx.io.cwd, file), "utf8");
      } catch (error) {
        throw new EkaError("NOT_FOUND", `Plan import file not found: ${file}`, {
          remediation: error instanceof Error ? error.message : "Check the file path and retry.",
        });
      }
      const imported = await importPlanContent(
        ctx.io.cwd,
        content,
        { kind: kindRaw as "auto" | "prd" | "stack" | "tasks" },
        planningOpts(ctx),
      );
      if (ctx.json) {
        writeJson(ctx, imported);
      } else {
        const lines = [
          `✓ Imported ${imported.kind} as v${imported.artifact.currentVersion}`,
          `  Tasks: ${imported.tasks.length}`,
        ];
        if (imported.staleTaskIds.length > 0) {
          lines.push(`  Stale tasks: ${imported.staleTaskIds.join(", ")}`);
        }
        writeHuman(ctx, lines.join("\n"));
      }
    });

  plan
    .command("split <taskId>")
    .description("Split a planning task into smaller tasks")
    .option("--pieces <json>", "JSON array of task pieces")
    .option("--titles <titles>", "comma-separated titles for new pieces")
    .action(async (taskId: string, opts: { pieces?: string; titles?: string }) => {
      const pieces = parseSplitPieces(opts);
      const result = await splitTask(ctx.io.cwd, taskId, pieces, planningOpts(ctx));
      if (ctx.json) {
        writeJson(ctx, result);
      } else {
        writeHuman(
          ctx,
          `✓ Split ${taskId} into ${result.newTaskIds.length > 0 ? result.newTaskIds.join(", ") : "no tasks"}`,
        );
      }
    });

  plan
    .command("merge <taskIds>")
    .description("Merge two or more planning tasks")
    .option("--id <id>", "id for the merged task")
    .option("--title <title>", "title for the merged task")
    .option("--description <description>", "description for the merged task")
    .action(
      async (taskIdsRaw: string, opts: { id?: string; title?: string; description?: string }) => {
        const taskIds = splitCsv(taskIdsRaw);
        const result = await mergeTasks(
          ctx.io.cwd,
          taskIds,
          {
            ...(opts.id !== undefined ? { id: opts.id.trim() } : {}),
            ...(opts.title !== undefined ? { title: opts.title } : {}),
            ...(opts.description !== undefined ? { description: opts.description } : {}),
          },
          planningOpts(ctx),
        );
        if (ctx.json) {
          writeJson(ctx, result);
        } else {
          writeHuman(
            ctx,
            `✓ Merged ${result.removedTaskIds.join(", ")} into ${result.mergedTaskId}`,
          );
        }
      },
    );

  plan
    .command("depends <taskId>")
    .description("Edit task dependencies")
    .option("--add <ids>", "comma-separated dependency ids to add")
    .option("--remove <ids>", "comma-separated dependency ids to remove")
    .option("--set <ids>", "comma-separated dependency ids to set")
    .action(async (taskId: string, opts: { add?: string; remove?: string; set?: string }) => {
      if (opts.add === undefined && opts.remove === undefined && opts.set === undefined) {
        throw new EkaError("VALIDATION_ERROR", "depends requires --add, --remove, or --set", {
          remediation: "Example: `eka plan depends T-02 --add T-01`.",
        });
      }
      const edit = {
        ...(opts.add !== undefined ? { add: splitCsv(opts.add) } : {}),
        ...(opts.remove !== undefined ? { remove: splitCsv(opts.remove) } : {}),
        ...(opts.set !== undefined ? { set: splitCsv(opts.set) } : {}),
      };
      const result = await editTaskDependencies(ctx.io.cwd, taskId, edit, planningOpts(ctx));
      if (ctx.json) {
        writeJson(ctx, result);
      } else {
        const task = result.tasks.find((candidate) => candidate.id === taskId);
        writeHuman(
          ctx,
          `✓ Updated dependencies for ${taskId}: ${task && task.dependsOn.length > 0 ? task.dependsOn.join(", ") : "none"}`,
        );
      }
    });

  plan
    .command("tag <taskId>")
    .description("Set risk and complexity tags for a task")
    .option("--risk <level>", "risk tag: low, medium, high, or none")
    .option("--complexity <level>", "complexity tag: low, medium, high, or none")
    .action(async (taskId: string, opts: { risk?: string; complexity?: string }) => {
      const risk = parseTagOption(opts.risk, "--risk");
      const complexity = parseTagOption(opts.complexity, "--complexity");
      if (risk === undefined && complexity === undefined) {
        throw new EkaError("VALIDATION_ERROR", "tag requires --risk and/or --complexity", {
          remediation: "Example: `eka plan tag T-01 --risk high --complexity medium`.",
        });
      }
      const result = await updateTaskTags(
        ctx.io.cwd,
        taskId,
        {
          ...(risk !== undefined ? { risk } : {}),
          ...(complexity !== undefined ? { complexity: complexity as TaskComplexity | null } : {}),
        },
        planningOpts(ctx),
      );
      if (ctx.json) {
        writeJson(ctx, result);
      } else {
        writeHuman(
          ctx,
          `✓ Tagged ${taskId}: risk=${result.task.risk ?? "none"}, complexity=${result.task.complexity ?? "none"}`,
        );
      }
    });

  plan
    .command("adr")
    .description("Generate architecture decision records from the stack or a decision")
    .option("--title <title>", "ADR title")
    .option("--decision <text>", "single decision to record")
    .option("--context <text>", "ADR context")
    .option("--consequences <text>", "ADR consequences")
    .option("--task <taskId>", "link the ADR to a task")
    .option("--status <status>", "proposed, accepted, rejected, or superseded")
    .action(
      async (opts: {
        title?: string;
        decision?: string;
        context?: string;
        consequences?: string;
        task?: string;
        status?: string;
      }) => {
        const status = parseAdrStatus(opts.status);
        const adrs = await generateAdrs(
          ctx.io.cwd,
          {
            ...(opts.title !== undefined ? { title: opts.title } : {}),
            ...(opts.decision !== undefined ? { decision: opts.decision } : {}),
            ...(opts.context !== undefined ? { context: opts.context } : {}),
            ...(opts.consequences !== undefined ? { consequences: opts.consequences } : {}),
            ...(opts.task !== undefined ? { taskId: opts.task } : {}),
            ...(status !== undefined ? { status } : {}),
          },
          planningOpts(ctx),
        );
        if (ctx.json) {
          writeJson(ctx, { adrs });
        } else if (adrs.length === 0) {
          writeHuman(ctx, "No ADRs generated.");
        } else {
          for (const adr of adrs) {
            writeHuman(ctx, `✓ ${adr.id} [${adr.status}] ${adr.title}`);
          }
        }
      },
    );

  plan
    .command("adrs")
    .description("List architecture decision records")
    .action(async () => {
      const adrs = await listAdrsForProject(ctx.io.cwd, planningOpts(ctx));
      if (ctx.json) {
        writeJson(ctx, { adrs });
        return;
      }
      if (adrs.length === 0) {
        writeHuman(ctx, "No ADRs recorded.");
        return;
      }
      for (const adr of adrs) {
        writeHuman(ctx, `${adr.id} [${adr.status}] ${adr.title}`);
      }
    });

  plan
    .command("adr-status <id>")
    .description("Update an ADR status")
    .requiredOption("--status <status>", "proposed, accepted, rejected, or superseded")
    .action(async (id: string, opts: { status: string }) => {
      const status = parseAdrStatus(opts.status);
      if (status === undefined) {
        throw new EkaError("VALIDATION_ERROR", "--status is required", {});
      }
      const adr = await updateAdrStatusForProject(ctx.io.cwd, id, status, planningOpts(ctx));
      if (ctx.json) {
        writeJson(ctx, { adr });
      } else {
        writeHuman(ctx, `✓ ${adr.id} [${adr.status}] ${adr.title}`);
      }
    });
}
