import type { Database as SqliteDatabase } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EKATOOLS_DIR, EkaError, type ProjectConfig, projectConfigSchema } from "@ekatools/shared";
import { createDb, type DbHandle } from "../db/client";
import { runMigrations } from "../db/migrations";
import type { ProjectRow } from "../db/repositories/projects";

export interface OpenProject {
  rootPath: string;
  config: ProjectConfig;
  project: ProjectRow;
  dbHandle: DbHandle;
}

interface RawProjectRow {
  id: string;
  name: string;
  rootPath: string;
  baseBranch: string;
  outputLanguage: string;
  agentDefault: string;
  modelDefault: string | null;
  budgetTokens: number;
  autoApprove: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function projectJsonPath(rootPath: string): string {
  return join(rootPath, EKATOOLS_DIR, "project.json");
}

function formatIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): string[] {
  return issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
}

function loadProjectRow(raw: SqliteDatabase, rootPath: string): ProjectRow | undefined {
  const row = raw
    .query(
      `SELECT id, name, root_path AS rootPath, base_branch AS baseBranch,
              output_language AS outputLanguage, agent_default AS agentDefault,
              model_default AS modelDefault, budget_tokens AS budgetTokens,
              auto_approve AS autoApprove, archived_at AS archivedAt,
              created_at AS createdAt, updated_at AS updatedAt
       FROM projects WHERE root_path = ?`,
    )
    .get(rootPath) as RawProjectRow | null;
  if (!row) return undefined;
  return {
    id: row.id,
    name: row.name,
    rootPath: row.rootPath,
    baseBranch: row.baseBranch,
    outputLanguage: row.outputLanguage === "id" ? "id" : "en",
    agentDefault: row.agentDefault,
    modelDefault: row.modelDefault,
    budgetTokens: Number(row.budgetTokens),
    autoApprove: Boolean(row.autoApprove),
    archivedAt: row.archivedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function readProjectConfig(rootPath: string): ProjectConfig {
  const resolvedRoot = resolve(rootPath);
  const path = projectJsonPath(resolvedRoot);
  if (!existsSync(path)) {
    throw new EkaError("NOT_FOUND", `Project not initialized at ${resolvedRoot}`, {
      remediation: "Run `eka init` first.",
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new EkaError("VALIDATION_ERROR", `Invalid project.json at ${path}`, {
      details: { issues: ["(root): Invalid JSON"] },
      remediation: "Fix or regenerate .ekatools/project.json.",
      cause: error,
    });
  }

  const result = projectConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new EkaError("VALIDATION_ERROR", `Invalid project.json at ${path}`, {
      details: { issues: formatIssues(result.error.issues) },
      remediation: "Fix .ekatools/project.json to match the project config schema.",
    });
  }
  return result.data;
}

export function writeProjectJsonAtomic(rootPath: string, config: ProjectConfig): void {
  const resolvedRoot = resolve(rootPath);
  const result = projectConfigSchema.safeParse(config);
  if (!result.success) {
    throw new EkaError("VALIDATION_ERROR", "Invalid project config", {
      details: { issues: formatIssues(result.error.issues) },
    });
  }
  const directory = join(resolvedRoot, EKATOOLS_DIR);
  mkdirSync(directory, { recursive: true });
  const target = join(directory, "project.json");
  const temp = join(directory, `.project.json.${process.pid}.${randomUUID()}.tmp`);
  writeFileSync(temp, `${JSON.stringify(result.data, null, 2)}\n`);
  renameSync(temp, target);
}

export function writeProjectConfig(rootPath: string, config: ProjectConfig): void {
  writeProjectJsonAtomic(rootPath, config);
}

export function openProject(
  rootPath: string,
  _opts?: { env?: Record<string, string | undefined>; homeDir?: string },
): OpenProject {
  const resolvedRoot = resolve(rootPath);
  const config = readProjectConfig(resolvedRoot);
  const dbHandle = createDb(join(resolvedRoot, EKATOOLS_DIR, "state.db"));
  try {
    runMigrations(dbHandle.raw);
    const project = loadProjectRow(dbHandle.raw, resolvedRoot);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Project row missing for ${resolvedRoot}`, {
        remediation: "Run `eka init` first.",
      });
    }
    return { rootPath: resolvedRoot, config, project, dbHandle };
  } catch (error) {
    dbHandle.close();
    throw error;
  }
}
