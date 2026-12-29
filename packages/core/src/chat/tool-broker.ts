import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  CHAT_TOOL_NAMES,
  type ChatToolName,
  type ChatToolScope,
  EkaError,
  isSafeRelativePath,
  type ProjectConfig,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { z } from "zod";
import { createPolicy, evaluateToolCall, redactOutput } from "../agent/policy";
import { capToolOutput, matchesGlob, spawnCommand, walkFiles } from "../agent/tools";
import type { Database } from "../db/schema";
import type { LlmToolDefinition } from "../llm/types";
import {
  CHAT_COMMAND_TIMEOUT_DEFAULT_SECONDS,
  CHAT_COMMAND_TIMEOUT_MAX_SECONDS,
  CHAT_LIST_DEPTH,
  CHAT_LIST_MAX_ENTRIES,
  CHAT_OUTPUT_MAX_BYTES,
  CHAT_READ_MAX_BYTES,
  CHAT_SEARCH_MAX_FILES,
  CHAT_SEARCH_MAX_MATCHES,
  CHAT_WRITE_MAX_BYTES,
} from "./constants";
import { runGitReadOnly, validateGitPath } from "./git-tools";
import {
  collectProjectSummary,
  getProjectTaskDetails,
  readProjectArtifact,
} from "./project-inspection";

export type { ChatToolName };

export interface ChatToolRuntimeContext {
  projectRoot: string | null;
  homeDir: string;
  policy: ProjectConfig["policy"];
  knownSecrets?: string[];
  db?: Kysely<Database>;
  projectId?: string | null;
}

export interface PreparedChatToolCall {
  toolName: ChatToolName;
  input: Record<string, unknown>;
  scope: ChatToolScope;
  riskWarning: string | null;
  policyDecision: "allow" | "ask" | "deny";
  policyReason: string;
}

export interface ChatToolExecutionResult {
  ok: boolean;
  output: string;
  error?: string;
  exitCode?: number;
}

const pathSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0, "Path must not be blank");

const relativePathSchema = pathSchema.refine(
  (value) => isSafeRelativePath(value),
  "Path must be a safe relative path inside the project root",
);

const PROJECT_READ_TOOLS: ReadonlySet<ChatToolName> = new Set([
  "git_diff",
  "git_log",
  "project_summary",
  "read_artifact",
  "task_details",
]);

const chatToolSchemas = {
  read_file: z.strictObject({
    path: pathSchema,
    offset: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(2000).optional(),
  }),
  list_dir: z.strictObject({
    path: pathSchema,
  }),
  search_files: z.strictObject({
    path: pathSchema,
    query: z.string().min(1),
    glob: z.string().min(1).optional(),
  }),
  write_file: z.strictObject({
    path: pathSchema,
    content: z.string().max(CHAT_WRITE_MAX_BYTES),
  }),
  edit_file: z.strictObject({
    path: pathSchema,
    oldText: z.string().min(1),
    newText: z.string(),
    replaceAll: z.boolean().optional(),
  }),
  run_command: z.strictObject({
    command: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0, "Command must not be blank"),
    cwd: pathSchema.optional(),
    timeout: z.number().int().min(1).max(CHAT_COMMAND_TIMEOUT_MAX_SECONDS).optional(),
  }),
  git_diff: z.strictObject({
    path: relativePathSchema.optional(),
    staged: z.boolean().optional(),
    context: z.number().int().min(0).max(12).optional(),
  }),
  git_log: z.strictObject({
    limit: z.number().int().min(1).max(20).optional(),
    path: relativePathSchema.optional(),
  }),
  project_summary: z.strictObject({}),
  read_artifact: z.strictObject({
    kind: z.enum(["prd", "stack", "tasks"]),
  }),
  task_details: z.strictObject({
    taskId: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0, "Task id must not be blank"),
  }),
} satisfies Record<ChatToolName, z.ZodType>;

const READ_DEFAULT_LINES = 200;
const SEARCH_FILE_MAX_BYTES = 512 * 1024;

function definition(
  name: ChatToolName,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
): LlmToolDefinition {
  return {
    name,
    description,
    parameters: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
  };
}

