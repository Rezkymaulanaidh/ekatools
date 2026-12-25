export const PROJECT_TEMPLATE_IDS = ["next-saas", "hono-api", "vite-spa", "astro-site"] as const;

export type ProjectTemplateId = (typeof PROJECT_TEMPLATE_IDS)[number];

export interface ProjectTemplateSummary {
  id: ProjectTemplateId;
  name: string;
  description: string;
  version: number;
  framework: string;
  idea: string;
}

export const projectTemplateSummaries: readonly ProjectTemplateSummary[] = [
  {
    id: "next-saas",
    name: "Next.js SaaS starter",
    description: "Next.js App Router starter with a landing page, dashboard shell, and health API.",
    version: 1,
    framework: "next",
    idea: "A local-first SaaS dashboard with a landing page, workspace shell, and health check.",
  },
  {
    id: "hono-api",
    name: "Hono API starter",
    description:
      "Bun and Hono JSON API starter with health and item routes backed by local SQLite.",
    version: 1,
    framework: "hono",
    idea: "A local JSON API for managing items with health checks and SQLite persistence.",
  },
  {
    id: "vite-spa",
    name: "Vite React SPA starter",
    description: "Vite and React single-page app starter with local browser storage.",
    version: 1,
    framework: "vite",
    idea: "A fast local-first single-page app for tracking items in browser storage.",
  },
  {
    id: "astro-site",
    name: "Astro site starter",
    description: "Astro static site starter with a base layout and content-driven home page.",
    version: 1,
    framework: "astro",
    idea: "A content-focused static website with fast pages and a reusable base layout.",
  },
];

export function isProjectTemplateId(value: string): value is ProjectTemplateId {
  return (PROJECT_TEMPLATE_IDS as readonly string[]).includes(value);
}
