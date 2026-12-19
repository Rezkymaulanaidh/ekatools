import type { UsageSummary } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "../db/schema";

export const MODEL_PRICING: Record<string, { inputPerMillion: number; outputPerMillion: number }> =
  {
    "openai/gpt-4.1": { inputPerMillion: 2, outputPerMillion: 8 },
    "openai/gpt-4.1-mini": { inputPerMillion: 0.4, outputPerMillion: 1.6 },
    "openai/gpt-4o": { inputPerMillion: 2.5, outputPerMillion: 10 },
    "openai/gpt-4o-mini": { inputPerMillion: 0.15, outputPerMillion: 0.6 },
    "anthropic/claude-sonnet-4-20250514": { inputPerMillion: 3, outputPerMillion: 15 },
    "anthropic/claude-opus-4-20250514": { inputPerMillion: 15, outputPerMillion: 75 },
    "google/gemini-2.5-flash": { inputPerMillion: 0.3, outputPerMillion: 2.5 },
    "google/gemini-2.5-pro": { inputPerMillion: 1.25, outputPerMillion: 10 },
  };

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function estimateCostUsd(
  model: string,
  promptTokens: number,
  outputTokens: number,
): number | null {
  const pricing = MODEL_PRICING[model];
  if (!pricing) return null;
  const cost =
    (promptTokens / 1_000_000) * pricing.inputPerMillion +
    (outputTokens / 1_000_000) * pricing.outputPerMillion;
  return roundUsd(cost);
}

export interface RecordUsageInput {
  promptTokens: number;
  outputTokens: number;
  costUsd: number | null;
  at?: string;
}

export async function recordUsage(db: Kysely<Database>, usage: RecordUsageInput): Promise<void> {
  const at = usage.at ?? new Date().toISOString();
  const day = new Date(at).toISOString().slice(0, 10);
  const costUsd = usage.costUsd ?? 0;

  await db
    .insertInto("usageDaily")
    .values({
      day,
      promptTokens: usage.promptTokens,
      outputTokens: usage.outputTokens,
      costUsd,
      runs: 1,
    })
    .onConflict((oc) =>
      oc.column("day").doUpdateSet({
        promptTokens: sql<number>`usage_daily.prompt_tokens + excluded.prompt_tokens`,
        outputTokens: sql<number>`usage_daily.output_tokens + excluded.output_tokens`,
        costUsd: sql<number>`usage_daily.cost_usd + excluded.cost_usd`,
        runs: sql<number>`usage_daily.runs + excluded.runs`,
      }),
    )
    .execute();
}

export interface UsageAccumulator {
  add(model: string, usage: { inputTokens: number; outputTokens: number }): void;
  merge(other: UsageAccumulator | UsageSummary): void;
  summary(): UsageSummary;
}

function isAccumulator(value: UsageAccumulator | UsageSummary): value is UsageAccumulator {
  return "summary" in value && typeof value.summary === "function";
}

export function createUsageAccumulator(): UsageAccumulator {
  let promptTokens = 0;
  let outputTokens = 0;
  let calls = 0;
  let costUsd = 0;
  let costUnknown = false;

  const summary = (): UsageSummary => ({
    promptTokens,
    outputTokens,
    costUsd: costUnknown ? null : roundUsd(costUsd),
    calls,
  });

  return {
    add(model, usage) {
      const inputTokens = usage.inputTokens;
      const outputTokensForCall = usage.outputTokens;
      promptTokens += inputTokens;
      outputTokens += outputTokensForCall;
      calls += 1;

      const cost = estimateCostUsd(model, inputTokens, outputTokensForCall);
      if (cost === null) {
        if (inputTokens + outputTokensForCall > 0) costUnknown = true;
      } else {
        costUsd += cost;
      }
    },
    merge(other) {
      const incoming = isAccumulator(other) ? other.summary() : other;
      promptTokens += incoming.promptTokens;
      outputTokens += incoming.outputTokens;
      calls += incoming.calls;
      if (incoming.costUsd === null) {
        if (incoming.promptTokens + incoming.outputTokens > 0) costUnknown = true;
      } else {
        costUsd += incoming.costUsd;
      }
    },
    summary,
  };
}
