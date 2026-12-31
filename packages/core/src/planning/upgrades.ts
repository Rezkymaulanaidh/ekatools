import {
  type AdrDto,
  type AdrStatus,
  type ArtifactDto,
  EkaError,
  extractPrdRequirementIds,
  extractPrdRequirements,
  type PlanVariantDto,
  type Priority,
  prdContentSchema,
  stackSchema,
  type TaskArtifact,
  type TaskComplexity,
  type TaskDto,
  type TaskRisk,
  type TasksArtifact,
  tasksArtifactSchema,
  validateArtifactContent,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { createAdr, getAdrById, listAdrs, updateAdrStatus } from "../db/repositories/adrs";
import {
  getArtifactByKind,
  getArtifactVersion,
  listArtifactVersions,
  saveArtifactVersion,
} from "../db/repositories/artifacts";
import {
  getPlanVariantByName,
  listPlanVariants,
  markPlanVariantSelected,
  upsertPlanVariant,
} from "../db/repositories/plan-variants";
import { listTasks, markTasksStale, replaceTasksForProject } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import { assertValidTaskGraph, openPlanningProject } from "./service";
import { diffRequirementIds, type RequirementDiff } from "./stale";

type PlanningOpts = {
  db?: Kysely<Database>;
  env?: Record<string, string | undefined>;
  homeDir?: string;
};

function validationError(message: string, issues: string[], remediation?: string): never {
  throw new EkaError("VALIDATION_ERROR", message, {
    details: { issues },
    ...(remediation !== undefined ? { remediation } : {}),
  });
}

function notFoundError(message: string, remediation: string): never {
  throw new EkaError("NOT_FOUND", message, { remediation });
}

export interface TraceabilityRequirement {
  requirementId: string;
  statement: string;
  priority: Priority | null;
  taskIds: string[];
  covered: boolean;
}

export interface TraceabilityMatrix {
  projectId: string;
  requirements: TraceabilityRequirement[];
  tasks: Array<Pick<TaskDto, "id" | "title" | "status" | "requirementIds" | "risk" | "complexity">>;
  uncoveredRequirements: string[];
  tasksWithoutRequirements: string[];
  coveredRequirements: number;
  totalRequirements: number;
}

interface ParsedRequirement {
  id: string;
  statement: string;
  priority: Priority | null;
}

function requirementsFromPrd(content: unknown): ParsedRequirement[] {
  const parsed = prdContentSchema.safeParse(content);
  if (parsed.success && typeof parsed.data !== "string") {
    return parsed.data.requirements.map((requirement) => ({
      id: requirement.id,
      statement: requirement.statement,
      priority: requirement.priority,
    }));
  }
  return extractPrdRequirements(content).map((section) => {
    const lines = section.text.split(/\r?\n/);
    const heading = (lines[0] ?? "").replace(/^#{1,6}\s*/, "").trim();
    const statement = heading.replace(new RegExp(`^${section.id}\\s*`), "").trim();
    const firstBody = lines
      .slice(1)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    return {
      id: section.id,
      statement: statement || firstBody || section.id,
      priority: null,
    };
  });
}

export async function computeTraceabilityMatrix(
  projectRoot: string,
  opts: PlanningOpts = {},
): Promise<TraceabilityMatrix> {
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const prd = await getArtifactByKind(opened.db, opened.project.id, "prd");
    if (!prd) notFoundError("Missing prd artifact", "Run `eka plan` first.");
    const requirements = requirementsFromPrd(prd.content);
    const taskRows = await listTasks(opened.db, opened.project.id);
    const mapped: TraceabilityRequirement[] = requirements.map((requirement) => {
      const taskIds = taskRows
        .filter((task) => task.requirementIds.includes(requirement.id))
        .map((task) => task.id)
        .sort();
      return {
        requirementId: requirement.id,
        statement: requirement.statement,
        priority: requirement.priority,
        taskIds,
        covered: taskIds.length > 0,
      };
    });
    const requirementIds = new Set(requirements.map((requirement) => requirement.id));
    return {
      projectId: opened.project.id,
      requirements: mapped,
      tasks: taskRows.map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        requirementIds: task.requirementIds,
        risk: task.risk ?? null,
        complexity: task.complexity ?? null,
      })),
      uncoveredRequirements: mapped
        .filter((requirement) => !requirement.covered)
        .map((requirement) => requirement.requirementId),
      tasksWithoutRequirements: taskRows
        .filter(
          (task) =>
            task.requirementIds.length === 0 ||
            !task.requirementIds.some((id) => requirementIds.has(id)),
        )
        .map((task) => task.id),
      coveredRequirements: mapped.filter((requirement) => requirement.covered).length,
      totalRequirements: mapped.length,
    };
  } finally {
    opened.dbHandle?.close();
  }
}

