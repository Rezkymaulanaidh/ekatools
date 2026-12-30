import { z } from "zod";
import { DEFAULT_BUDGET_TOKENS } from "../constants";
import { projectCategorySchema, projectTagsSchema } from "../project-categories";
import { visionOverrideSchema } from "../vision";

const nonEmptyString = z.string().trim().min(1);

const deployProviderSlug = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9][a-z0-9_-]{0,47}$/,
    "Deploy provider must be a lowercase slug (a-z, 0-9, _ and -)",
  );

const envAllowlistNameSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]*$/, "Environment names must use uppercase A-Z, 0-9, and _")
  .refine((name) => !name.startsWith("EKA_"), "EKA_* variables cannot be forwarded");

export const sandboxEnvAllowlistSchema = z
  .array(envAllowlistNameSchema)
  .max(32)
  .refine((names) => new Set(names).size === names.length, "Environment names must be unique");

export const continuousConfigSchema = z.strictObject({
  enabled: z.boolean().default(false),
  autoApprove: z.boolean().default(false),
});

export const liveScreenConfigSchema = z.strictObject({
  visionOverride: visionOverrideSchema.default("auto"),
});

export type LiveScreenConfig = z.infer<typeof liveScreenConfigSchema>;

const sandboxFields = {
  mode: z.enum(["none", "docker"]).default("none"),
  image: z.string().trim().max(200).default(""),
  network: z.enum(["none", "bridge"]).default("none"),
  envAllowlist: sandboxEnvAllowlistSchema.default([]),
};

export const sandboxConfigSchema = z.strictObject(sandboxFields).superRefine((value, ctx) => {
  if (value.mode === "docker" && value.image.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["image"],
      message: "Docker sandbox mode requires an image",
    });
  }
});

export const sandboxConfigPatchSchema = z.strictObject({
  mode: z.enum(["none", "docker"]).optional(),
  image: z.string().trim().max(200).optional(),
  network: z.enum(["none", "bridge"]).optional(),
  envAllowlist: sandboxEnvAllowlistSchema.optional(),
});

export type ContinuousConfig = z.infer<typeof continuousConfigSchema>;
export type SandboxConfig = z.infer<typeof sandboxConfigSchema>;

export const previewAppConfigSchema = z.strictObject({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, "Preview app ids must be lowercase slugs"),
  label: nonEmptyString,
  dir: nonEmptyString,
  command: z.array(nonEmptyString).min(1).nullable(),
  port: z.number().int().min(1).max(65535).nullable(),
});

export type PreviewAppConfig = z.infer<typeof previewAppConfigSchema>;

export const projectConfigSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  name: nonEmptyString,
  baseBranch: nonEmptyString,
  outputLanguage: z.enum(["en", "id", "auto"]),
  category: projectCategorySchema.default("other"),
  tags: projectTagsSchema.default([]),
  agent: z.strictObject({
    default: nonEmptyString,
    fallback: z.array(nonEmptyString),
  }),
  model: z.strictObject({
    planner: z.string().nullable(),
    executor: z.string().nullable(),
  }),
  budget: z.strictObject({
    tokensPerRun: z.number().int().positive(),
    usdPerDay: z.number().positive(),
  }),
  policy: z.strictObject({
    mode: z.enum(["strict", "standard", "permissive"]),
    allow: z.array(z.string()),
    deny: z.array(z.string()),
    requireConfirmation: z.array(z.string()),
  }),
  preview: z.strictObject({
    command: z.string().nullable(),
    port: z.number().int().nullable(),
    idleTimeoutMinutes: z.number().int().positive(),
    apps: z.array(previewAppConfigSchema).default([]),
  }),
  deploy: z.strictObject({
    provider: deployProviderSlug.nullable(),
    buildCommand: z.string().nullable(),
    outputDir: z.string().nullable(),
  }),
  contextPolicy: z.enum(["minimal", "standard", "full"]),
  notifications: z
    .strictObject({
      desktop: z.boolean(),
    })
    .optional(),
  continuous: continuousConfigSchema.default({ enabled: false, autoApprove: false }),
  liveScreen: liveScreenConfigSchema.default({ visionOverride: "auto" }),
  sandbox: sandboxConfigSchema.default({
    mode: "none",
    image: "",
    network: "none",
    envAllowlist: [],
  }),
  adapterIsolationAck: z.boolean().optional(),
});

export type ProjectConfig = z.infer<typeof projectConfigSchema>;

const DEFAULT_POLICY = {
  mode: "standard",
  allow: ["bun install", "bun test", "bun run build", "npm test"],
  deny: ["sudo", "rm -rf /", "git push --force", "curl * | sh"],
  requireConfirmation: ["rm -rf node_modules", "git reset --hard"],
} as const;

export function defaultProjectConfig(
  overrides: { id: string; name: string } & Partial<Omit<ProjectConfig, "id" | "name">>,
): ProjectConfig {
  return projectConfigSchema.parse({
    schemaVersion: 1,
    id: overrides.id,
    name: overrides.name,
    baseBranch: overrides.baseBranch ?? "main",
    outputLanguage: overrides.outputLanguage ?? "en",
    category: overrides.category ?? "other",
    tags: overrides.tags ?? [],
    agent: overrides.agent ?? { default: "builtin", fallback: ["opencode"] },
    model: overrides.model ?? { planner: null, executor: null },
    budget: overrides.budget ?? { tokensPerRun: DEFAULT_BUDGET_TOKENS, usdPerDay: 10 },
    policy: overrides.policy ?? DEFAULT_POLICY,
    preview: overrides.preview ?? { command: null, port: null, idleTimeoutMinutes: 60, apps: [] },
    deploy: overrides.deploy ?? { provider: "vercel", buildCommand: null, outputDir: null },
    contextPolicy: overrides.contextPolicy ?? "standard",
    notifications: overrides.notifications ?? { desktop: false },
    continuous: overrides.continuous ?? { enabled: false, autoApprove: false },
    liveScreen: overrides.liveScreen ?? { visionOverride: "auto" },
    sandbox: overrides.sandbox ?? {
      mode: "none",
      image: "",
      network: "none",
      envAllowlist: [],
    },
  });
}
