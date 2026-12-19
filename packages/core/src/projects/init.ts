import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_BUDGET_TOKENS,
  type DetectionReport,
  defaultProjectConfig,
  EKATOOLS_DIR,
  EkaError,
  MANAGED_GITIGNORE_BLOCK,
  newId,
  type ProjectConfig,
  resolveOutputLanguage,
} from "@ekatools/shared";
import { createDb } from "../db/client";
import { runMigrations } from "../db/migrations";
import { insertProject, type ProjectRow } from "../db/repositories/projects";
import { setSetting } from "../db/repositories/settings";
import { writeProjectJsonAtomic } from "./config";
import { detectProject } from "./detect";

export { writeProjectJsonAtomic };

export interface InitProjectInput {
  rootPath: string;
  name: string;
  idea?: string;
  outputLanguage?: "en" | "id" | "auto";
  baseBranch?: string;
}

export interface InitProjectResult {
  project: ProjectRow;
  config: ProjectConfig;
  detection: DetectionReport;
  gitignoreUpdated: boolean;
}

function ensureGitignoreBlock(rootPath: string): boolean {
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
  mkdirSync(rootPath, { recursive: true });

  const ekatoolsDir = join(rootPath, EKATOOLS_DIR);
  const projectJsonPath = join(ekatoolsDir, "project.json");
  if (existsSync(projectJsonPath)) {
    throw new EkaError("CONFLICT_ALREADY_EXISTS", `Project already initialized at ${rootPath}`, {
      remediation: `Project already initialized at ${rootPath}; open the existing project instead.`,
    });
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

  const outputLanguage = resolveOutputLanguage(input.outputLanguage ?? "auto", input.idea ?? "");
  const baseBranch = input.baseBranch ?? detection.git.branch ?? "main";
  const id = newId("prj");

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
      autoApprove: false,
    });
    if (input.idea !== undefined) {
      await setSetting(handle.db, "idea", input.idea);
    }
  } finally {
    handle.close();
  }

  const config = defaultProjectConfig({
    id,
    name: input.name,
    baseBranch,
    outputLanguage,
  });
  writeProjectJsonAtomic(rootPath, config);

  const gitignoreUpdated = detection.git.isRepo ? ensureGitignoreBlock(rootPath) : false;

  return { project, config, detection, gitignoreUpdated };
}
