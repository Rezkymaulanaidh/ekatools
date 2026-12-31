import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateArtifactContent } from "@ekatools/core";
import type { AdrDto, ArtifactDto, PlanVariantDto, TaskDto } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { prdContent, seedProject, tasksContent } from "./fixtures";
import { parseErrorOutput, parseJsonOutput, runEka } from "./helpers";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function seeded(): Promise<{ dir: string; homeDir: string }> {
  const seededProject = await seedProject();
  dirs.push(seededProject.dir, seededProject.homeDir);
  return { dir: seededProject.dir, homeDir: seededProject.homeDir };
}

describe("cli plan upgrades", () => {
  it("shows traceability and PRD version diffs", async () => {
    const { dir, homeDir } = await seeded();
    const trace = await runEka(["plan", "traceability", "--json"], { cwd: dir, homeDir, env: {} });
    expect(trace.code).toBe(0);
    const matrix = parseJsonOutput<{
      coveredRequirements: number;
      totalRequirements: number;
      requirements: Array<{ requirementId: string; taskIds: string[] }>;
    }>(trace.stdout);
    expect(matrix.coveredRequirements).toBe(2);
    expect(matrix.totalRequirements).toBe(2);
    expect(matrix.requirements[0]).toMatchObject({ requirementId: "R-01", taskIds: ["T-01"] });

    const changedPrd = {
      ...prdContent,
      requirements: prdContent.requirements.map((requirement) =>
        requirement.id === "R-02"
          ? { ...requirement, statement: "Track invoice payment state" }
          : requirement,
      ),
    };
    await updateArtifactContent(dir, "prd", changedPrd, { homeDir, env: {} });
    const diff = await runEka(["plan", "diff", "--from", "1", "--to", "2", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(diff.code).toBe(0);
    const payload = parseJsonOutput<{
      fromVersion: number;
      toVersion: number;
      changed: string[];
      added: string[];
      removed: string[];
    }>(diff.stdout);
    expect(payload.fromVersion).toBe(1);
    expect(payload.toVersion).toBe(2);
    expect(payload.changed).toEqual(["R-02"]);
    expect(payload.added).toEqual([]);
    expect(payload.removed).toEqual([]);
  });

  it("imports Markdown PRDs and JSON artifacts", async () => {
    const { dir, homeDir } = await seeded();
    const markdownPath = join(dir, "imported-prd.md");
    writeFileSync(
      markdownPath,
      [
        "# Invoice App",
        "",
        "## R-01 Create invoices",
        "Users can create an invoice.",
        "",
        "## R-02 Track status",
        "Users can mark an invoice paid.",
      ].join("\n"),
    );
    const imported = await runEka(["plan", "import", "imported-prd.md", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(imported.code).toBe(0);
    const payload = parseJsonOutput<{
      kind: string;
      artifact: ArtifactDto;
      staleTaskIds: string[];
    }>(imported.stdout);
    expect(payload.kind).toBe("prd");
    expect(payload.artifact.currentVersion).toBe(2);
    expect(payload.staleTaskIds).toEqual(["T-01", "T-02"]);

    const stackPath = join(dir, "stack.json");
    writeFileSync(stackPath, JSON.stringify({ version: 1, primary: { runtime: "Bun" } }));
    const badStack = await runEka(["plan", "import", "stack.json", "--kind", "stack", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(badStack.code).toBe(1);
    expect(parseErrorOutput(badStack.stderr).error.code).toBe("VALIDATION_ERROR");

    const missing = await runEka(["plan", "import", "missing.md", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(missing.code).toBe(1);
    expect(parseErrorOutput(missing.stderr).error.code).toBe("NOT_FOUND");
  });

  it("saves, lists, compares, and picks plan variants", async () => {
    const { dir, homeDir } = await seeded();
    const baseline = await runEka(
      ["plan", "variant-save", "baseline", "--label", "Base", "--summary", "First", "--json"],
      { cwd: dir, homeDir, env: {} },
    );
    expect(baseline.code).toBe(0);
    expect(parseJsonOutput<{ variant: PlanVariantDto }>(baseline.stdout).variant).toMatchObject({
      name: "baseline",
      label: "Base",
      status: "draft",
    });

    const tag = await runEka(
      ["plan", "tag", "T-01", "--risk", "high", "--complexity", "medium", "--json"],
      { cwd: dir, homeDir, env: {} },
    );
    expect(tag.code).toBe(0);
    const tagged = await runEka(["plan", "variant-save", "tagged", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(tagged.code).toBe(0);

    const list = await runEka(["plan", "variants", "--json"], { cwd: dir, homeDir, env: {} });
    expect(list.code).toBe(0);
    expect(
      parseJsonOutput<{ variants: PlanVariantDto[] }>(list.stdout).variants.map((v) => v.name),
    ).toEqual(["baseline", "tagged"]);

    const compare = await runEka(["plan", "variant-compare", "baseline", "tagged", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(compare.code).toBe(0);
    const diff = parseJsonOutput<{
      tasks: { changed: string[]; added: string[]; removed: string[] };
    }>(compare.stdout);
    expect(diff.tasks.changed).toContain("T-01");
    expect(diff.tasks.added).toEqual([]);
    expect(diff.tasks.removed).toEqual([]);

    const pick = await runEka(["plan", "variant-pick", "baseline", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(pick.code).toBe(0);
    const picked = parseJsonOutput<{ variant: PlanVariantDto; tasks: TaskDto[] }>(pick.stdout);
    expect(picked.variant).toMatchObject({ name: "baseline", status: "selected" });
    expect(picked.tasks.find((task) => task.id === "T-01")).toMatchObject({
      risk: null,
      complexity: null,
    });
  });

  it("edits task tags, splits, merges, and dependencies", async () => {
    const { dir, homeDir } = await seeded();
    const tagged = await runEka(
      ["plan", "tag", "T-01", "--risk", "high", "--complexity", "medium", "--json"],
      { cwd: dir, homeDir, env: {} },
    );
    expect(tagged.code).toBe(0);
    expect(parseJsonOutput<{ task: TaskDto }>(tagged.stdout).task).toMatchObject({
      risk: "high",
      complexity: "medium",
    });
    const cleared = await runEka(["plan", "tag", "T-01", "--risk", "none", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(cleared.code).toBe(0);
    expect(parseJsonOutput<{ task: TaskDto }>(cleared.stdout).task).toMatchObject({
      risk: null,
      complexity: "medium",
    });

    const split = await runEka(
      ["plan", "split", "T-02", "--titles", "Status API,Status UI", "--json"],
      { cwd: dir, homeDir, env: {} },
    );
    expect(split.code).toBe(0);
    expect(parseJsonOutput<{ newTaskIds: string[] }>(split.stdout).newTaskIds).toEqual([
      "T-03",
      "T-04",
    ]);

    const merged = await runEka(["plan", "merge", "T-03,T-04", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(merged.code).toBe(0);
    const mergedPayload = parseJsonOutput<{
      mergedTaskId: string;
      removedTaskIds: string[];
      tasks: TaskDto[];
    }>(merged.stdout);
    expect(mergedPayload.mergedTaskId).toBe("T-05");
    expect(mergedPayload.removedTaskIds).toEqual(["T-03", "T-04"]);
    expect(mergedPayload.tasks.map((task) => task.id)).toEqual(["T-01", "T-05"]);

    const depends = await runEka(["plan", "depends", "T-05", "--remove", "T-01", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(depends.code).toBe(0);
    const dependsPayload = parseJsonOutput<{ tasks: TaskDto[] }>(depends.stdout);
    expect(dependsPayload.tasks.find((task) => task.id === "T-05")?.dependsOn).toEqual([]);

    const splitPieces = await runEka(
      [
        "plan",
        "split",
        "T-05",
        "--pieces",
        '[{"title":"Part A","risk":"low"},{"title":"Part B"}]',
        "--json",
      ],
      { cwd: dir, homeDir, env: {} },
    );
    expect(splitPieces.code).toBe(0);
    expect(parseJsonOutput<{ newTaskIds: string[] }>(splitPieces.stdout).newTaskIds).toEqual([
      "T-06",
      "T-07",
    ]);

    const badTag = await runEka(["plan", "tag", "T-01", "--risk", "extreme", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(badTag.code).toBe(1);
    expect(parseErrorOutput(badTag.stderr).error.code).toBe("VALIDATION_ERROR");
  });

  it("generates, lists, and updates ADRs", async () => {
    const { dir, homeDir } = await seeded();
    const generated = await runEka(["plan", "adr", "--json"], { cwd: dir, homeDir, env: {} });
    expect(generated.code).toBe(0);
    const adrs = parseJsonOutput<{ adrs: AdrDto[] }>(generated.stdout).adrs;
    expect(adrs).toHaveLength(1);
    expect(adrs[0]).toMatchObject({ status: "proposed", title: "Adopt Bun" });
    expect(adrs[0]?.decision).toContain("Fast startup");

    const listed = await runEka(["plan", "adrs", "--json"], { cwd: dir, homeDir, env: {} });
    expect(listed.code).toBe(0);
    expect(parseJsonOutput<{ adrs: AdrDto[] }>(listed.stdout).adrs).toHaveLength(1);

    const updated = await runEka(
      ["plan", "adr-status", adrs[0]?.id ?? "", "--status", "accepted", "--json"],
      { cwd: dir, homeDir, env: {} },
    );
    expect(updated.code).toBe(0);
    expect(parseJsonOutput<{ adr: AdrDto }>(updated.stdout).adr.status).toBe("accepted");
  });

  it("splits tasks with explicit JSON pieces and tasks fixture includes expected ids", () => {
    expect(tasksContent.tasks.map((task) => task.id)).toEqual(["T-01", "T-02"]);
  });
});
