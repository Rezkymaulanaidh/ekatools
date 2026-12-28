export const PROJECT_TEMPLATE_IDS = [
  "next-saas",
  "hono-api",
  "vite-spa",
  "astro-site",
  "fullstack-vite-hono",
  "fullstack-next-sqlite",
  "bun-cli",
] as const;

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
  {
    id: "fullstack-vite-hono",
    name: "Full-stack Vite + Hono starter",
    description:
      "React and Vite frontend paired with a Bun and Hono JSON API backed by local SQLite.",
    version: 1,
    framework: "vite",
    idea: "A full-stack local-first item manager with a React client and a Hono API.",
  },
  {
    id: "fullstack-next-sqlite",
    name: "Full-stack Next.js + SQLite starter",
    description:
      "Next.js App Router application with route handlers and a local SQLite data layer.",
    version: 1,
    framework: "next",
    idea: "A full-stack notes app with server routes and durable local SQLite persistence.",
  },
  {
    id: "bun-cli",
    name: "Bun CLI starter",
    description: "TypeScript command-line starter for Bun with argument parsing and tests.",
    version: 1,
    framework: "unknown",
    idea: "A small local command-line tool with subcommands, help output, and Bun tests.",
  },
];

export function isProjectTemplateId(value: string): value is ProjectTemplateId {
  return (PROJECT_TEMPLATE_IDS as readonly string[]).includes(value);
}
