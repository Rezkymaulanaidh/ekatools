import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type ArtifactDto,
  EkaError,
  type ExportFile,
  type ExportResult,
  type PrdArtifact,
  prdSchema,
  type StackArtifact,
  stackSchema,
  type TasksArtifact,
  tasksArtifactSchema,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { getProviderSpecs, resolveApiKey } from "../config/secrets";
import { getArtifactByKind } from "../db/repositories/artifacts";
import { getProjectByRootPath } from "../db/repositories/projects";
import { listTasks } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import { openProject } from "../projects/config";
import { buildPlanExportBundle } from "./json";
import {
  renderPlanReadme,
  renderPrdMarkdown,
  renderStackMarkdown,
  renderTasksMarkdown,
} from "./markdown";
import { scanForSecrets } from "./secret-scan";

export interface ExportPlanOptions {
  projectRoot: string;
  db?: Kysely<Database>;
  format: "markdown" | "json";
  outDir?: string;
  dryRun?: boolean;
  now?: Date;
  env?: Record<string, string | undefined>;
  homeDir?: string;
}

function toPosixPath(path: string): string {
  return path.split(sep).join("/");
}

function resolveRelativeOutput(
  projectRoot: string,
  relativePath: string,
  label: string,
): {
  relativePath: string;
  absolutePath: string;
} {
  if (isAbsolute(relativePath)) {
    throw new EkaError("VALIDATION_ERROR", `${label} must be a relative path`, {
      remediation: "Pass a path relative to the project root.",
    });
  }
  const absolutePath = resolve(projectRoot, relativePath);
  const rel = relative(projectRoot, absolutePath);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new EkaError("VALIDATION_ERROR", `${label} must stay inside the project root`, {
      remediation: "Pass a relative path without escaping the project root.",
    });
  }
  let realRoot: string;
  try {
    realRoot = realpathSync(projectRoot);
  } catch {
    realRoot = resolve(projectRoot);
  }
  let cursor = resolve(projectRoot);
  for (const part of rel.split(sep).filter((item) => item.length > 0 && item !== ".")) {
    cursor = resolve(cursor, part);
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(cursor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
      throw new EkaError("VALIDATION_ERROR", `${label} cannot be resolved safely`, {
        remediation: "Pass a path that stays inside the project root.",
      });
    }
    if (!stats.isSymbolicLink()) continue;
    let realCursor: string;
    try {
      realCursor = realpathSync(cursor);
    } catch {
      throw new EkaError("VALIDATION_ERROR", `${label} cannot use a dangling symlink`, {
        remediation: "Replace or remove the dangling symlink and retry.",
      });
    }
    const realRel = relative(realRoot, realCursor);
    if (realRel === ".." || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
      throw new EkaError("VALIDATION_ERROR", `${label} must stay inside the project root`, {
        remediation: "Pass a relative path without escaping the project root through a symlink.",
      });
    }
    cursor = realCursor;
  }
  return { relativePath: toPosixPath(rel), absolutePath };
}

function collectKnownSecrets(
  projectRoot: string,
  opts: { env?: Record<string, string | undefined>; homeDir?: string },
): string[] {
  const secrets = new Set<string>();
  const specs = getProviderSpecs(opts.homeDir ?? homedir());
  for (const spec of Object.values(specs)) {
    if (!spec.keyRequired) continue;
    const provider = spec.id;
    const { key } = resolveApiKey(provider, {
      projectRoot,
      env: opts.env,
      homeDir: opts.homeDir,
    });
    if (key !== null && key.length >= 8) secrets.add(key);
  }
  const env = opts.env ?? process.env;
  for (const [key, value] of Object.entries(env)) {
    if (
      value !== undefined &&
      value.length >= 8 &&
      /(?:API_KEY|TOKEN|SECRET|PASSWORD)$/i.test(key) &&
      !key.startsWith("EKA_")
    ) {
      secrets.add(value);
    }
  }
  return [...secrets];
}

function relativizeAbsolutePaths(content: string, rootPath: string, homeDir?: string): string {
  let result = content;
  const prefixes = [rootPath, homeDir].filter(
    (prefix): prefix is string => typeof prefix === "string" && prefix.length > 1,
  );
  prefixes.sort((left, right) => right.length - left.length);
  for (const prefix of prefixes) {
    const normalized = prefix.replace(/\/+$/, "");
    result = result.split(`${normalized}/`).join("");
    result = result.split(normalized).join(".");
  }
  return result;
}

function requireArtifact(
  artifact: ArtifactDto | undefined,
  kind: "prd" | "stack" | "tasks",
): ArtifactDto {
  if (!artifact) {
    throw new EkaError("NOT_FOUND", `Missing ${kind} artifact`, {
      remediation: "Run `eka plan` to generate prd, stack, and tasks before exporting.",
    });
  }
  return artifact;
}