export interface PrdVersionDiffResult {
  artifactId: string;
  fromVersion: number;
  toVersion: number;
  from: { version: number; source: string; createdAt: string };
  to: { version: number; source: string; createdAt: string };
  added: string[];
  removed: string[];
  changed: string[];
  lineChanges: { added: number; removed: number };
}

function contentAsText(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return "";
  }
}

function lineDiffCounts(left: unknown, right: unknown): { added: number; removed: number } {
  const leftLines = new Set(contentAsText(left).split(/\r?\n/));
  const rightLines = new Set(contentAsText(right).split(/\r?\n/));
  let added = 0;
  let removed = 0;
  for (const line of rightLines) if (!leftLines.has(line)) added += 1;
  for (const line of leftLines) if (!rightLines.has(line)) removed += 1;
  return { added, removed };
}

export async function diffPrdVersions(
  projectRoot: string,
  options: { from?: number; to?: number } = {},
  opts: PlanningOpts = {},
): Promise<PrdVersionDiffResult> {
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const artifact = await getArtifactByKind(opened.db, opened.project.id, "prd");
    if (!artifact) notFoundError("Missing prd artifact", "Run `eka plan` first.");
    const versions = await listArtifactVersions(opened.db, artifact.id);
    const available = versions.map((version) => version.version).sort((a, b) => a - b);
    if (available.length === 0) {
      notFoundError("PRD has no stored versions", "Run `eka plan` first.");
    }
    const toVersion = options.to ?? artifact.currentVersion;
    const fromVersion = options.from ?? (toVersion > 1 ? toVersion - 1 : toVersion);
    if (fromVersion > toVersion) {
      validationError(`PRD version range ${fromVersion}..${toVersion} is reversed`, [
        "--from must be less than or equal to --to",
      ]);
    }
    if (!available.includes(fromVersion) || !available.includes(toVersion)) {
      validationError(
        `PRD version range ${fromVersion}..${toVersion} is not available`,
        [`versions: ${available.join(", ")}`],
        "Pass existing versions from `--from`/`--to`.",
      );
    }
    const fromVersionRow = await getArtifactVersion(opened.db, artifact.id, fromVersion);
    const toVersionRow = await getArtifactVersion(opened.db, artifact.id, toVersion);
    if (!fromVersionRow || !toVersionRow) {
      notFoundError("PRD version content not found", "Regenerate the PRD artifact.");
    }
    const diff = diffRequirementIds(fromVersionRow.content, toVersionRow.content);
    return {
      artifactId: artifact.id,
      fromVersion,
      toVersion,
      from: {
        version: fromVersionRow.meta.version,
        source: fromVersionRow.meta.source,
        createdAt: fromVersionRow.meta.createdAt,
      },
      to: {
        version: toVersionRow.meta.version,
        source: toVersionRow.meta.source,
        createdAt: toVersionRow.meta.createdAt,
      },
      added: diff.added,
      removed: diff.removed,
      changed: diff.changed,
      lineChanges: lineDiffCounts(fromVersionRow.content, toVersionRow.content),
    };
  } finally {
    opened.dbHandle?.close();
  }
}

export interface ImportPlanResult {
  kind: "prd" | "stack" | "tasks";
  artifact: ArtifactDto;
  tasks: TaskDto[];
  staleTaskIds: string[];
}

function replaceTaskInputs(tasks: TaskArtifact[]) {
  return tasks.map((task) => ({
    ...task,
    risk: task.risk ?? null,
    complexity: task.complexity ?? null,
  }));
}

function detectImportKind(parsed: unknown): "prd" | "stack" | "tasks" {
  if (Array.isArray(parsed)) return "tasks";
  if (typeof parsed === "object" && parsed !== null) {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.tasks)) return "tasks";
    if (typeof record.primary === "object" && record.primary !== null) return "stack";
    if (Array.isArray(record.requirements)) return "prd";
  }
  return "prd";
}

