import { EkaError, type UsageSummary } from "@ekatools/shared";
import { type ZodType, z } from "zod";
import type { LlmClient } from "../llm/types";
import { estimateCostUsd } from "../llm/usage";

export interface PromptTemplate<T, V> {
  id: string;
  version: number;
  system: string;
  user: (vars: V) => string;
  schema: ZodType<T>;
  maxOutputTokens?: number;
  temperature?: number;
  retries?: number;
}

export function definePrompt<T, V>(template: PromptTemplate<T, V>): PromptTemplate<T, V> {
  if (typeof template.id !== "string" || template.id.trim().length === 0) {
    throw new EkaError("VALIDATION_ERROR", "Prompt template id must be non-empty");
  }
  if (!Number.isInteger(template.version) || template.version < 1) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Prompt template ${template.id} version must be a positive integer`,
    );
  }
  if (typeof template.system !== "string" || template.system.trim().length === 0) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Prompt template ${template.id} system prompt must be non-empty`,
    );
  }
  return template;
}

export class PromptValidationError extends EkaError {
  readonly raw: string;
  readonly issues: string[];
  readonly usage: UsageSummary;
  readonly attempts: number;

  constructor(opts: {
    raw: string;
    issues: string[];
    usage: UsageSummary;
    attempts: number;
  }) {
    super("PLAN_PROMPT_INVALID", "Model output failed validation", {
      details: { issues: opts.issues, attempts: opts.attempts },
    });
    this.name = "PromptValidationError";
    this.raw = opts.raw;
    this.issues = opts.issues;
    this.usage = opts.usage;
    this.attempts = opts.attempts;
  }
}

function tryParseJson(candidate: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(candidate) };
  } catch {
    return { ok: false };
  }
}

export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.length > 0) {
    const direct = tryParseJson(trimmed);
    if (direct.ok) return direct.value;
  }

  const fencePattern = /```(?:json)?\s*([\s\S]*?)```/gi;
  for (const match of trimmed.matchAll(fencePattern)) {
    const inner = (match[1] ?? "").trim();
    if (inner.length === 0) continue;
    const fenced = tryParseJson(inner);
    if (fenced.ok) return fenced.value;
  }

  const objectStart = trimmed.indexOf("{");
  const arrayStart = trimmed.indexOf("[");
  let start = -1;
  let closing = "}";
  if (objectStart !== -1 && (arrayStart === -1 || objectStart < arrayStart)) {
    start = objectStart;
    closing = "}";
  } else if (arrayStart !== -1) {
    start = arrayStart;
    closing = "]";
  }

  if (start !== -1) {
    const end = trimmed.lastIndexOf(closing);
    if (end > start) {
      const extracted = tryParseJson(trimmed.slice(start, end + 1));
      if (extracted.ok) return extracted.value;
    }
  }

  throw new Error("Output is not valid JSON");
}

function schemaIssueMessages(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): string[] {
  return issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
}

function parseAndValidate<T, V>(
  template: PromptTemplate<T, V>,
  text: string,
  validate?: (value: T) => string[],
): { ok: true; value: T } | { ok: false; issues: string[] } {
  let parsed: unknown;
  try {
    parsed = extractJson(text);
  } catch (error) {
    return {
      ok: false,
      issues: [error instanceof Error ? error.message : "Output is not valid JSON"],
    };
  }

  const result = template.schema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, issues: schemaIssueMessages(result.error.issues) };
  }

  const semanticIssues = validate ? validate(result.data) : [];
  if (semanticIssues.length > 0) {
    return { ok: false, issues: semanticIssues };
  }
  return { ok: true, value: result.data };
}

export interface RunPromptAttemptInfo {
  attempt: number;
  kind: "initial" | "repair" | "retry";
  raw: string;
  issues: string[];
}

export interface RunPromptOptions<T> {
  llm: LlmClient;
  model?: string;
  signal?: AbortSignal;
  validate?: (value: T) => string[];
  onAttempt?: (info: RunPromptAttemptInfo) => void;
}