export async function exportPlan(opts: ExportPlanOptions): Promise<ExportResult> {
  const rootPath = resolve(opts.projectRoot);
  const local =
    opts.db === undefined ? openProject(rootPath, { env: opts.env, homeDir: opts.homeDir }) : null;
  try {
    const db = opts.db ?? local?.dbHandle.db;
    const project =
      opts.db !== undefined ? await getProjectByRootPath(opts.db, rootPath) : local?.project;
    if (db === undefined || project === undefined) {
      throw new EkaError("NOT_FOUND", `Project not initialized at ${rootPath}`, {
        remediation: "Run `eka init` first.",
      });
    }

    const prdArtifact = requireArtifact(await getArtifactByKind(db, project.id, "prd"), "prd");
    const stackArtifact = requireArtifact(
      await getArtifactByKind(db, project.id, "stack"),
      "stack",
    );
    const tasksArtifact = requireArtifact(
      await getArtifactByKind(db, project.id, "tasks"),
      "tasks",
    );
    const taskRows = await listTasks(db, project.id);
    const knownSecrets = collectKnownSecrets(rootPath, opts);

    const plannedFilesRaw: Array<{
      relativePath: string;
      absolutePath: string;
      content: string;
    }> = [];

    if (opts.format === "markdown") {
      const prd = prdSchema.parse(prdArtifact.content) as PrdArtifact;
      const stack = stackSchema.parse(stackArtifact.content) as StackArtifact;
      const tasks = tasksArtifactSchema.parse(tasksArtifact.content) as TasksArtifact;
      const out = resolveRelativeOutput(rootPath, opts.outDir ?? join("docs", "plan"), "outDir");
      const readmeOutput = resolveRelativeOutput(
        rootPath,
        toPosixPath(join(out.relativePath, "README.md")),
        "outDir",
      );
      const existingReadme = existsSync(readmeOutput.absolutePath)
        ? readFileSync(readmeOutput.absolutePath, "utf8")
        : null;

      const markdownFiles = [
        { name: "prd.md", content: renderPrdMarkdown(prd) },
        { name: "stack.md", content: renderStackMarkdown(stack) },
        { name: "tasks.md", content: renderTasksMarkdown(tasks) },
        { name: "README.md", content: renderPlanReadme(existingReadme) },
      ];
      for (const file of markdownFiles) {
        const output = resolveRelativeOutput(
          rootPath,
          toPosixPath(join(out.relativePath, file.name)),
          "outDir",
        );
        plannedFilesRaw.push({
          relativePath: output.relativePath,
          absolutePath: output.absolutePath,
          content: file.content,
        });
      }
    } else {
      const exportOutput = resolveRelativeOutput(
        rootPath,
        toPosixPath(join(".ekatools", "export", "plan.json")),
        "outDir",
      );
      const bundle = buildPlanExportBundle({
        project,
        prd: prdArtifact,
        stack: stackArtifact,
        tasks: tasksArtifact,
        taskRows,
        exportedAt: (opts.now ?? new Date()).toISOString(),
      });
      plannedFilesRaw.push({
        relativePath: exportOutput.relativePath,
        absolutePath: exportOutput.absolutePath,
        content: `${JSON.stringify(bundle, null, 2)}\n`,
      });
    }

    const plannedFiles = plannedFilesRaw.map((file) => ({
      ...file,
      content: relativizeAbsolutePaths(file.content, rootPath, opts.homeDir),
    }));

    const findings: Array<{ path: string; reasons: string[] }> = [];
    for (const file of plannedFiles) {
      const reasons = [
        ...new Set(scanForSecrets(file.content, knownSecrets).map((finding) => finding.reason)),
      ];
      if (reasons.length > 0) findings.push({ path: file.relativePath, reasons });
    }
    if (findings.length > 0) {
      throw new EkaError("POLICY_SECRET_DETECTED", "Export blocked: potential secret detected", {
        details: { findings },
        remediation: "Remove secrets from artifacts and retry.",
      });
    }

    const dryRun = Boolean(opts.dryRun);
    const files: ExportFile[] = plannedFiles.map((file) => ({
      path: file.relativePath,
      bytes: Buffer.byteLength(file.content, "utf8"),
    }));

    if (!dryRun) {
      for (const file of plannedFiles) {
        mkdirSync(dirname(file.absolutePath), { recursive: true });
        writeFileSync(file.absolutePath, file.content, "utf8");
      }
    }

    return { format: opts.format, files, dryRun };
  } finally {
    local?.dbHandle.close();
  }
}
