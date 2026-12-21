import { z } from "zod";
import { EkaError } from "../errors";

export const toolNames = [
  "read_file",
  "list_dir",
  "search",
  "write_file",
  "edit_file",
  "run_command",
  "run_tests",
  "git_status",
  "finish",
] as const;

export type ToolName = (typeof toolNames)[number];

export function isSafeToolPath(path: string): boolean {
  if (path.length === 0 || path.includes("\0") || path.includes("\\")) return false;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return false;
  const segments = path.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

const safeToolPathSchema = z.string().superRefine((value, ctx) => {
  if (!isSafeToolPath(value)) {
    ctx.addIssue({
      code: "custom",
      message:
        "Path must be a safe relative path without '..', absolute prefixes, backslashes or NUL bytes",
    });
  }
});

const nonEmptyString = z.string().trim().min(1);
const intSchema = z.number().int();

export const readFileSchema = z
  .strictObject({
    path: safeToolPathSchema,
    startLine: intSchema.min(1).optional(),
    endLine: intSchema.min(1).optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.startLine !== undefined &&
      value.endLine !== undefined &&
      value.endLine < value.startLine
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["endLine"],
        message: "endLine must be greater than or equal to startLine",
      });
    }
  });

export const listDirSchema = z.strictObject({
  path: safeToolPathSchema.default("."),
  depth: intSchema.min(1).max(4).default(2),
});

export const searchSchema = z.strictObject({
  pattern: nonEmptyString.max(200),
  glob: z.string().max(200).optional(),
  maxResults: intSchema.min(1).max(100).default(50),
});

export const writeFileSchema = z.strictObject({
  path: safeToolPathSchema,
  content: z.string().max(1_000_000),
});

export const editFileSchema = z.strictObject({
  path: safeToolPathSchema,
  old: nonEmptyString.max(200_000),
  new: z.string().max(200_000),
});

export const runCommandSchema = z.strictObject({
  command: nonEmptyString.max(8_000),
  cwd: safeToolPathSchema.optional(),
  timeout: intSchema.min(1).max(300).default(120),
});

export const runTestsSchema = z.strictObject({
  filter: z.string().max(200).optional(),
});

export const gitStatusSchema = z.strictObject({});

export const finishInputSchema = z.strictObject({
  summary: nonEmptyString.max(4_000),
  testsRun: z.boolean(),
  risks: z.array(z.string().max(500)).max(20).default([]),
});

export const toolSchemas = {
  read_file: readFileSchema,
  list_dir: listDirSchema,
  search: searchSchema,
  write_file: writeFileSchema,
  edit_file: editFileSchema,
  run_command: runCommandSchema,
  run_tests: runTestsSchema,
  git_status: gitStatusSchema,
  finish: finishInputSchema,
} as const;

export type ToolSchemas = typeof toolSchemas;

export type ToolInput<Name extends ToolName> = z.infer<(typeof toolSchemas)[Name]>;

export const toolCallSchema = z.strictObject({
  name: z.enum(toolNames),
  input: z.unknown(),
});

export type ToolCall = { name: ToolName; input: unknown };

function formatIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): string[] {
  return issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
}

export function parseToolCall(raw: unknown): ToolCall {
  const shape = toolCallSchema.safeParse(raw);
  if (!shape.success) {
    throw new EkaError("VALIDATION_ERROR", "Invalid tool call", {
      details: { issues: formatIssues(shape.error.issues) },
    });
  }
  const name = shape.data.name;
  const inputSchema = toolSchemas[name];
  const parsedInput = inputSchema.safeParse(shape.data.input ?? {});
  if (!parsedInput.success) {
    throw new EkaError("VALIDATION_ERROR", `Invalid input for tool ${name}`, {
      details: { tool: name, issues: formatIssues(parsedInput.error.issues) },
    });
  }
  return { name, input: parsedInput.data } as ToolCall;
}

const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  read_file: "Read a file from the worktree with numbered lines (optional line range).",
  list_dir: "List a directory tree (depth 1-4, max 500 entries).",
  search: "Search file contents with a pattern, optional glob filter, max 100 matches.",
  write_file: "Create or overwrite a file (content up to 1MB).",
  edit_file: "Replace an exact string in a file (fails loudly if not found).",
  run_command: "Run a shell command in the worktree (timeout <= 300s, output capped).",
  run_tests: "Run the detected test command with an optional filter.",
  git_status: "Show git status and diff stat for the worktree (read-only).",
  finish: "End the run with a summary, whether tests were run, and known risks.",
};

export function describeToolSchemas(): string {
  return toolNames.map((name) => `- ${name}: ${TOOL_DESCRIPTIONS[name]}`).join("\n");
}

export const toolCallSchemaExport = toolCallSchema;
