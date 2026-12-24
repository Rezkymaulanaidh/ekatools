import { readProjectConfig, updateProject, writeProjectConfig } from "@ekatools/core";
import {
  type ProjectConfig,
  projectConfigSchema,
  type UpdateConfigRequest,
  updateConfigRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import { validationError } from "../middleware/errors";
import type { RouteContext } from "./context";
import { formatZodIssues, parseJsonBody, requireProjectById } from "./helpers";

function mergeDefined<T extends object>(base: T, patch: Partial<T> | undefined): T {
  if (!patch) return base;
  const merged: T = { ...base };
  for (const key of Object.keys(patch) as Array<keyof T>) {
    const value = patch[key];
    if (value !== undefined) merged[key] = value as T[keyof T];
  }
  return merged;
}

function mergeConfig(current: ProjectConfig, patch: UpdateConfigRequest): unknown {
  return {
    ...current,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.baseBranch !== undefined ? { baseBranch: patch.baseBranch } : {}),
    ...(patch.outputLanguage !== undefined ? { outputLanguage: patch.outputLanguage } : {}),
    ...(patch.contextPolicy !== undefined ? { contextPolicy: patch.contextPolicy } : {}),
    model: mergeDefined(current.model, patch.model),
    budget: mergeDefined(current.budget, patch.budget),
    agent: mergeDefined(current.agent, patch.agent),
    policy: mergeDefined(current.policy, patch.policy),
    preview: mergeDefined(current.preview, patch.preview),
    deploy: mergeDefined(current.deploy, patch.deploy),
    ...(patch.notifications !== undefined
      ? {
          notifications: {
            desktop: patch.notifications.desktop ?? current.notifications?.desktop ?? false,
          },
        }
      : {}),
  };
}

function parseMergedConfig(rootPath: string, patch: UpdateConfigRequest): ProjectConfig {
  const current = readProjectConfig(rootPath);
  const parsed = projectConfigSchema.safeParse(mergeConfig(current, patch));
  if (!parsed.success) {
    throw validationError("Invalid project configuration", formatZodIssues(parsed.error.issues));
  }
  return parsed.data;
}

export function registerConfigRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/config", (c) => {
    const config = readProjectConfig(ctx.projectRoot);
    return c.json({ config });
  });

  app.put("/api/config", async (c) => {
    const body = await parseJsonBody(c, updateConfigRequestSchema);
    const config = parseMergedConfig(ctx.projectRoot, body);
    writeProjectConfig(ctx.projectRoot, config);
    return c.json({ config });
  });

  app.get("/api/projects/:id/config", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const config = readProjectConfig(project.rootPath);
    return c.json({ config });
  });

  app.put("/api/projects/:id/config", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, updateConfigRequestSchema);
    const config = parseMergedConfig(project.rootPath, body);
    writeProjectConfig(project.rootPath, config);

    const updated = await updateProject(ctx.db, project.id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.baseBranch !== undefined ? { baseBranch: body.baseBranch } : {}),
      ...(body.outputLanguage !== undefined
        ? {
            outputLanguage:
              body.outputLanguage === "auto" ? project.outputLanguage : body.outputLanguage,
          }
        : {}),
      ...(body.model !== undefined
        ? { modelDefault: config.model.planner ?? config.model.executor }
        : {}),
    });
    if (!updated) {
      throw validationError("Project could not be updated", ["(root): project no longer exists"]);
    }
    return c.json({ config });
  });
}
