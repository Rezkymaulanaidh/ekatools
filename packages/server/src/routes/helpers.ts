import { resolve } from "node:path";
import {
  getArtifactById,
  getProjectById,
  getProjectByRootPath,
  type ProjectRow,
} from "@ekatools/core";
import { type ArtifactDto, EkaError } from "@ekatools/shared";
import type { Context } from "hono";
import { validationError } from "../middleware/errors";
import type { RouteContext } from "./context";

export interface SchemaIssue {
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

export interface BodySchema<T> {
  safeParse(
    input: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: ReadonlyArray<SchemaIssue> } };
}

export function formatZodIssues(issues: ReadonlyArray<SchemaIssue>): string[] {
  return issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
}

function invalidJsonError(): EkaError {
  return validationError("Invalid JSON body", ["(root): Invalid JSON"]);
}

export async function parseJsonBody<T>(
  c: Context,
  schema: BodySchema<T>,
  opts: { allowEmpty?: boolean } = {},
): Promise<T> {
  const text = await c.req.text();
  let raw: unknown;
  if (text.trim().length === 0) {
    if (!opts.allowEmpty) throw invalidJsonError();
    raw = {};
  } else {
    try {
      raw = JSON.parse(text);
    } catch {
      throw invalidJsonError();
    }
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw validationError("Invalid request body", formatZodIssues(result.error.issues));
  }
  return result.data;
}

export async function requireProject(ctx: RouteContext): Promise<ProjectRow> {
  const project = await getProjectByRootPath(ctx.db, ctx.projectRoot);
  if (!project) {
    throw new EkaError("NOT_FOUND", "Project is not initialized", {
      remediation: "Run `eka init` to initialize the project.",
    });
  }
  return project;
}

export async function requireProjectById(ctx: RouteContext, id: string): Promise<ProjectRow> {
  const project = await getProjectById(ctx.db, id);
  if (!project || resolve(project.rootPath) !== ctx.projectRoot) {
    throw new EkaError("NOT_FOUND", `Project ${id} not found`, {
      remediation: "List projects with GET /api/projects.",
    });
  }
  return project;
}

export async function requireArtifact(ctx: RouteContext, id: string): Promise<ArtifactDto> {
  const artifact = await getArtifactById(ctx.db, id);
  if (!artifact) {
    throw new EkaError("NOT_FOUND", `Artifact ${id} not found`, {
      remediation: "List artifacts with GET /api/projects/:id/artifacts.",
    });
  }
  const project = await getProjectById(ctx.db, artifact.projectId);
  if (!project || resolve(project.rootPath) !== ctx.projectRoot) {
    throw new EkaError("NOT_FOUND", `Artifact ${id} not found`, {
      remediation: "List artifacts with GET /api/projects/:id/artifacts.",
    });
  }
  return artifact;
}

export function requireEditableKind(artifact: ArtifactDto): "prd" | "stack" | "tasks" {
  if (artifact.kind === "notes") {
    throw validationError("Notes artifacts cannot be edited as plan artifacts", [
      "kind: notes artifacts are not editable",
    ]);
  }
  return artifact.kind;
}
