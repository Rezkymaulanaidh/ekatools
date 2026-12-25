import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  EkaError,
  PROJECT_TEMPLATE_IDS,
  type ProjectTemplateId,
  type ProjectTemplateSummary,
  projectTemplateSummaries,
  type StackArtifact,
  type TasksArtifact,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { saveArtifactVersion } from "../db/repositories/artifacts";
import { replaceTasksForProject } from "../db/repositories/tasks";
import type { Database } from "../db/schema";

export interface ProjectTemplateFile {
  path: string;
  content: string;
}

export interface ProjectTemplateDefinition {
  summary: ProjectTemplateSummary;
  scaffoldFiles: ProjectTemplateFile[];
  stack: StackArtifact;
  tasks: TasksArtifact;
}

function summaryFor(id: ProjectTemplateId): ProjectTemplateSummary {
  const summary = projectTemplateSummaries.find((item) => item.id === id);
  if (!summary) throw new Error(`Missing template summary for ${id}`);
  return { ...summary };
}

const nextSaas: ProjectTemplateDefinition = {
  summary: summaryFor("next-saas"),
  scaffoldFiles: [
    {
      path: "package.json",
      content: `${JSON.stringify(
        {
          name: "next-saas-app",
          private: true,
          scripts: { dev: "next dev", build: "next build", start: "next start" },
          dependencies: {
            next: "^15.0.0",
            react: "^19.0.0",
            "react-dom": "^19.0.0",
          },
          devDependencies: {
            "@types/node": "^22.0.0",
            "@types/react": "^19.0.0",
            typescript: "^5.7.0",
          },
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "tsconfig.json",
      content: `${JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            lib: ["dom", "dom.iterable", "esnext"],
            strict: true,
            noEmit: true,
            esModuleInterop: true,
            module: "esnext",
            moduleResolution: "bundler",
            resolveJsonModule: true,
            isolatedModules: true,
            jsx: "preserve",
            incremental: true,
            plugins: [{ name: "next" }],
            paths: { "@/*": ["./*"] },
          },
          include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
          exclude: ["node_modules"],
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "next.config.ts",
      content: `import type { NextConfig } from "next";

const nextConfig: NextConfig = {};

export default nextConfig;
`,
    },
    {
      path: "app/layout.tsx",
      content: `import type { ReactNode } from "react";

export const metadata = {
  title: "Next SaaS Starter",
  description: "Local starter dashboard",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`,
    },
    {
      path: "app/page.tsx",
      content: `export default function HomePage() {
  return (
    <main style={{ maxWidth: 720, margin: "4rem auto", fontFamily: "sans-serif" }}>
      <h1>Next SaaS Starter</h1>
      <p>Replace this landing page with your product story.</p>
    </main>
  );
}
`,
    },
    {
      path: "app/api/health/route.ts",
      content: `export function GET() {
  return Response.json({ ok: true });
}
`,
    },
    {
      path: "README.md",
      content: `# Next SaaS Starter

Local Next.js App Router starter with a landing page, workspace shell task, and health API.

## Commands

- \`npm install\`
- \`npm run dev\`
`,
    },
  ],
  stack: {
    version: 1,
    primary: {
      runtime: "Node.js 22",
      framework: "Next.js 15 (App Router)",
      ui: "React 19",
      db: "SQLite local file (add a driver when persistence is needed)",
      deploy: "Self-hosted Node server or container",
    },
    rationale: [
      { choice: "Next.js App Router", why: "One project covers server routes and the React UI." },
      { choice: "SQLite", why: "Local file storage keeps setup simple and provider-neutral." },
    ],
    alternatives: [
      { choice: "Vite SPA", why_not: "Needs a separate API server for server-side routes." },
    ],
    risks: ["Server components require care when adding client-side state."],
    install: ["npm install"],
  },
  tasks: {
    version: 1,
    tasks: [
      {
        id: "T-01",
        title: "Replace the landing page",
        description:
          "Write the marketing landing page with a clear value proposition and call to action.",
        dependsOn: [],
        requirementIds: ["R-01"],
        acceptance: ["Landing page renders at / with a headline and call to action"],
        filesHint: ["app/page.tsx"],
        priority: 1,
        estimateRuns: 1,
      },
      {
        id: "T-02",
        title: "Add the workspace shell",
        description:
          "Create a dashboard layout with navigation that wraps signed-in workspace pages.",
        dependsOn: ["T-01"],
        requirementIds: ["R-02"],
        acceptance: ["Workspace pages share a navigation shell"],
        filesHint: ["app/(workspace)/layout.tsx"],
        priority: 2,
        estimateRuns: 2,
      },
      {
        id: "T-03",
        title: "Expand the health endpoint",
        description: "Return status, version, and timestamp metadata from the health API route.",
        dependsOn: [],
        requirementIds: ["R-03"],
        acceptance: ["GET /api/health returns JSON with ok and version fields"],
        filesHint: ["app/api/health/route.ts"],
        priority: 2,
        estimateRuns: 1,
      },
      {
        id: "T-04",
        title: "Add a local data layer",
        description: "Create a small SQLite-backed data module for workspace records.",
        dependsOn: ["T-02"],
        requirementIds: ["R-04"],
        acceptance: ["Records persist across server restarts in a local SQLite file"],
        filesHint: ["lib/db.ts"],
        priority: 3,
        estimateRuns: 2,
      },
    ],
  },
};