export function getChatToolDefinitions(): LlmToolDefinition[] {
  return [
    definition(
      "read_file",
      "Read a UTF-8 text file with line numbers. Relative paths resolve from the project root or home directory.",
      {
        path: { type: "string", description: "Absolute path, ~ path, or relative path." },
        offset: { type: "integer", minimum: 1, description: "1-based first line." },
        limit: { type: "integer", minimum: 1, maximum: 2000, description: "Maximum lines." },
      },
      ["path"],
    ),
    definition(
      "list_dir",
      "List files and directories below a path (two levels deep, capped).",
      {
        path: { type: "string", description: "Directory to list." },
      },
      ["path"],
    ),
    definition(
      "search_files",
      "Search text files for a literal substring, optionally filtered by a glob.",
      {
        path: { type: "string", description: "File or directory to search." },
        query: { type: "string", description: "Literal text to find." },
        glob: { type: "string", description: "Optional glob such as **/*.ts." },
      },
      ["path", "query"],
    ),
    definition(
      "write_file",
      "Create or overwrite a text file, creating parent directories as needed.",
      {
        path: { type: "string", description: "File to write." },
        content: { type: "string", description: "Full UTF-8 file contents (max 200KB)." },
      },
      ["path", "content"],
    ),
    definition(
      "edit_file",
      "Replace text in an existing file. Fails if oldText is missing or ambiguous unless replaceAll is true.",
      {
        path: { type: "string", description: "File to edit." },
        oldText: { type: "string", description: "Exact existing text to replace." },
        newText: { type: "string", description: "Replacement text." },
        replaceAll: { type: "boolean", description: "Replace every occurrence." },
      },
      ["path", "oldText", "newText"],
    ),
    definition(
      "run_command",
      "Run a shell command in the project root or home directory with a timeout. Requires user approval.",
      {
        command: { type: "string", description: "Shell command to execute." },
        cwd: { type: "string", description: "Working directory (defaults to project root/home)." },
        timeout: {
          type: "integer",
          minimum: 1,
          maximum: CHAT_COMMAND_TIMEOUT_MAX_SECONDS,
          description: "Timeout in seconds (default 60, max 300).",
        },
      },
      ["command"],
    ),
    definition(
      "git_diff",
      "Show the project's working tree or staged git diff for an optional relative path. Read-only; requires approval.",
      {
        path: { type: "string", description: "Optional path relative to the project root." },
        staged: { type: "boolean", description: "Show staged changes instead of working tree." },
        context: {
          type: "integer",
          minimum: 0,
          maximum: 12,
          description: "Context lines (default 3).",
        },
      },
      [],
    ),
    definition(
      "git_log",
      "Show recent git commits for the project with an optional relative path filter. Read-only; requires approval.",
      {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "Number of commits (default 10).",
        },
        path: { type: "string", description: "Optional path relative to the project root." },
      },
      [],
    ),
    definition(
      "project_summary",
      "Summarize the current project: organization, design guide, artifacts, task counts, and recent runs. Read-only; requires approval.",
      {},
      [],
    ),
    definition(
      "read_artifact",
      "Read the current PRD, stack, or tasks artifact JSON for the current project. Read-only; requires approval.",
      {
        kind: {
          type: "string",
          enum: ["prd", "stack", "tasks"],
          description: "Artifact kind to read.",
        },
      },
      ["kind"],
    ),
    definition(
      "task_details",
      "Show a task and its run history for the current project. Read-only; requires approval.",
      {
        taskId: { type: "string", description: "Task ID such as T-01." },
      },
      ["taskId"],
    ),
  ];
}

function validationError(toolName: string, issues: string[]): EkaError {
  return new EkaError("VALIDATION_ERROR", `Invalid input for ${toolName}`, {
    details: { issues },
  });
}

export function validateChatToolInput(
  toolName: ChatToolName,
  input: unknown,
): Record<string, unknown> {
  const schema = chatToolSchemas[toolName];
  if (!schema) {
    throw validationError(String(toolName), [`Unknown tool: ${String(toolName)}`]);
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    });
    throw validationError(toolName, issues);
  }
  return parsed.data as Record<string, unknown>;
}

