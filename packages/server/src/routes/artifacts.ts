import {
  getArtifactVersion,
  listArtifacts,
  listArtifactVersions,
  regenerateArtifact,
  updateArtifactContent,
} from "@ekatools/core";
import {
  EkaError,
  regenerateArtifactRequestSchema,
  updateArtifactRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import { validationError } from "../middleware/errors";
import type { RouteContext } from "./context";
import { parseJsonBody, requireArtifact, requireEditableKind, requireProjectById } from "./helpers";

export function registerArtifactRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/projects/:id/artifacts", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const artifacts = await listArtifacts(ctx.db, project.id);
    return c.json({ artifacts });
  });

  app.get("/api/artifacts/:id", async (c) => {
    const artifact = await requireArtifact(ctx, c.req.param("id"));
    const versions = await listArtifactVersions(ctx.db, artifact.id);
    return c.json({ artifact, versions });
  });

  app.get("/api/artifacts/:id/versions/:version", async (c) => {
    const artifact = await requireArtifact(ctx, c.req.param("id"));
    const rawVersion = c.req.param("version") ?? "";
    if (!/^[1-9]\d*$/.test(rawVersion)) {
      throw validationError("Artifact version must be a positive integer", [
        `version: "${rawVersion}" is not a positive integer`,
      ]);
    }
    const version = Number.parseInt(rawVersion, 10);
    const found = await getArtifactVersion(ctx.db, artifact.id, version);
    if (!found) {
      throw new EkaError("NOT_FOUND", `Artifact ${artifact.id} version ${version} not found`);
    }
    return c.json({ meta: found.meta, content: found.content });
  });

  app.put("/api/artifacts/:id", async (c) => {
    const artifact = await requireArtifact(ctx, c.req.param("id"));
    const kind = requireEditableKind(artifact);
    const project = await requireProjectById(ctx, artifact.projectId);
    const body = await parseJsonBody(c, updateArtifactRequestSchema);
    const result = await updateArtifactContent(project.rootPath, kind, body.content, {
      db: ctx.db,
      env: ctx.env,
      homeDir: ctx.homeDir,
    });
    return c.json(result);
  });

  app.post("/api/artifacts/:id/regenerate", async (c) => {
    const artifact = await requireArtifact(ctx, c.req.param("id"));
    const kind = requireEditableKind(artifact);
    const project = await requireProjectById(ctx, artifact.projectId);
    const body = await parseJsonBody(c, regenerateArtifactRequestSchema, { allowEmpty: true });
    const result = await regenerateArtifact(project.rootPath, kind, {
      db: ctx.db,
      ...(body.model !== undefined ? { model: body.model } : {}),
      env: ctx.env,
      homeDir: ctx.homeDir,
      ...(ctx.llmFactory ? { llmFactory: ctx.llmFactory } : {}),
    });
    return c.json(result);
  });
}