export interface PromptRunResult<T> {
  value: T;
  raw: string;
  usage: { inputTokens: number; outputTokens: number; calls: number };
  attempts: number;
  repaired: boolean;
}

export async function runPrompt<T, V>(
  template: PromptTemplate<T, V>,
  vars: V,
  opts: RunPromptOptions<T>,
): Promise<PromptRunResult<T>> {
  const schemaText = JSON.stringify(z.toJSONSchema(template.schema));
  const system = `${template.system}\n\nRespond with a single JSON object matching this JSON Schema. Output JSON only, no prose or code fences.\n${schemaText}`;
  const userPrompt = template.user(vars);

  let inputTokens = 0;
  let outputTokens = 0;
  let calls = 0;
  let lastRaw = "";
  let lastIssues: string[] = [];

  const attempt = async (input: {
    prompt: string;
    temperature: number | undefined;
    kind: "initial" | "repair" | "retry";
  }): Promise<{ ok: true; value: T; raw: string } | { ok: false }> => {
    if (input.kind !== "initial") {
      opts.signal?.throwIfAborted();
    }
    const result = await opts.llm.generateText({
      system,
      prompt: input.prompt,
      maxOutputTokens: template.maxOutputTokens,
      temperature: input.temperature,
      signal: opts.signal,
    });
    calls += 1;
    inputTokens += result.usage.inputTokens;
    outputTokens += result.usage.outputTokens;
    lastRaw = result.text;

    const validated = parseAndValidate(template, result.text, opts.validate);
    if (validated.ok) {
      lastIssues = [];
      opts.onAttempt?.({
        attempt: calls,
        kind: input.kind,
        raw: result.text,
        issues: [],
      });
      return { ok: true, value: validated.value, raw: result.text };
    }

    lastIssues = validated.issues;
    opts.onAttempt?.({
      attempt: calls,
      kind: input.kind,
      raw: result.text,
      issues: validated.issues,
    });
    return { ok: false };
  };

  const initial = await attempt({
    prompt: userPrompt,
    temperature: template.temperature,
    kind: "initial",
  });
  if (initial.ok) {
    return {
      value: initial.value,
      raw: initial.raw,
      usage: { inputTokens, outputTokens, calls },
      attempts: calls,
      repaired: calls > 1,
    };
  }

  if (lastRaw.trim().length > 0) {
    const rawForRepair = lastRaw;
    const issuesForRepair = [...lastIssues];
    const repairPrompt = `${userPrompt}\n\nYour previous response was:\n${rawForRepair}\n\nIt failed validation with these issues:\n${issuesForRepair.map((issue) => `- ${issue}`).join("\n")}\n\nReturn only the corrected JSON object matching the schema. No prose or code fences.`;
    const repair = await attempt({
      prompt: repairPrompt,
      temperature: 0,
      kind: "repair",
    });
    if (repair.ok) {
      return {
        value: repair.value,
        raw: repair.raw,
        usage: { inputTokens, outputTokens, calls },
        attempts: calls,
        repaired: calls > 1,
      };
    }
  }

  const freshRetries = Math.max(0, Math.floor(template.retries ?? 1));
  for (let retryIndex = 0; retryIndex < freshRetries; retryIndex += 1) {
    const retry = await attempt({
      prompt: userPrompt,
      temperature: 0,
      kind: "retry",
    });
    if (retry.ok) {
      return {
        value: retry.value,
        raw: retry.raw,
        usage: { inputTokens, outputTokens, calls },
        attempts: calls,
        repaired: calls > 1,
      };
    }
  }

  const costUsd = opts.model ? estimateCostUsd(opts.model, inputTokens, outputTokens) : null;
  throw new PromptValidationError({
    raw: lastRaw,
    issues: lastIssues,
    usage: {
      promptTokens: inputTokens,
      outputTokens,
      costUsd,
      calls,
    },
    attempts: calls,
  });
}
