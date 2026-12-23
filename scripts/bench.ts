#!/usr/bin/env bun
/**
 * Performance benchmarks for the ekatools Phase 7 budgets (plan.md §23.5).
 *
 * Budgets:
 *   CLI cold start      < 150 ms
 *   Server boot         < 800 ms  (startServer + first GET /api/health 200)
 *   Event throughput    >= 500 events/s sustained (500 run events)
 *   Memory idle         < 120 MB  (advisory: RSS is noisy across machines)
 *   Binary size         < 60 MB   (advisory: bun compile baseline exceeds it)
 *
 * Exit code is 1 only when a non-advisory budget fails.
 * --with-json prints machine-readable rows instead of the human table.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

export const BUDGETS = {
  cliColdStartMs: 150,
  serverBootMs: 800,
  eventThroughputPerSec: 500,
  memoryIdleMb: 120,
  binarySizeMb: 60,
} as const;

export interface BenchRow {
  name: string;
  value: number;
  unit: "ms" | "events/s" | "MB";
  budget: number;
  /** Comparison direction: "max" = value must be <= budget, "min" = value must be >= budget. */
  direction: "max" | "min";
  advisory: boolean;
  ok: boolean;
}

export interface BudgetReport {
  ok: boolean;
  failures: string[];
}

export function evaluateBudgets(rows: readonly BenchRow[]): BudgetReport {
  const failures: string[] = [];
  for (const row of rows) {
    if (row.advisory || row.ok) continue;
    const comparison = row.direction === "max" ? "<=" : ">=";
    failures.push(
      `${row.name}: ${row.value} ${row.unit} exceeds budget ${comparison} ${row.budget} ${row.unit}`,
    );
  }
  return { ok: failures.length === 0, failures };
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] as number;
  return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

function formatValue(row: BenchRow): string {
  return `${row.value.toFixed(row.unit === "ms" ? 1 : 0)} ${row.unit}`;
}

function statusText(row: BenchRow): string {
  if (row.advisory) return row.ok ? "ok (advisory)" : "over (advisory)";
  return row.ok ? "ok" : "FAIL";
}

export function formatTable(rows: readonly BenchRow[]): string {
  const header = ["Benchmark", "Value", "Budget", "Status"];
  const body = rows.map((row) => [
    row.name,
    formatValue(row),
    `${row.direction === "max" ? "<=" : ">="} ${row.budget} ${row.unit}`,
    statusText(row),
  ]);
  const table = [header, ...body];
  const widths = header.map((_, column) =>
    Math.max(...table.map((row) => (row[column] as string).length)),
  );
  const render = (row: readonly string[]): string =>
    row.map((cell, column) => cell.padEnd(widths[column] as number)).join(" | ");
  const rule = widths.map((width) => "-".repeat(width)).join("-+-");
  return [render(header), rule, ...body.map(render)].join("\n");
}

export function makeRow(input: {
  name: string;
  value: number;
  unit: BenchRow["unit"];
  budget: number;
  direction: BenchRow["direction"];
  advisory: boolean;
}): BenchRow {
  const ok = input.direction === "max" ? input.value <= input.budget : input.value >= input.budget;
  return { ...input, ok };
}

function makeTempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "eka-bench-"));
  mkdirSync(join(dir, ".ekatools"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "ekatools-bench", private: true, type: "module" }, null, 2),
  );
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>bench</title>");
  return dir;
}

