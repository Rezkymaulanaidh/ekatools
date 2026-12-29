import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_BUDGET_TOKENS,
  type DesignInput,
  defaultProjectCategoryForTemplate,
  defaultProjectConfig,
  EKATOOLS_DIR,
  EkaError,
  newId,
  type ProjectCategory,
  resolveOutputLanguage,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { createDb } from "../db/client";
import { runMigrations } from "../db/migrations";
import {
  deleteProject,
  getProjectByRootPath,
  insertProject,
  listProjects,
  type ProjectRow,
} from "../db/repositories/projects";
import { setSetting } from "../db/repositories/settings";
import type { Database } from "../db/schema";
import { assertDesignFileAbsent, writeDesignFile } from "../design/design-md";
import { writeProjectJsonAtomic } from "./config";
import { detectProject } from "./detect";
import { ensureGitignoreBlock, type InitProjectResult } from "./init";
import { getProjectTemplate, scaffoldProjectTemplate, seedProjectTemplate } from "./templates";

export interface RegisterWorkspaceProjectInput {
  workspaceRoot: string;
  rootPath: string;
  name: string;
  idea?: string;
  outputLanguage?: "en" | "id" | "auto";
  baseBranch?: string;
  template?: string;
  category?: ProjectCategory;
  tags?: string[];
  design?: DesignInput;
}

function projectIdeaKey(projectId: string): string {
  return `project:${projectId}:idea`;
}

async function seedProjectState(
  db: Kysely<Database>,
  project: ProjectRow,
  idea: string | undefined,
  template: Awaited<ReturnType<typeof getProjectTemplate>> | null,
  ideaKey: string,
): Promise<void> {
  await insertProject(db, {
    id: project.id,
    name: project.name,
    rootPath: project.rootPath,
    baseBranch: project.baseBranch,
    outputLanguage: project.outputLanguage,
    agentDefault: project.agentDefault,
    modelDefault: project.modelDefault,
    budgetTokens: project.budgetTokens,
    autoApprove: project.autoApprove,
    archivedAt: project.archivedAt,
  });
  if (idea !== undefined) {
    await setSetting(db, ideaKey, idea);
  }
  if (template) {
    await seedProjectTemplate(db, project.id, template);
  }
}

export async function registerWorkspaceProject(
  db: Kysely<Database>,
  input: RegisterWorkspaceProjectInput,
): Promise<InitProjectResult> {
  const workspaceRoot = resolve(input.workspaceRoot);
  const rootPath = resolve(workspaceRoot, input.rootPath);
  const template = input.template !== undefined ? getProjectTemplate(input.template) : null;

  if (await getProjectByRootPath(db, rootPath)) {
    throw new EkaError("CONFLICT_ALREADY_EXISTS", `Project already registered at ${rootPath}`, {
      remediation: "Use a different project path or switch to the existing project.",
    });
  }

  const projectJsonPath = join(rootPath, EKATOOLS_DIR, "project.json");
  if (existsSync(projectJsonPath)) {
    throw new EkaError("CONFLICT_ALREADY_EXISTS", `Project already initialized at ${rootPath}`, {
      remediation: `Project already initialized at ${rootPath}; open the existing project instead.`,
    });
  }

  if (input.design !== undefined) {
    assertDesignFileAbsent(rootPath);
  }

  if (template) {
    scaffoldProjectTemplate(rootPath, template);
  } else {
    mkdirSync(rootPath, { recursive: true });
  }

  if (input.design !== undefined) {
    writeDesignFile(rootPath, input.design);
  }

  const detection = detectProject(rootPath);
  const idea = input.idea ?? template?.summary.idea;
  const outputLanguage = resolveOutputLanguage(input.outputLanguage ?? "auto", idea ?? "");
  const baseBranch = input.baseBranch ?? detection.git.branch ?? "main";
  const id = newId("prj");
  const now = new Date().toISOString();
  const project: ProjectRow = {
    id,
    name: input.name,
    rootPath,
    baseBranch,
    outputLanguage,
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: DEFAULT_BUDGET_TOKENS,
    autoApprove: false,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const workspaceDbPath = join(workspaceRoot, EKATOOLS_DIR, "state.db");
  const localDbPath = join(rootPath, EKATOOLS_DIR, "state.db");
  if (localDbPath !== workspaceDbPath) {
    mkdirSync(join(rootPath, EKATOOLS_DIR), { recursive: true });
    const localHandle = createDb(localDbPath);
    try {
      runMigrations(localHandle.raw);
      await seedProjectState(localHandle.db, project, idea, template, "idea");
    } finally {
      localHandle.close();
    }
    await seedProjectState(db, project, idea, template, projectIdeaKey(id));
  } else {
    await seedProjectState(db, project, idea, template, "idea");
  }

  const config = defaultProjectConfig({
    id,
    name: input.name,
    baseBranch,
    outputLanguage,
    category: input.category ?? defaultProjectCategoryForTemplate(template?.summary.id),
    tags: input.tags ?? [],
  });
  writeProjectJsonAtomic(rootPath, config);

  const gitignoreUpdated = detection.git.isRepo ? ensureGitignoreBlock(rootPath) : false;

  return {
    project,
    config,
    detection,
    gitignoreUpdated,
    template: template ? { ...template.summary } : null,
  };
}

/** Remove a project from the workspace registry. Project files and local state are never touched. */
export async function removeProjectFromWorkspace(
  db: Kysely<Database>,
  projectId: string,
): Promise<boolean> {
  return deleteProject(db, projectId);
}

export async function listProjectRoots(db: Kysely<Database>): Promise<string[]> {
  const projects = await listProjects(db);
  return projects.map((project) => project.rootPath);
}
