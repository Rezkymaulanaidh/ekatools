import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { moduleMapMermaid, scanModuleMap } from "../../src/planning/module-map";

const dirs: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "eka-module-map-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("scanModuleMap", () => {
  it("walks source files, resolves relative imports and skips ignored dirs", async () => {
    const root = tempRoot();
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "a.ts"), `import { b } from "./b";\nexport const a = b;\n`);
    writeFileSync(join(root, "src", "b.ts"), `export const b = 1;\n`);
    writeFileSync(join(root, "src", "dynamic.ts"), `export const load = () => import("./b");\n`);
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(root, "node_modules", "pkg", "index.js"), `module.exports = 1;\n`);

    const map = await scanModuleMap(root);

    const paths = map.nodes.map((node) => node.path).sort();
    expect(paths).toContain("src/a.ts");
    expect(paths).toContain("src/b.ts");
    expect(paths).toContain("src/dynamic.ts");
    expect(paths.some((path) => path.includes("node_modules"))).toBe(false);
    const aId = map.nodes.find((node) => node.path === "src/a.ts")?.id;
    const bId = map.nodes.find((node) => node.path === "src/b.ts")?.id;
    expect(aId).toBeDefined();
    expect(bId).toBeDefined();
    expect(
      map.edges.some((edge) => edge.from === aId && edge.to === bId && edge.kind === "import"),
    ).toBe(true);
    expect(map.truncated).toBe(false);
  });

  it("emits package edges with a pkg: node for non-relative imports", async () => {
    const root = tempRoot();
    mkdirSync(join(root, "src"));
    writeFileSync(
      join(root, "src", "app.ts"),
      `import { z } from "zod";\nimport { helper } from "@acme/tools/sub";\nimport x from "left-pad";\n`,
    );

    const map = await scanModuleMap(root);

    const pkgIds = map.nodes.filter((node) => node.id.startsWith("pkg:")).map((node) => node.id);
    expect(pkgIds).toContain("pkg:zod");
    expect(pkgIds).toContain("pkg:@acme/tools");
    expect(pkgIds).toContain("pkg:left-pad");
    expect(
      map.edges.some((edge) => edge.from.endsWith("src/app.ts") && edge.to === "pkg:@acme/tools"),
    ).toBe(true);
  });

  it("resolves extension candidates and index files", async () => {
    const root = tempRoot();
    mkdirSync(join(root, "src", "util"), { recursive: true });
    writeFileSync(join(root, "src", "main.ts"), `import { u } from "./util";\nimport "./side";\n`);
    writeFileSync(join(root, "src", "util", "index.ts"), `export const u = 1;\n`);
    writeFileSync(join(root, "src", "side.js"), `export {};\n`);

    const map = await scanModuleMap(root);
    const mainId = map.nodes.find((node) => node.path === "src/main.ts")?.id;
    const utilId = map.nodes.find((node) => node.path === "src/util/index.ts")?.id;
    const sideId = map.nodes.find((node) => node.path === "src/side.js")?.id;
    expect(map.edges.some((edge) => edge.from === mainId && edge.to === utilId)).toBe(true);
    expect(map.edges.some((edge) => edge.from === mainId && edge.to === sideId)).toBe(true);
  });

  it("skips non-source extensions, lockfiles and test-fixtures", async () => {
    const root = tempRoot();
    writeFileSync(join(root, "README.md"), "# hi\n");
    writeFileSync(join(root, "bun.lock"), "{}\n");
    mkdirSync(join(root, "test-fixtures"));
    writeFileSync(join(root, "test-fixtures", "sample.ts"), `import "./x";\n`);
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "only.ts"), `export const one = 1;\n`);

    const map = await scanModuleMap(root);
    expect(map.nodes.map((node) => node.path)).toEqual(["src/only.ts"]);
    expect(map.edges).toEqual([]);
  });

  it("caps the scan at maxFiles and flags truncation", async () => {
    const root = tempRoot();
    mkdirSync(join(root, "src"));
    for (let index = 0; index < 5; index += 1) {
      writeFileSync(join(root, `src/f${index}.ts`), `export const v${index} = ${index};\n`);
    }

    const map = await scanModuleMap(root, { maxFiles: 2 });
    expect(map.nodes).toHaveLength(2);
    expect(map.truncated).toBe(true);
  });

  it("produces deterministic node and edge order", async () => {
    const root = tempRoot();
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "b.ts"), `import "./a";\nexport const b = 1;\n`);
    writeFileSync(join(root, "src", "a.ts"), `export const a = 1;\n`);
    const first = await scanModuleMap(root);
    const second = await scanModuleMap(root);
    expect(first).toEqual(second);

    const other = tempRoot();
    mkdirSync(join(other, "src"));
    writeFileSync(join(other, "src", "a.ts"), `export const a = 1;\n`);
    writeFileSync(join(other, "src", "b.ts"), `import "./a";\nexport const b = 1;\n`);
    const reversed = await scanModuleMap(other);
    expect(reversed.nodes.map((node) => node.path)).toEqual(first.nodes.map((node) => node.path));
    expect(reversed.edges).toEqual(first.edges);
  });

  it("ignores symlinks that escape the project root and out-of-root relative imports", async () => {
    const root = tempRoot();
    const outside = tempRoot();
    mkdirSync(join(root, "src"));
    writeFileSync(join(outside, "secret.ts"), `export const secret = 1;\n`);
    writeFileSync(join(root, "src", "main.ts"), `import "../../secret";\nexport const main = 1;\n`);
    symlinkSync(join(outside, "secret.ts"), join(root, "src", "escape.ts"));
    symlinkSync(outside, join(root, "linked"));

    const map = await scanModuleMap(root);
    expect(map.nodes.map((node) => node.path)).toEqual(["src/main.ts"]);
    expect(map.nodes.some((node) => node.path.includes("escape"))).toBe(false);
    expect(map.edges.some((edge) => edge.to.includes("secret") || edge.to.startsWith("pkg:"))).toBe(
      false,
    );
  });
});