export async function importPlanContent(
  projectRoot: string,
  content: string,
  options: { kind?: "auto" | "prd" | "stack" | "tasks" } = {},
  opts: PlanningOpts = {},
): Promise<ImportPlanResult> {
  const trimmed = content.trim();
  if (trimmed.length === 0) {
    validationError("Imported plan content is empty", ["content: must not be empty"]);
  }
  let kindOption: "prd" | "stack" | "tasks";
  let parsedData: unknown;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      validationError("Imported JSON plan content is invalid", [
        `content: ${error instanceof Error ? error.message : "invalid JSON"}`,
      ]);
    }
    kindOption =
      options.kind !== undefined && options.kind !== "auto"
        ? options.kind
        : detectImportKind(parsed);
    if (kindOption === "tasks" && Array.isArray(parsed)) {
      parsedData = { version: 1, tasks: parsed };
    } else {
      parsedData = parsed;
    }
  } else {
    kindOption = options.kind !== undefined && options.kind !== "auto" ? options.kind : "prd";
    if (kindOption !== "prd") {
      validationError("Markdown import only supports the prd artifact", [
        `kind: ${kindOption} requires JSON input`,
      ]);
    }
    parsedData = content;
  }
  const validated = validateArtifactContent(kindOption, parsedData);
  if (!validated.success) {
    validationError(`Invalid imported ${kindOption} artifact content`, validated.issues);
  }
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const { db, project } = opened;
    if (kindOption === "prd") {
      const artifact = await saveArtifactVersion(db, {
        projectId: project.id,
        kind: "prd",
        content: validated.data,
        source: "import",
      });
      const staleTaskIds = await markTasksStale(db, project.id, "all");
      const tasks = await listTasks(db, project.id);
      return { kind: kindOption, artifact, tasks, staleTaskIds };
    }
    if (kindOption === "stack") {
      const artifact = await saveArtifactVersion(db, {
        projectId: project.id,
        kind: "stack",
        content: validated.data,
        source: "import",
      });
      const staleTaskIds = await markTasksStale(db, project.id, "all");
      const tasks = await listTasks(db, project.id);
      return { kind: kindOption, artifact, tasks, staleTaskIds };
    }
    const newTasks = validated.data as {
      version: number;
      tasks: TaskArtifact[];
    };
    const prdArtifact = await getArtifactByKind(db, project.id, "prd");
    const requirementIds = prdArtifact
      ? extractPrdRequirementIds(prdArtifact.content)
      : [...new Set(newTasks.tasks.flatMap((task) => task.requirementIds))];
    assertValidTaskGraph(newTasks.tasks, requirementIds);
    const artifact = await saveArtifactVersion(db, {
      projectId: project.id,
      kind: "tasks",
      content: newTasks,
      source: "import",
    });
    const tasks = await replaceTasksForProject(db, project.id, replaceTaskInputs(newTasks.tasks));
    return { kind: kindOption, artifact, tasks, staleTaskIds: [] };
  } finally {
    opened.dbHandle?.close();
  }
}

interface VariantContents {
  prd: unknown;
  stack: unknown;
  tasks: unknown;
}