export function resolveChatPath(
  rawPath: string,
  context: Pick<ChatToolRuntimeContext, "projectRoot" | "homeDir">,
): string {
  if (rawPath.length === 0 || rawPath.includes("\0")) {
    throw new EkaError("VALIDATION_ERROR", "Path must be a non-empty string without NUL bytes");
  }
  let expanded = rawPath;
  if (rawPath === "~") {
    expanded = context.homeDir;
  } else if (rawPath.startsWith("~/")) {
    expanded = join(context.homeDir, rawPath.slice(2));
  }
  if (isAbsolute(expanded)) return resolve(expanded);
  const base = context.projectRoot ?? context.homeDir;
  return resolve(base, expanded);
}

function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(resolve(root), target);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  return true;
}

/** Resolve symlinks for an existing path or its nearest existing ancestor. */
function resolveRealPathForScope(path: string): string | null {
  let current = resolve(path);
  const suffix: string[] = [];
  for (;;) {
    try {
      const stats = lstatSync(current);
      if (stats.isSymbolicLink()) {
        try {
          return join(realpathSync(current), ...[...suffix].reverse());
        } catch {
          return null;
        }
      }
      return join(realpathSync(current), ...[...suffix].reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
      const parent = dirname(current);
      if (parent === current) return null;
      suffix.push(basename(current));
      current = parent;
    }
  }
}

function inputPathForTool(toolName: ChatToolName, input: Record<string, unknown>): string {
  if (toolName === "run_command") {
    return typeof input.cwd === "string" && input.cwd.length > 0 ? input.cwd : ".";
  }
  if (PROJECT_READ_TOOLS.has(toolName)) {
    return typeof input.path === "string" ? input.path : ".";
  }
  return typeof input.path === "string" ? input.path : "";
}

function requireProjectReadContext(
  toolName: ChatToolName,
  context: ChatToolRuntimeContext,
): { db: Kysely<Database>; projectId: string; projectRoot: string } {
  if (context.projectRoot === null || !context.projectId || !context.db) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `${toolName} requires a project-scoped chat. Open a project chat and try again.`,
    );
  }
  return { db: context.db, projectId: context.projectId, projectRoot: context.projectRoot };
}

export function classifyChatToolScope(
  toolName: ChatToolName,
  input: Record<string, unknown>,
  context: Pick<ChatToolRuntimeContext, "projectRoot" | "homeDir">,
): ChatToolScope {
  if (context.projectRoot === null) return "outside_project";
  const target = resolveChatPath(inputPathForTool(toolName, input), context);
  const realRoot = resolveRealPathForScope(context.projectRoot);
  const realTarget = resolveRealPathForScope(target);
  if (realRoot === null || realTarget === null) return "outside_project";
  return isInsideRoot(realRoot, realTarget) ? "inside_project" : "outside_project";
}

export function prepareChatToolCall(
  toolName: ChatToolName,
  input: unknown,
  context: ChatToolRuntimeContext,
): PreparedChatToolCall {
  if (!CHAT_TOOL_NAMES.includes(toolName)) {
    throw validationError(String(toolName), [`Unknown tool: ${String(toolName)}`]);
  }
  const validated = validateChatToolInput(toolName, input);
  if (PROJECT_READ_TOOLS.has(toolName)) {
    const project = requireProjectReadContext(toolName, context);
    if (typeof validated.path === "string") {
      validateGitPath(project.projectRoot, validated.path);
    }
  }
  const scope = classifyChatToolScope(toolName, validated, context);
  let policyDecision: PreparedChatToolCall["policyDecision"] = "allow";
  let policyReason = "Tool does not execute commands";
  if (toolName === "run_command") {
    const policy = createPolicy({
      policy: {
        allow: context.policy.allow,
        deny: context.policy.deny,
        requireConfirmation: context.policy.requireConfirmation,
      },
      mode: context.policy.mode,
      ...(context.knownSecrets ? { knownSecrets: context.knownSecrets } : {}),
    });
    const decision = evaluateToolCall(policy, { tool: toolName, input: validated });
    policyDecision = decision.decision;
    policyReason = decision.reason;
  } else if (PROJECT_READ_TOOLS.has(toolName)) {
    policyDecision = "ask";
    policyReason = "Read-only project inspection requires your approval.";
  }
  return {
    toolName,
    input: validated,
    scope,
    riskWarning: policyDecision === "ask" ? policyReason : null,
    policyDecision,
    policyReason,
  };
}