const honoApi: ProjectTemplateDefinition = {
  summary: summaryFor("hono-api"),
  scaffoldFiles: [
    {
      path: "package.json",
      content: `${JSON.stringify(
        {
          name: "hono-api-app",
          private: true,
          type: "module",
          scripts: {
            dev: "bun --watch src/index.ts",
            start: "bun src/index.ts",
            test: "bun test",
          },
          dependencies: { hono: "^4.7.0" },
          devDependencies: { "@types/bun": "^1.2.0", typescript: "^5.7.0" },
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "tsconfig.json",
      content: `${JSON.stringify(
        {
          compilerOptions: {
            target: "ESNext",
            module: "ESNext",
            moduleResolution: "Bundler",
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            types: ["bun"],
          },
          include: ["src/**/*.ts", "test/**/*.ts"],
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "src/routes/health.ts",
      content: `import { Hono } from "hono";

export const healthRoutes = new Hono();

healthRoutes.get("/health", (c) => c.json({ ok: true }));
`,
    },
    {
      path: "src/routes/items.ts",
      content: `import { Hono } from "hono";
import { Database } from "bun:sqlite";

export const itemRoutes = new Hono();

const db = new Database("items.db");
db.run("CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)");

itemRoutes.get("/items", (c) => {
  const items = db.query("SELECT id, name FROM items ORDER BY id").all();
  return c.json({ items });
});

itemRoutes.post("/items", async (c) => {
  const body = await c.req.json<{ name?: unknown }>();
  if (typeof body.name !== "string" || body.name.trim().length === 0) {
    return c.json({ error: "name is required" }, 400);
  }
  const result = db.query("INSERT INTO items (name) VALUES (?) RETURNING id, name").get(body.name.trim());
  return c.json({ item: result }, 201);
});
`,
    },
    {
      path: "src/index.ts",
      content: `import { Hono } from "hono";
import { healthRoutes } from "./routes/health";
import { itemRoutes } from "./routes/items";

const app = new Hono();

app.route("/api", healthRoutes);
app.route("/api", itemRoutes);

export default {
  port: Number(process.env.PORT ?? 3000),
  fetch: app.fetch,
};
`,
    },
    {
      path: "README.md",
      content: `# Hono API Starter

Local Bun and Hono JSON API backed by SQLite.

## Commands

- \`bun install\`
- \`bun run dev\`
- \`bun run test\`
`,
    },
  ],
  stack: {
    version: 1,
    primary: {
      runtime: "Bun",
      framework: "Hono",
      ui: "JSON API (no UI)",
      db: "bun:sqlite local file",
      deploy: "Self-hosted Bun process or container",
    },
    rationale: [
      { choice: "Hono", why: "Small routing layer that runs directly on Bun." },
      { choice: "bun:sqlite", why: "Built-in SQLite driver with no extra package." },
    ],
    alternatives: [{ choice: "Express", why_not: "Extra dependencies and slower startup on Bun." }],
    risks: ["The SQLite file must be backed up with the deployment volume."],
    install: ["bun install"],
  },
  tasks: {
    version: 1,
    tasks: [
      {
        id: "T-01",
        title: "Add request validation",
        description: "Validate item create and update payloads with a shared schema.",
        dependsOn: [],
        requirementIds: ["R-01"],
        acceptance: ["Invalid item payloads return 400 with a clear error message"],
        filesHint: ["src/routes/items.ts"],
        priority: 1,
        estimateRuns: 1,
      },
      {
        id: "T-02",
        title: "Add item update and delete routes",
        description: "Expose PUT and DELETE endpoints for existing items.",
        dependsOn: ["T-01"],
        requirementIds: ["R-02"],
        acceptance: ["Items can be updated and deleted, and missing ids return 404"],
        filesHint: ["src/routes/items.ts"],
        priority: 2,
        estimateRuns: 1,
      },
      {
        id: "T-03",
        title: "Expand the health endpoint",
        description: "Report service version and database connectivity from /api/health.",
        dependsOn: [],
        requirementIds: ["R-03"],
        acceptance: ["GET /api/health returns ok, version, and database status"],
        filesHint: ["src/routes/health.ts"],
        priority: 2,
        estimateRuns: 1,
      },
      {
        id: "T-04",
        title: "Add API tests",
        description: "Cover health and item routes with Bun tests using the Hono app fetch.",
        dependsOn: ["T-02", "T-03"],
        requirementIds: ["R-04"],
        acceptance: ["bun run test passes route tests for health and items"],
        filesHint: ["test/items.test.ts"],
        priority: 3,
        estimateRuns: 2,
      },
    ],
  },
};

const viteSpa: ProjectTemplateDefinition = {
  summary: summaryFor("vite-spa"),
  scaffoldFiles: [
    {
      path: "package.json",
      content: `${JSON.stringify(
        {
          name: "vite-spa-app",
          private: true,
          type: "module",
          scripts: { dev: "vite", build: "tsc -b && vite build", preview: "vite preview" },
          dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
          devDependencies: {
            "@types/react": "^19.0.0",
            "@types/react-dom": "^19.0.0",
            "@vitejs/plugin-react": "^4.3.0",
            typescript: "^5.7.0",
            vite: "^6.0.0",
          },
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "tsconfig.json",
      content: `${JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            lib: ["dom", "dom.iterable", "esnext"],
            strict: true,
            jsx: "react-jsx",
            module: "ESNext",
            moduleResolution: "Bundler",
            noEmit: true,
            skipLibCheck: true,
          },
          include: ["src"],
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "vite.config.ts",
      content: `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
});
`,
    },
    {
      path: "index.html",
      content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Vite SPA Starter</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
    },
    {
      path: "src/main.tsx",
      content: `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`,
    },
    {
      path: "src/App.tsx",
      content: `import { useState } from "react";

const STORAGE_KEY = "items";

function loadItems(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function App() {
  const [items, setItems] = useState<string[]>(loadItems);
  const [draft, setDraft] = useState("");

  const addItem = () => {
    const value = draft.trim();
    if (!value) return;
    const next = [...items, value];
    setItems(next);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setDraft("");
  };

  return (
    <main style={{ maxWidth: 640, margin: "4rem auto", fontFamily: "sans-serif" }}>
      <h1>Vite SPA Starter</h1>
      <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="New item" />
      <button type="button" onClick={addItem}>Add</button>
      <ul>
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </main>
  );
}
`,
    },
    {
      path: "README.md",
      content: `# Vite SPA Starter

Local Vite and React single-page app with browser storage.

## Commands

- \`npm install\`
- \`npm run dev\`
- \`npm run build\`
`,
    },
  ],
  stack: {
    version: 1,
    primary: {
      runtime: "Node.js 22 (build tooling)",
      framework: "Vite 6",
      ui: "React 19",
      db: "Browser localStorage",
      deploy: "Static files on any static host",
    },
    rationale: [
      { choice: "Vite", why: "Fast local dev server with minimal configuration." },
      { choice: "localStorage", why: "No backend is required for a local-first prototype." },
    ],
    alternatives: [
      { choice: "Next.js", why_not: "More server framework than a static single-page app needs." },
    ],
    risks: ["Browser storage is local to one browser profile and is not synchronized."],
    install: ["npm install"],
  },
  tasks: {
    version: 1,
    tasks: [
      {
        id: "T-01",
        title: "Add item editing and removal",
        description: "Allow items to be renamed and removed while keeping storage in sync.",
        dependsOn: [],
        requirementIds: ["R-01"],
        acceptance: ["Items can be renamed and removed and changes survive reload"],
        filesHint: ["src/App.tsx"],
        priority: 1,
        estimateRuns: 1,
      },
      {
        id: "T-02",
        title: "Add empty and error states",
        description: "Show a helpful empty state and recover from malformed stored data.",
        dependsOn: ["T-01"],
        requirementIds: ["R-02"],
        acceptance: ["Empty list shows guidance and malformed storage falls back cleanly"],
        filesHint: ["src/App.tsx"],
        priority: 2,
        estimateRuns: 1,
      },
      {
        id: "T-03",
        title: "Add component tests",
        description: "Set up a lightweight test runner and cover the item workflow.",
        dependsOn: [],
        requirementIds: ["R-03"],
        acceptance: ["Automated tests cover adding, editing, and removing items"],
        filesHint: ["src/App.test.tsx"],
        priority: 2,
        estimateRuns: 2,
      },
    ],
  },
};

const astroSite: ProjectTemplateDefinition = {
  summary: summaryFor("astro-site"),
  scaffoldFiles: [
    {
      path: "package.json",
      content: `${JSON.stringify(
        {
          name: "astro-site-app",
          private: true,
          type: "module",
          scripts: { dev: "astro dev", build: "astro build", preview: "astro preview" },
          dependencies: { astro: "^5.0.0" },
          devDependencies: { typescript: "^5.7.0" },
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "tsconfig.json",
      content: `${JSON.stringify({ extends: "astro/tsconfigs/strict" }, null, 2)}\n`,
    },
    {
      path: "astro.config.mjs",
      content: `import { defineConfig } from "astro/config";

export default defineConfig({});
`,
    },
    {
      path: "src/layouts/BaseLayout.astro",
      content: `---
interface Props {
  title: string;
}

const { title } = Astro.props;
---

<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>{title}</title>
  </head>
  <body>
    <slot />
  </body>
</html>
`,
    },
    {
      path: "src/pages/index.astro",
      content: `---
import BaseLayout from "../layouts/BaseLayout.astro";
---

<BaseLayout title="Astro Site Starter">
  <main>
    <h1>Astro Site Starter</h1>
    <p>Replace this page with your site content.</p>
  </main>
</BaseLayout>
`,
    },
    {
      path: "README.md",
      content: `# Astro Site Starter

Local Astro static site starter with a base layout and content home page.

## Commands

- \`npm install\`
- \`npm run dev\`
- \`npm run build\`
`,
    },
  ],
  stack: {
    version: 1,
    primary: {
      runtime: "Node.js 22 (build tooling)",
      framework: "Astro 5",
      ui: "Astro components and static HTML",
      db: "Local content files",
      deploy: "Static files on any static host",
    },
    rationale: [
      { choice: "Astro", why: "Ships static HTML with minimal client JavaScript." },
      { choice: "File-based content", why: "Keeps writing local and version-controlled." },
    ],
    alternatives: [
      { choice: "Vite SPA", why_not: "A content site does not need a client-side app shell." },
    ],
    risks: ["Interactive islands add client JavaScript only where explicitly used."],
    install: ["npm install"],
  },
  tasks: {
    version: 1,
    tasks: [
      {
        id: "T-01",
        title: "Add shared site navigation",
        description: "Create a header and footer with links used across pages.",
        dependsOn: [],
        requirementIds: ["R-01"],
        acceptance: ["All pages share consistent navigation and footer links"],
        filesHint: ["src/layouts/BaseLayout.astro"],
        priority: 1,
        estimateRuns: 1,
      },
      {
        id: "T-02",
        title: "Add content collection",
        description: "Define a local content collection for articles and render an index page.",
        dependsOn: ["T-01"],
        requirementIds: ["R-02"],
        acceptance: ["Article entries render from local content files on an index page"],
        filesHint: ["src/content.config.ts", "src/pages/articles/index.astro"],
        priority: 2,
        estimateRuns: 2,
      },
      {
        id: "T-03",
        title: "Add page metadata",
        description: "Accept description and canonical metadata in the base layout.",
        dependsOn: [],
        requirementIds: ["R-03"],
        acceptance: ["Pages set a title and description in the document head"],
        filesHint: ["src/layouts/BaseLayout.astro"],
        priority: 2,
        estimateRuns: 1,
      },
      {
        id: "T-04",
        title: "Add build verification",
        description: "Document and verify the static build output in CI or locally.",
        dependsOn: ["T-02", "T-03"],
        requirementIds: ["R-04"],
        acceptance: ["npm run build completes and emits static pages in dist"],
        filesHint: ["README.md"],
        priority: 3,
        estimateRuns: 1,
      },
    ],
  },
};

export const projectTemplateCatalog = {
  "next-saas": nextSaas,
  "hono-api": honoApi,
  "vite-spa": viteSpa,
  "astro-site": astroSite,
} satisfies Record<ProjectTemplateId, ProjectTemplateDefinition>;

function validateScaffoldPath(rootPath: string, path: string): string {
  if (path.length === 0 || path.includes("\0") || isAbsolute(path)) {
    throw new EkaError("VALIDATION_ERROR", `Invalid template file path "${path}"`, {
      details: { issues: [`scaffold path: ${path}`] },
    });
  }
  const segments = path.split(/[\\/]/);
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new EkaError("VALIDATION_ERROR", `Unsafe template file path "${path}"`, {
      details: { issues: [`scaffold path: ${path}`] },
    });
  }
  const target = resolve(rootPath, path);
  const root = resolve(rootPath);
  if (target !== root && !target.startsWith(`${root}/`)) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Template file path escapes the project root "${path}"`,
      {
        details: { issues: [`scaffold path: ${path}`] },
      },
    );
  }
  return target;
}

export function getProjectTemplate(id: string): ProjectTemplateDefinition {
  if (!(id in projectTemplateCatalog)) {
    throw new EkaError("VALIDATION_ERROR", `Unknown project template "${id}"`, {
      details: { issues: [`template: expected one of ${PROJECT_TEMPLATE_IDS.join(", ")}`] },
      remediation: `Use one of: ${PROJECT_TEMPLATE_IDS.join(", ")}.`,
    });
  }
  return projectTemplateCatalog[id as ProjectTemplateId];
}

export function listProjectTemplates(): ProjectTemplateSummary[] {
  return PROJECT_TEMPLATE_IDS.map((id) => ({ ...projectTemplateCatalog[id].summary }));
}

export function scaffoldProjectTemplate(
  rootPath: string,
  template: ProjectTemplateDefinition,
): void {
  const root = resolve(rootPath);
  const files = template.scaffoldFiles.map((file) => ({
    file,
    target: validateScaffoldPath(root, file.path),
  }));

  for (const { file, target } of files) {
    if (existsSync(target)) {
      throw new EkaError("CONFLICT_ALREADY_EXISTS", `Template file already exists: ${file.path}`, {
        remediation: `Choose a new directory or remove the conflicting file "${file.path}".`,
      });
    }
  }

  mkdirSync(root, { recursive: true });
  for (const { file, target } of files) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content);
  }
}

export async function seedProjectTemplate(
  db: Kysely<Database>,
  projectId: string,
  template: ProjectTemplateDefinition,
): Promise<void> {
  await saveArtifactVersion(db, {
    projectId,
    kind: "stack",
    content: template.stack,
    source: "import",
  });
  await saveArtifactVersion(db, {
    projectId,
    kind: "tasks",
    content: template.tasks,
    source: "import",
  });
  await replaceTasksForProject(db, projectId, template.tasks.tasks);
}