function parseVariantJson(value: string | null): unknown {
  if (value === null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function parseVariantContents(variant: PlanVariantDto): VariantContents | null {
  if (variant.prd === null || variant.stack === null || variant.tasks === null) return null;
  return {
    prd: parseVariantJson(variant.prd),
    stack: parseVariantJson(variant.stack),
    tasks: parseVariantJson(variant.tasks),
  };
}

function parsedVariantPrd(contents: VariantContents) {
  const parsed = prdContentSchema.safeParse(contents.prd);
  if (!parsed.success) {
    validationError("Plan variant PRD content is invalid", [parsed.error.message]);
  }
  return parsed.data;
}

function parsedVariantTasks(contents: VariantContents) {
  const parsed = tasksArtifactSchema.safeParse(contents.tasks);
  if (!parsed.success) {
    validationError("Plan variant tasks content is invalid", [parsed.error.message]);
  }
  return parsed.data;
}

export async function savePlanVariant(
  projectRoot: string,
  name: string,
  options: { label?: string; summary?: string } = {},
  opts: PlanningOpts = {},
): Promise<PlanVariantDto> {
  const trimmedName = name.trim();
  if (trimmedName.length === 0)
    validationError("Plan variant name is required", ["name: required"]);
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const prd = await getArtifactByKind(opened.db, opened.project.id, "prd");
    const stack = await getArtifactByKind(opened.db, opened.project.id, "stack");
    const tasks = await getArtifactByKind(opened.db, opened.project.id, "tasks");
    if (!prd || !stack || !tasks) {
      notFoundError("Cannot save variant without a complete plan", "Run `eka plan` first.");
    }
    const taskArtifact = tasksArtifactSchema.parse(tasks.content);
    const requirements = extractPrdRequirementIds(prd.content);
    const summary =
      options.summary ?? `${requirements.length} requirements, ${taskArtifact.tasks.length} tasks`;
    return await upsertPlanVariant(opened.db, {
      projectId: opened.project.id,
      name: trimmedName,
      ...(options.label !== undefined ? { label: options.label } : {}),
      prd: JSON.stringify(prd.content),
      stack: JSON.stringify(stack.content),
      tasks: JSON.stringify(tasks.content),
      summary,
    });
  } finally {
    opened.dbHandle?.close();
  }
}

export async function listPlanVariantsForProject(
  projectRoot: string,
  opts: PlanningOpts = {},
): Promise<PlanVariantDto[]> {
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    return await listPlanVariants(opened.db, opened.project.id);
  } finally {
    opened.dbHandle?.close();
  }
}

export interface CompareVariantsResult {
  left: Pick<PlanVariantDto, "name" | "label" | "status" | "summary">;
  right: Pick<PlanVariantDto, "name" | "label" | "status" | "summary">;
  requirements: RequirementDiff;
  tasks: {
    added: string[];
    removed: string[];
    changed: string[];
    leftCount: number;
    rightCount: number;
  };
}

function taskCompare(
  leftTasks: TaskArtifact[],
  rightTasks: TaskArtifact[],
): CompareVariantsResult["tasks"] {
  const leftById = new Map(leftTasks.map((task) => [task.id, task]));
  const rightById = new Map(rightTasks.map((task) => [task.id, task]));
  const added = rightTasks
    .filter((task) => !leftById.has(task.id))
    .map((task) => task.id)
    .sort();
  const removed = leftTasks
    .filter((task) => !rightById.has(task.id))
    .map((task) => task.id)
    .sort();
  const changed = leftTasks
    .filter((task) => {
      const right = rightById.get(task.id);
      return right !== undefined && JSON.stringify(task) !== JSON.stringify(right);
    })
    .map((task) => task.id)
    .sort();
  return { added, removed, changed, leftCount: leftTasks.length, rightCount: rightTasks.length };
}

export async function comparePlanVariants(
  projectRoot: string,
  leftName: string,
  rightName: string,
  opts: PlanningOpts = {},
): Promise<CompareVariantsResult> {
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const leftVariant = await getPlanVariantByName(opened.db, opened.project.id, leftName);
    const rightVariant = await getPlanVariantByName(opened.db, opened.project.id, rightName);
    if (!leftVariant) notFoundError(`Plan variant ${leftName} not found`, "List variants first.");
    if (!rightVariant) notFoundError(`Plan variant ${rightName} not found`, "List variants first.");
    const leftContents = parseVariantContents(leftVariant);
    const rightContents = parseVariantContents(rightVariant);
    if (!leftContents || !rightContents) {
      validationError("Plan variants must contain prd, stack, and tasks snapshots", [
        `variants: ${leftName}, ${rightName}`,
      ]);
    }
    const requirements = diffRequirementIds(
      parsedVariantPrd(leftContents),
      parsedVariantPrd(rightContents),
    );
    const tasks = taskCompare(
      parsedVariantTasks(leftContents).tasks,
      parsedVariantTasks(rightContents).tasks,
    );
    return {
      left: {
        name: leftVariant.name,
        label: leftVariant.label,
        status: leftVariant.status,
        summary: leftVariant.summary,
      },
      right: {
        name: rightVariant.name,
        label: rightVariant.label,
        status: rightVariant.status,
        summary: rightVariant.summary,
      },
      requirements,
      tasks,
    };
  } finally {
    opened.dbHandle?.close();
  }
}

