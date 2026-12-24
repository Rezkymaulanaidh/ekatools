import { z } from "zod";
import { DEFAULT_BUDGET_TOKENS } from "../constants";

const nonEmptyString = z.string().trim().min(1);

export const projectConfigSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  name: nonEmptyString,
  baseBranch: nonEmptyString,
  outputLanguage: z.enum(["en", "id", "auto"]),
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
  }),
  deploy: z.strictObject({
    provider: z.enum(["vercel", "netlify", "cloudflare"]).nullable(),
    buildCommand: z.string().nullable(),
    outputDir: z.string().nullable(),
  }),
  contextPolicy: z.enum(["minimal", "standard", "full"]),
  notifications: z
    .strictObject({
      desktop: z.boolean(),
    })
    .optional(),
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
    agent: overrides.agent ?? { default: "builtin", fallback: ["opencode"] },
    model: overrides.model ?? { planner: null, executor: null },
    budget: overrides.budget ?? { tokensPerRun: DEFAULT_BUDGET_TOKENS, usdPerDay: 10 },
    policy: overrides.policy ?? DEFAULT_POLICY,
    preview: overrides.preview ?? { command: null, port: null, idleTimeoutMinutes: 60 },
    deploy: overrides.deploy ?? { provider: "vercel", buildCommand: null, outputDir: null },
    contextPolicy: overrides.contextPolicy ?? "standard",
    notifications: overrides.notifications ?? { desktop: false },
  });
}
