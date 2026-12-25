import { describe, expect, it } from "vitest";
import { type BenchRow, evaluateBudgets, formatTable, makeRow, median, renderJson } from "./bench";

function row(overrides: Partial<BenchRow> = {}): BenchRow {
  return {
    name: "bench",
    value: 10,
    unit: "ms",
    budget: 100,
    direction: "max",
    advisory: false,
    ok: true,
    ...overrides,
  };
}

describe("median", () => {
  it("returns the middle value of an odd-length list", () => {
    expect(median([5, 1, 3])).toBe(3);
  });

  it("averages the two middle values of an even-length list", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("does not mutate the input", () => {
    const values = [3, 1, 2];
    median(values);
    expect(values).toEqual([3, 1, 2]);
  });

  it("returns NaN for an empty list", () => {
    expect(median([])).toBeNaN();
  });
});

describe("evaluateBudgets", () => {
  it("passes when every non-advisory row is within budget", () => {
    expect(evaluateBudgets([row(), row({ value: 100 })])).toEqual({ ok: true, failures: [] });
  });

  it("fails when a max-direction row exceeds its budget", () => {
    const report = evaluateBudgets([row({ value: 101, ok: false })]);
    expect(report.ok).toBe(false);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]).toContain("<= 100 ms");
  });

  it("fails when a min-direction row falls below its budget", () => {
    const report = evaluateBudgets([
      row({ value: 400, unit: "events/s", budget: 500, direction: "min", ok: false }),
    ]);
    expect(report.ok).toBe(false);
    expect(report.failures[0]).toContain(">= 500 events/s");
  });

  it("ignores advisory rows even when over budget", () => {
    const report = evaluateBudgets([
      row({ name: "Memory idle", value: 200, budget: 120, unit: "MB", ok: false, advisory: true }),
    ]);
    expect(report).toEqual({ ok: true, failures: [] });
  });

  it("reports every failing non-advisory row", () => {
    const report = evaluateBudgets([
      row({ name: "a", value: 200, ok: false }),
      row({ name: "b", value: 50 }),
      row({ name: "c", value: 300, unit: "MB", budget: 120, ok: false }),
    ]);
    expect(report.failures).toHaveLength(2);
    expect(report.failures[0]).toContain("a:");
    expect(report.failures[1]).toContain("c:");
  });
});

describe("makeRow", () => {
  it("marks a max-direction row ok at or below budget", () => {
    expect(makeRow({ ...row(), value: 100 }).ok).toBe(true);
    expect(makeRow({ ...row(), value: 100.1 }).ok).toBe(false);
  });

  it("marks a min-direction row ok at or above budget", () => {
    const base = { ...row(), unit: "events/s" as const, budget: 500, direction: "min" as const };
    expect(makeRow({ ...base, value: 500 }).ok).toBe(true);
    expect(makeRow({ ...base, value: 499 }).ok).toBe(false);
  });
});

describe("formatTable", () => {
  it("renders a header, a rule and one line per row", () => {
    const output = formatTable([
      row({ name: "Server boot", value: 123.4, budget: 800 }),
      row({ name: "Memory idle", value: 80, unit: "MB", budget: 120, advisory: true }),
    ]);
    const lines = output.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("Benchmark");
    expect(lines[0]).toContain("Value");
    expect(lines[1]).toMatch(/^-+(\+-+)+$/);
    expect(lines[2]).toContain("Server boot");
    expect(lines[2]).toContain("123.4 ms");
    expect(lines[2]).toContain("<= 800 ms");
    expect(lines[2]).toContain("ok");
    expect(lines[3]).toContain("80 MB");
    expect(lines[3]).toContain("ok (advisory)");
  });

  it("marks a failing row as FAIL", () => {
    const output = formatTable([
      row({ name: "CLI cold start", value: 900, budget: 150, ok: false }),
    ]);
    expect(output).toContain("FAIL");
  });

  it("marks an over-budget advisory row without FAIL", () => {
    const output = formatTable([
      row({ name: "Memory idle", value: 200, unit: "MB", budget: 120, advisory: true, ok: false }),
    ]);
    expect(output).toContain("over (advisory)");
    expect(output).not.toContain("FAIL");
  });
});

describe("renderJson", () => {
  it("emits row objects with valueMs/budgetMs for millisecond rows", () => {
    const parsed = JSON.parse(renderJson([row({ name: "boot", value: 42, budget: 800 })])) as {
      rows: Array<Record<string, unknown>>;
      ok: boolean;
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.rows[0]).toMatchObject({
      name: "boot",
      valueMs: 42,
      budgetMs: 800,
      unit: "ms",
      ok: true,
    });
  });

  it("omits valueMs/budgetMs for non-millisecond rows and reports overall failure", () => {
    const parsed = JSON.parse(
      renderJson([
        row({
          name: "events",
          value: 100,
          unit: "events/s",
          budget: 500,
          direction: "min",
          ok: false,
        }),
      ]),
    ) as { rows: Array<Record<string, unknown>>; ok: boolean };
    expect(parsed.ok).toBe(false);
    expect(parsed.rows[0]?.valueMs).toBeUndefined();
    expect(parsed.rows[0]?.budgetMs).toBeUndefined();
    expect(parsed.rows[0]?.value).toBe(100);
  });
});