export interface PickVariantResult {
  variant: PlanVariantDto;
  artifacts: { prd: ArtifactDto; stack: ArtifactDto; tasks: ArtifactDto };
  tasks: TaskDto[];
  staleTaskIds: string[];
}

export async function pickPlanVariant(
  projectRoot: string,
  name: string,
  opts: PlanningOpts = {},
): Promise<PickVariantResult> {
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const variant = await getPlanVariantByName(opened.db, opened.project.id, name);
    if (!variant) notFoundError(`Plan variant ${name} not found`, "List variants first.");
    const contents = parseVariantContents(variant);
    if (!contents)
      validationError("Plan variant is missing snapshot content", [`variant: ${name}`]);
    const prdData = parsedVariantPrd(contents);
    const stackParsed = stackSchema.safeParse(contents.stack);
    if (!stackParsed.success) {
      validationError("Plan variant stack content is invalid", [stackParsed.error.message]);
    }
    const tasksData = parsedVariantTasks(contents);
    assertValidTaskGraph(tasksData.tasks, extractPrdRequirementIds(prdData));
    const prd = await saveArtifactVersion(opened.db, {
      projectId: opened.project.id,
      kind: "prd",
      content: prdData,
      source: "user",
    });
    const stack = await saveArtifactVersion(opened.db, {
      projectId: opened.project.id,
      kind: "stack",
      content: stackParsed.data,
      source: "user",
    });
    const tasksArtifact = await saveArtifactVersion(opened.db, {
      projectId: opened.project.id,
      kind: "tasks",
      content: tasksData,
      source: "user",
    });
    const tasks = await replaceTasksForProject(
      opened.db,
      opened.project.id,
      replaceTaskInputs(tasksData.tasks),
    );
    const selected = (await markPlanVariantSelected(opened.db, opened.project.id, name)) ?? {
      ...variant,
      status: "selected" as const,
    };
    return {
      variant: selected,
      artifacts: { prd, stack, tasks: tasksArtifact },
      tasks,
      staleTaskIds: [],
    };
  } finally {
    opened.dbHandle?.close();
  }
}

async function loadTaskState(
  db: Kysely<Database>,
  projectId: string,
): Promise<{ artifact: TasksArtifact; tasks: TaskArtifact[]; requirementIds: string[] }> {
  const artifactRow = await getArtifactByKind(db, projectId, "tasks");
  if (!artifactRow) notFoundError("Missing tasks artifact", "Run `eka plan` first.");
  const parsed = tasksArtifactSchema.safeParse(artifactRow.content);
  if (!parsed.success) validationError("Stored tasks artifact is invalid", [parsed.error.message]);
  const prdRow = await getArtifactByKind(db, projectId, "prd");
  const requirementIds = prdRow ? extractPrdRequirementIds(prdRow.content) : [];
  return { artifact: parsed.data, tasks: parsed.data.tasks, requirementIds };
}

async function persistTasksArtifact(
  db: Kysely<Database>,
  projectId: string,
  artifact: TasksArtifact,
  requirementIds: string[],
): Promise<{ artifact: ArtifactDto; tasks: TaskDto[] }> {
  assertValidTaskGraph(artifact.tasks, requirementIds);
  const validated = validateArtifactContent("tasks", artifact);
  if (!validated.success) validationError("Invalid tasks artifact", validated.issues);
  const saved = await saveArtifactVersion(db, {
    projectId,
    kind: "tasks",
    content: artifact,
    source: "user",
  });
  const tasks = await replaceTasksForProject(db, projectId, replaceTaskInputs(artifact.tasks));
  return { artifact: saved, tasks };
}

function maxTaskNumber(tasks: TaskArtifact[]): number {
  let max = 0;
  for (const task of tasks) {
    const match = /^T-(\d+)$/.exec(task.id);
    if (match?.[1]) max = Math.max(max, Number.parseInt(match[1], 10));
  }
  return max;
}

function allocateTaskId(used: Set<string>, next: { value: number }): string {
  let candidate = `T-${String(next.value).padStart(2, "0")}`;
  while (used.has(candidate)) {
    next.value += 1;
    candidate = `T-${String(next.value).padStart(2, "0")}`;
  }
  used.add(candidate);
  next.value += 1;
  return candidate;
}