function sanitizeText(text: string, context: ChatToolRuntimeContext): string {
  const redacted = redactOutput(text, context.knownSecrets ?? []);
  return capToolOutput(redacted, CHAT_OUTPUT_MAX_BYTES);
}

function failure(error: unknown, context: ChatToolRuntimeContext): ChatToolExecutionResult {
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, output: "", error: sanitizeText(message, context) };
}

function readTextFile(
  target: string,
  context: ChatToolRuntimeContext,
): { ok: true; text: string } | { ok: false; result: ChatToolExecutionResult } {
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(target);
  } catch (error) {
    return { ok: false, result: failure(error, context) };
  }
  if (!stats.isFile()) {
    return { ok: false, result: { ok: false, output: "", error: "Path is not a file" } };
  }
  if (stats.size > CHAT_READ_MAX_BYTES) {
    return {
      ok: false,
      result: {
        ok: false,
        output: "",
        error: `File exceeds the ${CHAT_READ_MAX_BYTES}-byte read limit`,
      },
    };
  }
  const buffer = readFileSync(target);
  if (buffer.includes(0)) {
    return { ok: false, result: { ok: false, output: "", error: "File appears to be binary" } };
  }
  return { ok: true, text: buffer.toString("utf8") };
}

async function executeReadFile(
  input: Record<string, unknown>,
  context: ChatToolRuntimeContext,
): Promise<ChatToolExecutionResult> {
  const target = resolveChatPath(String(input.path), context);
  const read = readTextFile(target, context);
  if (!read.ok) return read.result;
  const offset = typeof input.offset === "number" ? input.offset : 1;
  const limit = typeof input.limit === "number" ? input.limit : READ_DEFAULT_LINES;
  const lines = read.text.split(/\r?\n/);
  const selected = lines.slice(offset - 1, offset - 1 + limit);
  const numbered = selected.map((line, index) => `${offset + index}: ${line}`).join("\n");
  return { ok: true, output: sanitizeText(numbered, context) };
}

function executeListDir(
  input: Record<string, unknown>,
  context: ChatToolRuntimeContext,
): ChatToolExecutionResult {
  const target = resolveChatPath(String(input.path), context);
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(target);
  } catch (error) {
    return failure(error, context);
  }
  if (!stats.isDirectory()) {
    return { ok: false, output: "", error: "Path is not a directory" };
  }
  const entries: string[] = [];
  walkFiles(target, target, CHAT_LIST_DEPTH, entries, CHAT_LIST_MAX_ENTRIES);
  const lines = entries.map((entry) => {
    const rel = relative(target, entry) || ".";
    return entry.endsWith("/") ? `${rel}/` : rel;
  });
  return {
    ok: true,
    output: sanitizeText(lines.length > 0 ? lines.join("\n") : "(empty directory)", context),
  };
}

function executeSearchFiles(
  input: Record<string, unknown>,
  context: ChatToolRuntimeContext,
): ChatToolExecutionResult {
  const target = resolveChatPath(String(input.path), context);
  const query = String(input.query);
  const glob = typeof input.glob === "string" ? input.glob : undefined;
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(target);
  } catch (error) {
    return failure(error, context);
  }
  const files: string[] = [];
  let baseDir = target;
  if (stats.isDirectory()) {
    walkFiles(target, target, 16, files, CHAT_SEARCH_MAX_FILES);
  } else if (stats.isFile()) {
    files.push(target);
    baseDir = dirname(target);
  } else {
    return { ok: false, output: "", error: "Path is not a file or directory" };
  }
  const matches: string[] = [];
  for (const file of files) {
    if (matches.length >= CHAT_SEARCH_MAX_MATCHES) break;
    const relForGlob = relative(baseDir, file).split(sep).join("/");
    if (!matchesGlob(relForGlob, glob)) continue;
    let fileStats: ReturnType<typeof statSync>;
    try {
      fileStats = statSync(file);
    } catch {
      continue;
    }
    if (!fileStats.isFile() || fileStats.size > SEARCH_FILE_MAX_BYTES) continue;
    let text: string;
    try {
      const buffer = readFileSync(file);
      if (buffer.includes(0)) continue;
      text = buffer.toString("utf8");
    } catch {
      continue;
    }
    const display = relative(context.projectRoot ?? context.homeDir, file) || file;
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (matches.length >= CHAT_SEARCH_MAX_MATCHES) break;
      const line = lines[index] ?? "";
      if (line.includes(query)) {
        const snippet = line.trim().slice(0, 240);
        matches.push(`${display}:${index + 1}: ${snippet}`);
      }
    }
  }
  return {
    ok: true,
    output: sanitizeText(matches.length > 0 ? matches.join("\n") : "No matches.", context),
  };
}

