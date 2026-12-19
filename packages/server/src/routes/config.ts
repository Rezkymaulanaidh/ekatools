import { readProjectConfig, writeProjectConfig } from "@ekatools/core";
import {
  type ProjectConfig,
  projectConfigSchema,
  type UpdateConfigRequest,
  updateConfigRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import { validationError } from "../middleware/errors";
import type { RouteContext } from "./context";
import { formatZodIssues, parseJsonBody } from "./helpers";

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
  };
}

export function registerConfigRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/config", (c) => {
    const config = readProjectConfig(ctx.projectRoot);
    return c.json({ config });
  });

  app.put("/api/config", async (c) => {
    const body = await parseJsonBody(c, updateConfigRequestSchema);
    const current = readProjectConfig(ctx.projectRoot);
    const parsed = projectConfigSchema.safeParse(mergeConfig(current, body));
    if (!parsed.success) {
      throw validationError("Invalid project configuration", formatZodIssues(parsed.error.issues));
    }
    writeProjectConfig(ctx.projectRoot, parsed.data);
    return c.json({ config: parsed.data });
  });
}
