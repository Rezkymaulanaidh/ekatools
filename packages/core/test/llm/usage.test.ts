import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import {
  createUsageAccumulator,
  estimateCostUsd,
  MODEL_PRICING,
  recordUsage,
} from "../../src/llm/usage";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-usage-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("estimateCostUsd", () => {
  it("computes cost for known models", () => {
    expect(MODEL_PRICING["openai/gpt-4.1"]).toEqual({
      inputPerMillion: 2,
      outputPerMillion: 8,
    });
    expect(estimateCostUsd("openai/gpt-4.1", 1_000_000, 1_000_000)).toBe(10);
    expect(estimateCostUsd("openai/gpt-4.1", 500_000, 100_000)).toBe(1.8);
    expect(estimateCostUsd("anthropic/claude-sonnet-4-20250514", 1_000_000, 1_000_000)).toBe(18);
    expect(estimateCostUsd("google/gemini-2.5-flash", 1_000_000, 1_000_000)).toBe(2.8);
    expect(estimateCostUsd("openai/gpt-4o-mini", 1_000_000, 1_000_000)).toBe(0.75);
  });

  it("returns null for unknown models", () => {
    expect(estimateCostUsd("unknown/model", 1_000, 1_000)).toBeNull();
  });

  it("rounds to 6 decimal places", () => {
    expect(estimateCostUsd("openai/gpt-4o-mini", 123_456, 0)).toBe(0.018518);
    expect(estimateCostUsd("google/gemini-2.5-flash", 333_333, 0)).toBe(0.1);
  });
});

describe("recordUsage", () => {
  it("upserts usage_daily rows per UTC day", async () => {
    const dir = tempDir();
    const handle = createDb(join(dir, ".ekatools", "state.db"));
    handles.push(handle);
    runMigrations(handle.raw);

    await recordUsage(handle.db, {
      promptTokens: 100,
      outputTokens: 50,
      costUsd: 0.001,
      at: "2026-01-02T10:00:00Z",
    });
    await recordUsage(handle.db, {
      promptTokens: 200,
      outputTokens: 100,
      costUsd: 0.002,
      at: "2026-01-02T23:00:00Z",
    });
    await recordUsage(handle.db, {
      promptTokens: 10,
      outputTokens: 5,
      costUsd: null,
      at: "2026-01-03T00:00:00Z",
    });

    const rows = await handle.db
      .selectFrom("usageDaily")
      .selectAll()
      .orderBy("day", "asc")
      .execute();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      day: "2026-01-02",
      promptTokens: 300,
      outputTokens: 150,
      runs: 2,
    });
    expect(rows[0]?.costUsd).toBeCloseTo(0.003, 8);
    expect(rows[1]).toMatchObject({
      day: "2026-01-03",
      promptTokens: 10,
      outputTokens: 5,
      runs: 1,
    });
    expect(rows[1]?.costUsd).toBe(0);
  });
});

describe("createUsageAccumulator", () => {
  it("sums calls, tokens and known costs", () => {
    const acc = createUsageAccumulator();
    acc.add("openai/gpt-4.1", { inputTokens: 1_000_000, outputTokens: 1_000_000 });
    acc.add("unknown/model", { inputTokens: 0, outputTokens: 0 });
    expect(acc.summary()).toEqual({
      promptTokens: 1_000_000,
      outputTokens: 1_000_000,
      costUsd: 10,
      calls: 2,
    });
  });

  it("returns null cost when any call with tokens has unknown pricing", () => {
    const acc = createUsageAccumulator();
    acc.add("openai/gpt-4.1", { inputTokens: 100, outputTokens: 50 });
    acc.add("unknown/model", { inputTokens: 10, outputTokens: 0 });
    const summary = acc.summary();
    expect(summary.costUsd).toBeNull();
    expect(summary.calls).toBe(2);
    expect(summary.promptTokens).toBe(110);
    expect(summary.outputTokens).toBe(50);
  });

  it("merges accumulators and summaries", () => {
    const first = createUsageAccumulator();
    first.add("openai/gpt-4.1", { inputTokens: 1_000_000, outputTokens: 0 });
    const second = createUsageAccumulator();
    second.add("unknown/model", { inputTokens: 5, outputTokens: 5 });
    first.merge(second);
    expect(first.summary()).toEqual({
      promptTokens: 1_000_005,
      outputTokens: 5,
      costUsd: null,
      calls: 2,
    });

    const third = createUsageAccumulator();
    third.merge({ promptTokens: 10, outputTokens: 20, costUsd: 0.5, calls: 1 });
    expect(third.summary()).toEqual({
      promptTokens: 10,
      outputTokens: 20,
      costUsd: 0.5,
      calls: 1,
    });
  });

  it("rounds summed cost to 6 decimals", () => {
    const acc = createUsageAccumulator();
    acc.add("google/gemini-2.5-flash", { inputTokens: 333_333, outputTokens: 0 });
    expect(acc.summary().costUsd).toBe(0.1);
  });
});