describe("moduleMapMermaid", () => {
  it("renders a flowchart LR with sanitized ids", () => {
    const mermaid = moduleMapMermaid({
      nodes: [
        { id: "src/a.ts", path: "src/a.ts", kind: "file" },
        { id: "src/b.ts", path: "src/b.ts", kind: "file" },
      ],
      edges: [{ from: "src/a.ts", to: "src/b.ts", kind: "import" }],
      truncated: false,
    });
    expect(mermaid).toContain("flowchart LR");
    expect(mermaid).toContain('src_a_ts["src/a.ts"]');
    expect(mermaid).toContain("src_a_ts --> src_b_ts");
  });

  it("keeps only the top 20 package nodes by edge count", () => {
    const nodes = [
      { id: "src/main.ts", path: "src/main.ts", kind: "file" as const },
      ...Array.from({ length: 25 }, (_, index) => ({
        id: `pkg:p${index}`,
        path: `p${index}`,
        kind: "package" as const,
      })),
    ];
    // Package i gets i+1 edges, so p24 is the most connected and p0 the least.
    const edges = Array.from({ length: 25 }, (_, index) =>
      Array.from({ length: index + 1 }, () => ({
        from: "src/main.ts",
        to: `pkg:p${index}`,
        kind: "package" as const,
      })),
    ).flat();
    const mermaid = moduleMapMermaid({ nodes, edges, truncated: false });
    const packageLines = mermaid.split("\n").filter((line) => line.trim().startsWith("pkg_"));
    expect(packageLines).toHaveLength(20);
    expect(packageLines.some((line) => line.startsWith("  pkg_p24["))).toBe(true);
    expect(packageLines.some((line) => line.startsWith("  pkg_p0["))).toBe(false);
  });

  it("renders the empty state", () => {
    expect(moduleMapMermaid({ nodes: [], edges: [], truncated: false })).toBe(
      'flowchart LR\n  EMPTY["No modules found"]',
    );
  });
});
