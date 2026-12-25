import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  createDb,
  getProjectById,
  listProjects,
  registerWorkspaceProject,
  removeProjectFromWorkspace,
  runMigrations,
} from "@ekatools/core";
import { EKATOOLS_DIR, EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import type { CliContext } from "../context";
import { writeHuman, writeJson } from "../context";

interface AddOptions {
  name?: string;
  idea?: string;
  outputLanguage?: string;
  template?: string;
}

interface RemoveOptions {
  yes?: boolean;
}

function workspaceDbPath(root: string): string {
  return join(resolve(root), EKATOOLS_DIR, "state.db");
}

function parseOutputLanguage(value: string | undefined): "en" | "id" | "auto" | undefined {
  if (value === undefined) return undefined;
  if (value === "en" || value === "id" || value === "auto") return value;
  throw new EkaError("VALIDATION_ERROR", `Invalid output language "${value}"`, {
    details: { issues: [`outputLanguage: expected en, id, or auto (received "${value}")`] },
    remediation: "Use --output-language en, id, or auto.",
  });
}

export function registerProjectsCommand(program: Command, ctx: CliContext): void {
  const projects = program.command("projects").description("Manage projects in this workspace");

  projects
    .command("list")
    .description("List registered workspace projects")
    .action(async () => {
      const dbPath = workspaceDbPath(ctx.io.cwd);
      if (!existsSync(dbPath)) {
        const projectsList: Awaited<ReturnType<typeof listProjects>> = [];
        if (ctx.json) {
          writeJson(ctx, { projects: projectsList });
        } else {
          writeHuman(ctx, "No projects registered.");
        }
        return;
      }
      const handle = createDb(dbPath);
      try {
        runMigrations(handle.raw);
        const projectsList = await listProjects(handle.db);
        if (ctx.json) {
          writeJson(ctx, { projects: projectsList });
        } else if (projectsList.length === 0) {
          writeHuman(ctx, "No projects registered.");
        } else {
          for (const project of projectsList) {
            writeHuman(ctx, `${project.id}  ${project.name}  ${project.rootPath}`);
          }
        }
      } finally {
        handle.close();
      }
    });

  projects
    .command("add <path>")
    .description("Register a project folder in the workspace")
    .option("--name <name>", "project name")
    .option("--idea <text>", "product idea to plan")
    .option("--output-language <lang>", "en, id, or auto")
    .option("--template <id>", "project template preset id")
    .action(async (pathArg: string, opts: AddOptions) => {
      const workspaceRoot = resolve(ctx.io.cwd);
      const rootPath = resolve(workspaceRoot, pathArg);
      const name = (opts.name ?? pathArg.split("/").filter(Boolean).at(-1) ?? "project").trim();
      const outputLanguage = parseOutputLanguage(opts.outputLanguage);
      const dbPath = workspaceDbPath(workspaceRoot);
      mkdirSync(join(workspaceRoot, EKATOOLS_DIR), { recursive: true });
      const handle = createDb(dbPath);
      try {
        runMigrations(handle.raw);
        const result = await registerWorkspaceProject(handle.db, {
          workspaceRoot,
          rootPath,
          name,
          ...(opts.idea !== undefined ? { idea: opts.idea } : {}),
          ...(outputLanguage !== undefined ? { outputLanguage } : {}),
          ...(opts.template !== undefined ? { template: opts.template } : {}),
        });
        if (ctx.json) {
          writeJson(ctx, result);
        } else {
          writeHuman(ctx, `Added ${result.project.name} (${result.project.id}) at ${rootPath}`);
        }
      } finally {
        handle.close();
      }
    });

  projects
    .command("remove <id>")
    .description("Remove a project from the workspace registry without deleting files")
    .option("--yes", "confirm removal")
    .action(async (projectId: string, opts: RemoveOptions) => {
      if (!opts.yes) {
        throw new EkaError(
          "CONFIRMATION_REQUIRED",
          `Removing project ${projectId} from the workspace requires confirmation`,
          {
            remediation: `Resend with --yes. Files in the project folder are not deleted.`,
            httpStatus: 409,
          },
        );
      }
      const dbPath = workspaceDbPath(ctx.io.cwd);
      if (!existsSync(dbPath)) {
        throw new EkaError("NOT_FOUND", `Project ${projectId} not found`);
      }
      const handle = createDb(dbPath);
      try {
        runMigrations(handle.raw);
        const project = await getProjectById(handle.db, projectId);
        if (!project) {
          throw new EkaError("NOT_FOUND", `Project ${projectId} not found`);
        }
        await removeProjectFromWorkspace(handle.db, projectId);
        if (ctx.json) {
          writeJson(ctx, { removed: true, projectId, rootPath: project.rootPath });
        } else {
          writeHuman(ctx, `Removed ${project.name} (${projectId}) from the workspace. Files kept.`);
        }
      } finally {
        handle.close();
      }
    });
}