export interface SplitTaskPiece {
  id?: string;
  title: string;
  description?: string;
  dependsOn?: string[];
  requirementIds?: string[];
  acceptance?: string[];
  filesHint?: string[];
  priority?: Priority;
  estimateRuns?: number;
  risk?: TaskRisk | null;
  complexity?: TaskComplexity | null;
}

export interface TaskEditResult {
  artifact: ArtifactDto;
  tasks: TaskDto[];
  staleTaskIds: string[];
}

export async function splitTask(
  projectRoot: string,
  taskId: string,
  pieces: SplitTaskPiece[],
  opts: PlanningOpts = {},
): Promise<TaskEditResult & { newTaskIds: string[] }> {
  if (pieces.length === 0)
    validationError("split requires at least one piece", ["pieces: required"]);
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const state = await loadTaskState(opened.db, opened.project.id);
    const source = state.tasks.find((task) => task.id === taskId);
    if (!source) notFoundError(`Task ${taskId} not found`, "Run `eka task list`.");
    const used = new Set(state.tasks.map((task) => task.id));
    const next = { value: maxTaskNumber(state.tasks) + 1 };
    const pieceIds: string[] = [];
    for (const piece of pieces) {
      if (piece.id !== undefined) {
        const trimmed = piece.id.trim();
        if (trimmed.length === 0 || trimmed === taskId || used.has(trimmed)) {
          validationError("Split pieces must use unique new task ids", [
            `pieces: invalid id ${piece.id}`,
          ]);
        }
        used.add(trimmed);
        pieceIds.push(trimmed);
      } else {
        pieceIds.push(allocateTaskId(used, next));
      }
    }
    const newPieces: TaskArtifact[] = pieces.map((piece, index) => {
      const id = pieceIds[index] ?? allocateTaskId(used, next);
      return {
        id,
        title: piece.title,
        description: piece.description ?? `${source.description}\n\nSplit: ${piece.title}`,
        dependsOn: piece.dependsOn ?? [...source.dependsOn],
        requirementIds: piece.requirementIds ?? [...source.requirementIds],
        acceptance: piece.acceptance ?? [...source.acceptance],
        filesHint: piece.filesHint ?? [...source.filesHint],
        priority: piece.priority ?? source.priority,
        estimateRuns: piece.estimateRuns ?? source.estimateRuns,
        ...(piece.risk !== undefined
          ? { risk: piece.risk }
          : source.risk !== undefined
            ? { risk: source.risk }
            : {}),
        ...(piece.complexity !== undefined
          ? { complexity: piece.complexity }
          : source.complexity !== undefined
            ? { complexity: source.complexity }
            : {}),
      };
    });
    const remaining = state.tasks
      .filter((task) => task.id !== taskId)
      .map((task) => ({
        ...task,
        dependsOn: task.dependsOn.flatMap((dependency) =>
          dependency === taskId ? pieceIds : [dependency],
        ),
      }));
    remaining.push(...newPieces);
    const artifact: TasksArtifact = { ...state.artifact, tasks: remaining };
    const saved = await persistTasksArtifact(
      opened.db,
      opened.project.id,
      artifact,
      state.requirementIds,
    );
    return { ...saved, staleTaskIds: [], newTaskIds: pieceIds };
  } finally {
    opened.dbHandle?.close();
  }
}

function highestTag<T extends TaskRisk | TaskComplexity>(
  values: Array<T | null | undefined>,
): T | null {
  const presentValues = values.filter((value): value is T => value !== null && value !== undefined);
  if (presentValues.length === 0) return null;
  const rank: Record<string, number> = { low: 0, medium: 1, high: 2 };
  presentValues.sort((a, b) => (rank[a] ?? 0) - (rank[b] ?? 0));
  return presentValues[presentValues.length - 1] ?? null;
}

