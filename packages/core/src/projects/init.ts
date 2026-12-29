import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_BUDGET_TOKENS,
  type DesignInput,
  type DetectionReport,
  defaultProjectCategoryForTemplate,
  defaultProjectConfig,
  EKATOOLS_DIR,
  EkaError,
  MANAGED_GITIGNORE_BLOCK,
  newId,
  type ProjectCategory,
  type ProjectConfig,
  type ProjectTemplateSummary,
  resolveOutputLanguage,
} from "@ekatools/shared";
import { createDb } from "../db/client";
import { runMigrations } from "../db/migrations";
import { insertProject, type ProjectRow } from "../db/repositories/projects";
import { setSetting } from "../db/repositories/settings";
import { assertDesignFileAbsent, writeDesignFile } from "../design/design-md";
import { writeProjectJsonAtomic } from "./config";
import { detectProject } from "./detect";
import {
  getProjectTemplate,
  type ProjectTemplateDefinition,
  scaffoldProjectTemplate,
  seedProjectTemplate,
} from "./templates";

export { writeProjectJsonAtomic };

export interface InitProjectInput {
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

export interface InitProjectResult {
  project: ProjectRow;
  config: ProjectConfig;
  detection: DetectionReport;
  gitignoreUpdated: boolean;
  template: ProjectTemplateSummary | null;
}

export function ensureGitignoreBlock(rootPath: string): boolean {
  const gitignorePath = join(rootPath, ".gitignore");
  const existing = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf8") : "";
  if (existing.includes(MANAGED_GITIGNORE_BLOCK)) return false;

  let next = existing;
  if (next.length > 0 && !next.endsWith("\n")) next += "\n";
  next += `${MANAGED_GITIGNORE_BLOCK}\n`;
  writeFileSync(gitignorePath, next);
  return true;
}

export async function initProject(input: InitProjectInput): Promise<InitProjectResult> {
  const rootPath = resolve(input.rootPath);
  const template: ProjectTemplateDefinition | null =
    input.template !== undefined ? getProjectTemplate(input.template) : null;

  const ekatoolsDir = join(rootPath, EKATOOLS_DIR);
  const projectJsonPath = join(ekatoolsDir, "project.json");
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
  mkdirSync(ekatoolsDir, { recursive: true });
  const dbPath = join(ekatoolsDir, "state.db");

  const migrateHandle = createDb(dbPath);
  try {
    runMigrations(migrateHandle.raw);
  } finally {
    migrateHandle.close();
  }

  const idea = input.idea ?? template?.summary.idea;
  const outputLanguage = resolveOutputLanguage(input.outputLanguage ?? "auto", idea ?? "");
  const baseBranch = input.baseBranch ?? detection.git.branch ?? "main";
  const id = newId("prj");

  const config = defaultProjectConfig({
    id,
    name: input.name,
    baseBranch,
    outputLanguage,
    category: input.category ?? defaultProjectCategoryForTemplate(template?.summary.id),
    tags: input.tags ?? [],
  });

  const handle = createDb(dbPath);
  let project: ProjectRow;
  try {
    project = await insertProject(handle.db, {
      id,
      name: input.name,
      rootPath,
      baseBranch,
      outputLanguage,
      agentDefault: "builtin",
      modelDefault: null,
      budgetTokens: DEFAULT_BUDGET_TOKENS,
      autoApprove: config.continuous.autoApprove,
    });
    if (idea !== undefined) {
      await setSetting(handle.db, "idea", idea);
    }
    if (template) {
      await seedProjectTemplate(handle.db, id, template);
    }
  } finally {
    handle.close();
  }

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