/** Median of 5 cold starts of the CLI entry with `--version`. */
export async function benchCliColdStart(): Promise<number> {
  const runs: number[] = [];
  for (let i = 0; i < 5; i++) {
    const proc = Bun.spawn(["bun", "packages/cli/src/index.ts", "--version"], {
      cwd: ROOT,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    const start = performance.now();
    await proc.exited;
    runs.push(performance.now() - start);
    if (proc.exitCode !== 0) {
      throw new Error(`CLI cold start run ${i + 1} exited with ${proc.exitCode}`);
    }
  }
  return median(runs);
}

/** Time from startServer() call to a 200 from GET /api/health, plus RSS. */
export async function benchServerBoot(): Promise<{ bootMs: number; rssMb: number }> {
  const { startServer } = await import("@ekatools/server");
  const dir = makeTempProject();
  try {
    const start = performance.now();
    const handle = await startServer({ projectRoot: dir, port: 0, env: {}, homeDir: dir });
    try {
      const response = await fetch(`${handle.url}/api/health`, {
        headers: { Authorization: `Bearer ${handle.token}` },
      });
      const bootMs = performance.now() - start;
      if (response.status !== 200) {
        throw new Error(`/api/health returned ${response.status}, expected 200`);
      }
      await response.text();
      return { bootMs, rssMb: process.memoryUsage().rss / (1024 * 1024) };
    } finally {
      await handle.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Append 500 run events through appendRunEvent and measure events/s. */
export async function benchEventThroughput(): Promise<number> {
  const { appendRunEvent, createDb, createRun, runMigrations } = await import("@ekatools/core");
  const dir = makeTempProject();
  const handle = createDb(join(dir, ".ekatools", "state.db"));
  try {
    runMigrations(handle.raw);
    handle.raw.exec(
      `INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
       VALUES ('prj_bench', 'Bench', '${dir}', 'main', 'en', 'builtin', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
       INSERT INTO tasks (id, project_id, title, description, acceptance, created_at, updated_at)
       VALUES ('T-BENCH', 'prj_bench', 'Bench task', 'Throughput', '["ok"]', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');`,
    );
    const run = await createRun(handle.db, { taskId: "T-BENCH", agent: "builtin" });
    const now = new Date().toISOString();
    const start = performance.now();
    for (let i = 1; i <= 500; i++) {
      await appendRunEvent(handle.db, run.id, {
        runId: run.id,
        seq: i,
        at: now,
        type: "agent.message",
        text: `bench event ${i}`,
      });
    }
    const elapsedMs = performance.now() - start;
    return 500 / (elapsedMs / 1000);
  } finally {
    handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** dist/eka size in MB when the binary has been built; null otherwise. */
export function measureBinarySizeMb(): number | null {
  try {
    return statSync(join(ROOT, "dist", "eka")).size / (1024 * 1024);
  } catch {
    return null;
  }
}

export async function runBench(): Promise<BenchRow[]> {
  const cliColdStartMs = await benchCliColdStart();
  const { bootMs, rssMb } = await benchServerBoot();
  const eventThroughputPerSec = await benchEventThroughput();
  const binarySizeMb = measureBinarySizeMb();

  const rows: BenchRow[] = [
    makeRow({
      name: "CLI cold start (eka --version, median of 5)",
      value: cliColdStartMs,
      unit: "ms",
      budget: BUDGETS.cliColdStartMs,
      direction: "max",
      advisory: false,
    }),
    makeRow({
      name: "Server boot to healthy (/api/health)",
      value: bootMs,
      unit: "ms",
      budget: BUDGETS.serverBootMs,
      direction: "max",
      advisory: false,
    }),
    makeRow({
      name: "Event throughput (500 run events)",
      value: eventThroughputPerSec,
      unit: "events/s",
      budget: BUDGETS.eventThroughputPerSec,
      direction: "min",
      advisory: false,
    }),
    makeRow({
      name: "Memory idle (RSS after boot + health)",
      value: rssMb,
      unit: "MB",
      budget: BUDGETS.memoryIdleMb,
      direction: "max",
      // RSS is noisy across machines and runtimes; advisory by design.
      advisory: true,
    }),
  ];
  if (binarySizeMb !== null) {
    rows.push(
      makeRow({
        name: "Binary size (dist/eka)",
        value: binarySizeMb,
        unit: "MB",
        budget: BUDGETS.binarySizeMb,
        direction: "max",
        // The bun compile baseline alone is ~157 MB; documented deviation.
        advisory: true,
      }),
    );
  }
  return rows;
}

export function renderJson(rows: readonly BenchRow[]): string {
  return JSON.stringify(
    {
      rows: rows.map((row) => ({
        name: row.name,
        valueMs: row.unit === "ms" ? row.value : undefined,
        value: row.value,
        unit: row.unit,
        budgetMs: row.unit === "ms" ? row.budget : undefined,
        budget: row.budget,
        direction: row.direction,
        advisory: row.advisory,
        ok: row.ok,
      })),
      ok: evaluateBudgets(rows).ok,
    },
    null,
    2,
  );
}

async function main(): Promise<void> {
  const jsonMode = process.argv.includes("--json");
  const rows = await runBench();
  const report = evaluateBudgets(rows);
  if (jsonMode) {
    console.log(renderJson(rows));
  } else {
    console.log(formatTable(rows));
    for (const failure of report.failures) {
      console.error(`BUDGET FAIL: ${failure}`);
    }
  }
  if (!report.ok) process.exit(1);
}

if (import.meta.main) {
  await main();
}