export async function mergeTasks(
  projectRoot: string,
  taskIds: string[],
  options: { id?: string; title?: string; description?: string } = {},
  opts: PlanningOpts = {},
): Promise<TaskEditResult & { mergedTaskId: string; removedTaskIds: string[] }> {
  const uniqueIds = [...new Set(taskIds)];
  if (uniqueIds.length < 2) {
    validationError("merge requires at least two task ids", ["taskIds: at least two required"]);
  }
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const state = await loadTaskState(opened.db, opened.project.id);
    const sources = uniqueIds.map((id) => state.tasks.find((task) => task.id === id));
    const missing = uniqueIds.filter((_, index) => sources[index] === undefined);
    if (missing.length > 0) {
      notFoundError(`Task(s) not found: ${missing.join(", ")}`, "Run `eka task list`.");
    }
    const present = sources as TaskArtifact[];
    const sourceIds = new Set(present.map((task) => task.id));
    const used = new Set(state.tasks.map((task) => task.id));
    let mergedId: string;
    if (options.id !== undefined) {
      const trimmed = options.id.trim();
      if (trimmed.length === 0) validationError("Merged task id is required", ["id: required"]);
      if (used.has(trimmed) && !sourceIds.has(trimmed)) {
        validationError("Merged task id already exists", ["id: choose a new task id"]);
      }
      mergedId = trimmed;
    } else {
      mergedId = allocateTaskId(used, { value: maxTaskNumber(state.tasks) + 1 });
    }
    const unique = (values: string[]): string[] => [...new Set(values)];
    const merged: TaskArtifact = {
      id: mergedId,
      title: options.title ?? `Merged: ${present.map((task) => task.title).join(" + ")}`,
      description: options.description ?? present.map((task) => task.description).join("\n\n"),
      dependsOn: unique(
        present
          .flatMap((task) => task.dependsOn)
          .filter((dependency) => !sourceIds.has(dependency)),
      ),
      requirementIds: unique(present.flatMap((task) => task.requirementIds)),
      acceptance: unique(present.flatMap((task) => task.acceptance)),
      filesHint: unique(present.flatMap((task) => task.filesHint)),
      priority: present.reduce<Priority>(
        (lowest, task) => Math.min(task.priority, lowest) as Priority,
        3,
      ),
      estimateRuns: present.reduce((sum, task) => sum + task.estimateRuns, 0),
      risk: highestTag(present.map((task) => task.risk)),
      complexity: highestTag(present.map((task) => task.complexity)),
    };
    const remaining = state.tasks
      .filter((task) => !sourceIds.has(task.id))
      .map((task) => ({
        ...task,
        dependsOn: unique(
          task.dependsOn.flatMap((dependency) =>
            sourceIds.has(dependency) ? [mergedId] : [dependency],
          ),
        ).filter((dependency) => dependency !== task.id),
      }));
    remaining.push(merged);
    const artifact: TasksArtifact = { ...state.artifact, tasks: remaining };
    const saved = await persistTasksArtifact(
      opened.db,
      opened.project.id,
      artifact,
      state.requirementIds,
    );
    return {
      ...saved,
      staleTaskIds: [],
      mergedTaskId: mergedId,
      removedTaskIds: [...sourceIds].sort(),
    };
  } finally {
    opened.dbHandle?.close();
  }
}

export async function editTaskDependencies(
  projectRoot: string,
  taskId: string,
  edit: { add?: string[]; remove?: string[]; set?: string[] },
  opts: PlanningOpts = {},
): Promise<TaskEditResult> {
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const state = await loadTaskState(opened.db, opened.project.id);
    const target = state.tasks.find((task) => task.id === taskId);
    if (!target) notFoundError(`Task ${taskId} not found`, "Run `eka task list`.");
    let next = edit.set !== undefined ? [...edit.set] : [...target.dependsOn];
    if (edit.add !== undefined) next = [...next, ...edit.add];
    if (edit.remove !== undefined) {
      const remove = new Set(edit.remove);
      next = next.filter((dependency) => !remove.has(dependency));
    }
    next = [...new Set(next)].sort();
    const artifact: TasksArtifact = {
      ...state.artifact,
      tasks: state.tasks.map((task) => (task.id === taskId ? { ...task, dependsOn: next } : task)),
    };
    const saved = await persistTasksArtifact(
      opened.db,
      opened.project.id,
      artifact,
      state.requirementIds,
    );
    return { ...saved, staleTaskIds: [] };
  } finally {
    opened.dbHandle?.close();
  }
}

