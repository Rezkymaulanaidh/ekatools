import {
  collectTaskChangedFiles,
  detectMonorepo,
  getAffectedPackages,
  getAffectedTestPackages,
  getTaskById,
} from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

interface PackagesOptions {
  task?: string;
  changed?: string;
}

export function registerPackagesCommand(program: Command, ctx: CliContext): void {
  program
    .command("packages")
    .description("Detect monorepo packages, their dependencies, and affected tests")
    .option("--task <taskId>", "scope affected packages to a task's changed files")
    .option("--changed <files>", "comma-separated changed files to evaluate")
    .action(async (opts: PackagesOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const rootPath = opened.project.rootPath;
        const info = detectMonorepo(rootPath, opened.project.config.monorepo);
        const changedFiles: string[] = [];
        if (opts.changed !== undefined && opts.changed.trim().length > 0) {
          changedFiles.push(
            ...opts.changed
              .split(",")
              .map((file) => file.trim())
              .filter((file) => file.length > 0),
          );
        }
        if (opts.task !== undefined && opts.task.trim().length > 0) {
          const task = await getTaskById(opened.project.dbHandle.db, opts.task.trim());
          if (!task || task.projectId !== opened.project.project.id) {
            throw new EkaError("NOT_FOUND", `Task ${opts.task.trim()} not found in this project`, {
              remediation: "List tasks with `eka task list` and use an existing task id.",
            });
          }
          const worktree =
            task.worktreePath && task.worktreePath.length > 0 ? task.worktreePath : rootPath;
          changedFiles.push(...collectTaskChangedFiles(worktree, task));
        }
        const affected = changedFiles.length > 0 ? getAffectedPackages(info, changedFiles) : [];
        const affectedTests =
          changedFiles.length > 0 ? getAffectedTestPackages(info, changedFiles) : [];
        const payload = {
          rootPath,
          detected: info.detected,
          source: info.source,
          packages: info.packages,
          changedFiles,
          affected,
          affectedTests,
        };
        if (ctx.json) {
          writeJson(ctx, payload);
          return;
        }
        if (info.packages.length === 0) {
          writeHuman(ctx, "No monorepo packages detected.");
          return;
        }
        writeHuman(
          ctx,
          `${info.packages.length} package(s) detected (${info.source}) in ${rootPath}`,
        );
        for (const pkg of info.packages) {
          const deps = pkg.dependencies.length > 0 ? ` -> ${pkg.dependencies.join(", ")}` : "";
          const mark = affected.includes(pkg.id) ? " [affected]" : "";
          writeHuman(ctx, `  ${pkg.id} (${pkg.role}) ${pkg.dir}${deps}${mark}`);
        }
        if (changedFiles.length > 0) {
          writeHuman(ctx, `Affected: ${affected.length > 0 ? affected.join(", ") : "none"}`);
          writeHuman(
            ctx,
            `Affected tests: ${affectedTests.length > 0 ? affectedTests.join(", ") : "none"}`,
          );
        }
      } finally {
        opened.close();
      }
    });
}
