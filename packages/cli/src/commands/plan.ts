import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getArtifactByKind, openProject, planProject, updateArtifactContent } from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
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
}