export async function updateTaskTags(
  projectRoot: string,
  taskId: string,
  tags: { risk?: TaskRisk | null; complexity?: TaskComplexity | null },
  opts: PlanningOpts = {},
): Promise<TaskEditResult & { task: TaskDto }> {
  if (tags.risk === undefined && tags.complexity === undefined) {
    validationError("No risk or complexity tag supplied", [
      "risk/complexity: at least one required",
    ]);
  }
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const state = await loadTaskState(opened.db, opened.project.id);
    if (!state.tasks.some((task) => task.id === taskId)) {
      notFoundError(`Task ${taskId} not found`, "Run `eka task list`.");
    }
    const artifact: TasksArtifact = {
      ...state.artifact,
      tasks: state.tasks.map((task) => {
        if (task.id !== taskId) return task;
        const next = { ...task };
        if (tags.risk !== undefined) next.risk = tags.risk;
        if (tags.complexity !== undefined) next.complexity = tags.complexity;
        return next;
      }),
    };
    const saved = await persistTasksArtifact(
      opened.db,
      opened.project.id,
      artifact,
      state.requirementIds,
    );
    const task = saved.tasks.find((candidate) => candidate.id === taskId);
    if (!task) notFoundError(`Task ${taskId} not found after update`, "Retry the command.");
    return { ...saved, staleTaskIds: [], task };
  } finally {
    opened.dbHandle?.close();
  }
}

export interface GenerateAdrInput {
  title?: string;
  decision?: string;
  context?: string;
  consequences?: string;
  status?: AdrStatus;
  taskId?: string;
}

export async function generateAdrs(
  projectRoot: string,
  input: GenerateAdrInput = {},
  opts: PlanningOpts = {},
): Promise<AdrDto[]> {
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const prdArtifact = await getArtifactByKind(opened.db, opened.project.id, "prd");
    const defaultContext =
      input.context ??
      (prdArtifact ? (requirementsFromPrd(prdArtifact.content)[0]?.statement ?? "") : "");
    if (input.decision !== undefined && input.decision.trim().length > 0) {
      const decision = input.decision.trim();
      const adr = await createAdr(opened.db, {
        projectId: opened.project.id,
        title: input.title?.trim() || `ADR: ${decision.slice(0, 60)}`,
        status: input.status ?? "proposed",
        context: defaultContext,
        decision,
        consequences: input.consequences ?? "",
        taskId: input.taskId ?? null,
      });
      return [adr];
    }
    const stackArtifact = await getArtifactByKind(opened.db, opened.project.id, "stack");
    if (!stackArtifact) notFoundError("Missing stack artifact", "Run `eka plan` first.");
    const parsed = stackSchema.safeParse(stackArtifact.content);
    if (!parsed.success)
      validationError("Stored stack artifact is invalid", [parsed.error.message]);
    const consequences = input.consequences ?? parsed.data.risks.join("; ");
    const created: AdrDto[] = [];
    for (const rationale of parsed.data.rationale) {
      const adr = await createAdr(opened.db, {
        projectId: opened.project.id,
        title: input.title?.trim() || `Adopt ${rationale.choice}`,
        status: input.status ?? "proposed",
        context: defaultContext,
        decision: `${rationale.choice}: ${rationale.why}`,
        consequences,
        taskId: input.taskId ?? null,
      });
      created.push(adr);
    }
    return created;
  } finally {
    opened.dbHandle?.close();
  }
}

export async function listAdrsForProject(
  projectRoot: string,
  opts: PlanningOpts = {},
): Promise<AdrDto[]> {
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    return await listAdrs(opened.db, opened.project.id);
  } finally {
    opened.dbHandle?.close();
  }
}

export async function updateAdrStatusForProject(
  projectRoot: string,
  id: string,
  status: AdrStatus,
  opts: PlanningOpts = {},
): Promise<AdrDto> {
  const opened = await openPlanningProject(projectRoot, opts);
  try {
    const existing = await getAdrById(opened.db, id);
    if (!existing || existing.projectId !== opened.project.id) {
      notFoundError(`ADR ${id} not found`, "Run `eka plan adrs` to list ADRs.");
    }
    const updated = await updateAdrStatus(opened.db, id, status);
    if (!updated) notFoundError(`ADR ${id} not found`, "Run `eka plan adrs` to list ADRs.");
    return updated;
  } finally {
    opened.dbHandle?.close();
  }
}