function executeWriteFile(
  input: Record<string, unknown>,
  context: ChatToolRuntimeContext,
): ChatToolExecutionResult {
  const target = resolveChatPath(String(input.path), context);
  const content = String(input.content);
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  } catch (error) {
    return failure(error, context);
  }
  const bytes = Buffer.byteLength(content, "utf8");
  return { ok: true, output: sanitizeText(`Wrote ${bytes} bytes to ${target}`, context) };
}

function executeEditFile(
  input: Record<string, unknown>,
  context: ChatToolRuntimeContext,
): ChatToolExecutionResult {
  const target = resolveChatPath(String(input.path), context);
  const oldText = String(input.oldText);
  const newText = String(input.newText);
  const replaceAll = input.replaceAll === true;
  if (!existsSync(target)) {
    return { ok: false, output: "", error: "File does not exist" };
  }
  const read = readTextFile(target, context);
  if (!read.ok) return read.result;
  const occurrences = read.text.split(oldText).length - 1;
  if (occurrences === 0) {
    return { ok: false, output: "", error: "oldText was not found in the file" };
  }
  if (occurrences > 1 && !replaceAll) {
    return {
      ok: false,
      output: "",
      error: `oldText matched ${occurrences} times; set replaceAll or provide more context`,
    };
  }
  const count = replaceAll ? occurrences : 1;
  const next = replaceAll
    ? read.text.split(oldText).join(newText)
    : read.text.replace(oldText, () => newText);
  if (Buffer.byteLength(next, "utf8") > CHAT_WRITE_MAX_BYTES) {
    return {
      ok: false,
      output: "",
      error: `Resulting file exceeds the ${CHAT_WRITE_MAX_BYTES}-byte write limit`,
    };
  }
  try {
    writeFileSync(target, next, "utf8");
  } catch (error) {
    return failure(error, context);
  }
  return {
    ok: true,
    output: sanitizeText(
      `Edited ${target}: ${count} replacement${count === 1 ? "" : "s"}`,
      context,
    ),
  };
}

async function executeRunCommand(
  input: Record<string, unknown>,
  context: ChatToolRuntimeContext,
  signal?: AbortSignal,
): Promise<ChatToolExecutionResult> {
  const command = String(input.command);
  const cwd =
    typeof input.cwd === "string" && input.cwd.length > 0
      ? resolveChatPath(input.cwd, context)
      : (context.projectRoot ?? context.homeDir);
  const timeout =
    typeof input.timeout === "number" ? input.timeout : CHAT_COMMAND_TIMEOUT_DEFAULT_SECONDS;
  if (signal?.aborted) {
    return { ok: false, output: "", error: "Command cancelled" };
  }
  const result = await spawnCommand({
    command,
    cwd,
    timeoutSeconds: timeout,
    ...(signal ? { signal } : {}),
  });
  const output = sanitizeText(result.output ?? "", context);
  if (result.ok) {
    return {
      ok: true,
      output,
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
    };
  }
  return {
    ok: false,
    output,
    error: sanitizeText(result.summary, context),
    ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
  };
}

async function executeGitDiff(
  input: Record<string, unknown>,
  context: ChatToolRuntimeContext & { signal?: AbortSignal },
): Promise<ChatToolExecutionResult> {
  const project = requireProjectReadContext("git_diff", context);
  const path = typeof input.path === "string" ? input.path : undefined;
  if (path !== undefined) validateGitPath(project.projectRoot, path);
  const args = [
    "diff",
    "--no-color",
    "--no-ext-diff",
    `--unified=${typeof input.context === "number" ? input.context : 3}`,
    ...(input.staged === true ? ["--cached"] : []),
    ...(path ? ["--", path] : []),
  ];
  try {
    const result = await runGitReadOnly(project.projectRoot, args, {
      ...(context.signal ? { signal: context.signal } : {}),
    });
    return {
      ok: true,
      output: sanitizeText(result.stdout.length > 0 ? result.stdout : "(no changes)", context),
    };
  } catch (error) {
    return failure(error, context);
  }
}

