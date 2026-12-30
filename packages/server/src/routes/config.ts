import {
  getProjectByRootPath,
  readProjectConfig,
  updateProject,
  writeProjectConfig,
} from "@ekatools/core";
import {
  type ProjectConfig,
  projectConfigSchema,
  type UpdateConfigRequest,
  updateConfigRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import { validationError } from "../middleware/errors";
import type { ContinuousScheduler } from "../runs/scheduler";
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
    ...(patch.category !== undefined ? { category: patch.category } : {}),
    ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
    ...(patch.contextPolicy !== undefined ? { contextPolicy: patch.contextPolicy } : {}),
    model: mergeDefined(current.model, patch.model),
    budget: mergeDefined(current.budget, patch.budget),
    agent: mergeDefined(current.agent, patch.agent),
    policy: mergeDefined(current.policy, patch.policy),
    preview: mergeDefined(current.preview, patch.preview),
    deploy: mergeDefined(current.deploy, patch.deploy),
    continuous: mergeDefined(current.continuous, patch.continuous),
    liveScreen: mergeDefined(current.liveScreen, patch.liveScreen),
    sandbox: mergeDefined(current.sandbox, patch.sandbox),
    ...(patch.notifications !== undefined
      ? {
          notifications: {
            desktop: patch.notifications.desktop ?? current.notifications?.desktop ?? false,
          },
        }
      : {}),
  };
}

function parseMergedConfig(
  ctx: RouteContext,
  rootPath: string,
  patch: UpdateConfigRequest,
): ProjectConfig {
  const current = readProjectConfig(rootPath);
  const parsed = projectConfigSchema.safeParse(mergeConfig(current, patch));
  if (!parsed.success) {
    throw validationError("Invalid project configuration", formatZodIssues(parsed.error.issues));
  }
  const provider = parsed.data.deploy.provider;
  if (provider !== null && ctx.pluginRegistry.getDeployProvider(provider) === undefined) {
    throw validationError("Invalid project configuration", [
      `deploy.provider: unknown deploy provider "${provider}"`,
    ]);
  }
  return parsed.data;
}

function triggerScheduler(scheduler: ContinuousScheduler | undefined): void {
  scheduler?.trigger();
}

export function registerConfigRoutes(
  app: Hono,
  ctx: RouteContext,
  scheduler?: ContinuousScheduler,
): void {
  app.get("/api/config", (c) => {
    const config = readProjectConfig(ctx.projectRoot);
    return c.json({ config });
  });

  app.put("/api/config", async (c) => {
    const body = await parseJsonBody(c, updateConfigRequestSchema);
    const config = parseMergedConfig(ctx, ctx.projectRoot, body);
    writeProjectConfig(ctx.projectRoot, config);
    const project = await getProjectByRootPath(ctx.db, ctx.projectRoot);
    if (project) {
      await updateProject(ctx.db, project.id, {
        autoApprove: config.continuous.autoApprove,
      });
    }
    triggerScheduler(scheduler);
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
    const config = parseMergedConfig(ctx, project.rootPath, body);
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
      autoApprove: config.continuous.autoApprove,
    });
    if (!updated) {
      throw validationError("Project could not be updated", ["(root): project no longer exists"]);
    }
    triggerScheduler(scheduler);
    return c.json({ config });
  });
}