async function executeGitLog(
  input: Record<string, unknown>,
  context: ChatToolRuntimeContext & { signal?: AbortSignal },
): Promise<ChatToolExecutionResult> {
  const project = requireProjectReadContext("git_log", context);
  const path = typeof input.path === "string" ? input.path : undefined;
  if (path !== undefined) validateGitPath(project.projectRoot, path);
  const limit = typeof input.limit === "number" ? input.limit : 10;
  const args = [
    "log",
    "-n",
    String(limit),
    "--date=short",
    "--pretty=format:%h%x09%ad%x09%s",
    ...(path ? ["--", path] : []),
  ];
  try {
    const result = await runGitReadOnly(project.projectRoot, args, {
      ...(context.signal ? { signal: context.signal } : {}),
    });
    return {
      ok: true,
      output: sanitizeText(result.stdout.length > 0 ? result.stdout : "(no commits)", context),
    };
  } catch (error) {
    return failure(error, context);
  }
}

async function executeProjectSummary(
  context: ChatToolRuntimeContext & { signal?: AbortSignal },
): Promise<ChatToolExecutionResult> {
  const project = requireProjectReadContext("project_summary", context);
  const summary = await collectProjectSummary(project.db, project.projectId);
  if (!summary) {
    return {
      ok: false,
      output: "",
      error: sanitizeText("Project was not found.", context),
    };
  }
  return { ok: true, output: sanitizeText(JSON.stringify(summary, null, 2), context) };
}

async function executeReadArtifact(
  input: Record<string, unknown>,
  context: ChatToolRuntimeContext & { signal?: AbortSignal },
): Promise<ChatToolExecutionResult> {
  const project = requireProjectReadContext("read_artifact", context);
  const kind = input.kind as "prd" | "stack" | "tasks";
  const artifact = await readProjectArtifact(project.db, project.projectId, kind);
  if (!artifact) {
    return {
      ok: false,
      output: "",
      error: sanitizeText(`No ${kind} artifact exists for this project yet.`, context),
    };
  }
  const output = `Version ${artifact.currentVersion} (updated ${artifact.updatedAt})\n${artifact.content}`;
  return { ok: true, output: sanitizeText(output, context) };
}

async function executeTaskDetails(
  input: Record<string, unknown>,
  context: ChatToolRuntimeContext & { signal?: AbortSignal },
): Promise<ChatToolExecutionResult> {
  const project = requireProjectReadContext("task_details", context);
  const taskId = String(input.taskId);
  const details = await getProjectTaskDetails(project.db, project.projectId, taskId);
  if (!details) {
    return {
      ok: false,
      output: "",
      error: sanitizeText(`Task ${taskId} was not found in this project.`, context),
    };
  }
  return { ok: true, output: sanitizeText(JSON.stringify(details, null, 2), context) };
}

export async function executeChatToolCall(
  prepared: PreparedChatToolCall,
  context: ChatToolRuntimeContext & { signal?: AbortSignal },
): Promise<ChatToolExecutionResult> {
  if (prepared.policyDecision === "deny") {
    throw new EkaError("POLICY_DENIED", prepared.policyReason || "Tool call denied by policy");
  }
  const input = validateChatToolInput(prepared.toolName, prepared.input);
  switch (prepared.toolName) {
    case "read_file":
      return executeReadFile(input, context);
    case "list_dir":
      return executeListDir(input, context);
    case "search_files":
      return executeSearchFiles(input, context);
    case "write_file":
      return executeWriteFile(input, context);
    case "edit_file":
      return executeEditFile(input, context);
    case "run_command":
      return executeRunCommand(input, context, context.signal);
    case "git_diff":
      return executeGitDiff(input, context);
    case "git_log":
      return executeGitLog(input, context);
    case "project_summary":
      return executeProjectSummary(context);
    case "read_artifact":
      return executeReadArtifact(input, context);
    case "task_details":
      return executeTaskDetails(input, context);
    default:
      throw validationError(String(prepared.toolName), [
        `Unknown tool: ${String(prepared.toolName)}`,
      ]);
  }
}
