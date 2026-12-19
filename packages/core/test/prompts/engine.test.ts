import { EkaError } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createFakeLlmClient } from "../../src/llm/fake";
import type { LlmClient } from "../../src/llm/types";
import {
  definePrompt,
  type PromptTemplate,
  PromptValidationError,
  runPrompt,
} from "../../src/prompts/engine";

const demoSchema = z.strictObject({
  name: z.string(),
  count: z.number(),
});

interface DemoVars {
  topic: string;
}

const demoPrompt: PromptTemplate<{ name: string; count: number }, DemoVars> = definePrompt({
  id: "demo",
  version: 1,
  system: "You are a demo planner.",
  user: (vars) => `Describe ${vars.topic}.`,
  schema: demoSchema,
  maxOutputTokens: 1234,
  temperature: 0.4,
});

describe("definePrompt", () => {
  it("returns a valid template", () => {
    expect(demoPrompt.id).toBe("demo");
  });

  it.each([
    { id: "", version: 1, system: "s" },
    { id: "x", version: 0, system: "s" },
    { id: "x", version: 1, system: "   " },
  ])("rejects invalid template %j", (patch) => {
    expect(() =>
      definePrompt({
        id: patch.id,
        version: patch.version,
        system: patch.system,
        user: () => "u",
        schema: demoSchema,
      }),
    ).toThrowError(EkaError);
  });
});

describe("runPrompt", () => {
  it("returns parsed value, raw text, usage and attempts on first success", async () => {
    const llm = createFakeLlmClient(['{"name":"demo","count":2}']);
    const result = await runPrompt(demoPrompt, { topic: "tests" }, { llm });

    expect(result).toEqual({
      value: { name: "demo", count: 2 },
      raw: '{"name":"demo","count":2}',
      usage: { inputTokens: 10, outputTokens: 10, calls: 1 },
      attempts: 1,
      repaired: false,
    });

    expect(llm.requests).toHaveLength(1);
    const request = llm.requests[0];
    expect(request?.prompt).toBe("Describe tests.");
    expect(request?.maxOutputTokens).toBe(1234);
    expect(request?.temperature).toBe(0.4);
    expect(request?.system).toContain("You are a demo planner.");
    expect(request?.system).toContain(
      "Respond with a single JSON object matching this JSON Schema. Output JSON only, no prose or code fences.",
    );
    expect(request?.system).toContain(JSON.stringify(z.toJSONSchema(demoSchema)));
  });

  it("extracts JSON wrapped in a code fence and prose", async () => {
    const llm = createFakeLlmClient([
      'Here is the result:\n```json\n{"name":"fenced","count":3}\n```\nThanks!',
    ]);
    const result = await runPrompt(demoPrompt, { topic: "fences" }, { llm });
    expect(result.value).toEqual({ name: "fenced", count: 3 });
    expect(result.attempts).toBe(1);
    expect(result.repaired).toBe(false);
    expect(result.raw).toContain("```json");
  });

  it("repairs invalid JSON with a temperature 0 follow-up containing raw and issue", async () => {
    const llm = createFakeLlmClient(["this is not json", '{"name":"fixed","count":1}']);
    const result = await runPrompt(demoPrompt, { topic: "repair" }, { llm });

    expect(result.value).toEqual({ name: "fixed", count: 1 });
    expect(result.attempts).toBe(2);
    expect(result.repaired).toBe(true);
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 20, calls: 2 });

    expect(llm.requests).toHaveLength(2);
    const repair = llm.requests[1];
    expect(repair?.temperature).toBe(0);
    expect(repair?.prompt).toContain("Describe repair.");
    expect(repair?.prompt).toContain("this is not json");
    expect(repair?.prompt).toContain("Output is not valid JSON");
  });

  it("repairs schema validation failures", async () => {
    const llm = createFakeLlmClient(['{"name":"missing-count"}', '{"name":"ok","count":1}']);
    const result = await runPrompt(demoPrompt, { topic: "schema" }, { llm });
    expect(result.value).toEqual({ name: "ok", count: 1 });
    expect(result.attempts).toBe(2);
    expect(result.repaired).toBe(true);
    const repairPrompt = llm.requests[1]?.prompt ?? "";
    expect(repairPrompt).toContain("missing-count");
    expect(repairPrompt).toContain("count");
  });

  it("repairs semantic validation failures", async () => {
    const llm = createFakeLlmClient([
      '{"name":"semantic","count":-1}',
      '{"name":"semantic","count":2}',
    ]);
    const result = await runPrompt(
      demoPrompt,
      { topic: "semantic" },
      {
        llm,
        validate: (value) => (value.count < 0 ? ["count: must be non-negative"] : []),
      },
    );
    expect(result.value).toEqual({ name: "semantic", count: 2 });
    expect(result.attempts).toBe(2);
    expect(result.repaired).toBe(true);
    expect(llm.requests[1]?.prompt).toContain("count: must be non-negative");
  });

  it("falls back to a fresh retry when repair also fails", async () => {
    const llm = createFakeLlmClient([
      '{"name":"first"}',
      '{"name":"second"}',
      '{"name":"third","count":5}',
    ]);
    const result = await runPrompt(demoPrompt, { topic: "retry" }, { llm });

    expect(result.value).toEqual({ name: "third", count: 5 });
    expect(result.attempts).toBe(3);
    expect(result.repaired).toBe(true);
    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 30, calls: 3 });
    expect(llm.requests[1]?.temperature).toBe(0);
    expect(llm.requests[2]?.temperature).toBe(0);
    expect(llm.requests[2]?.prompt).toBe("Describe retry.");
  });

  it("throws PromptValidationError with last raw, issues and usage after all attempts fail", async () => {
    const llm = createFakeLlmClient(["bad one", "bad two", "bad three"]);
    let caught: unknown;
    try {
      await runPrompt(demoPrompt, { topic: "fail" }, { llm });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PromptValidationError);
    expect(caught).toBeInstanceOf(EkaError);
    const error = caught as PromptValidationError;
    expect(error.code).toBe("PLAN_PROMPT_INVALID");
    expect(error.raw).toBe("bad three");
    expect(error.issues.length).toBeGreaterThan(0);
    expect(error.issues[0]).toContain("Output is not valid JSON");
    expect(error.usage.calls).toBe(3);
    expect(error.attempts).toBe(3);
  });

  it("emits onAttempt for initial, repair and retry", async () => {
    const llm = createFakeLlmClient(["nope", "still nope", '{"name":"ok","count":1}']);
    const seen: Array<{ attempt: number; kind: string; raw: string; issues: string[] }> = [];
    const result = await runPrompt(
      demoPrompt,
      { topic: "attempts" },
      {
        llm,
        onAttempt: (info) => seen.push({ ...info }),
      },
    );
    expect(result.attempts).toBe(3);
    expect(seen.map((info) => [info.attempt, info.kind, info.raw])).toEqual([
      [1, "initial", "nope"],
      [2, "repair", "still nope"],
      [3, "retry", '{"name":"ok","count":1}'],
    ]);
    expect(seen[0]?.issues.length).toBeGreaterThan(0);
    expect(seen[2]?.issues).toEqual([]);
  });

  it("passes the abort signal through to the llm client", async () => {
    const controller = new AbortController();
    const seenSignals: Array<AbortSignal | undefined> = [];
    const llm: LlmClient = {
      async generateText(input) {
        seenSignals.push(input.signal);
        if (input.signal?.aborted) throw new Error("aborted by signal");
        return {
          text: '{"name":"ok","count":1}',
          usage: { inputTokens: 1, outputTokens: 1 },
          finishReason: "stop",
        };
      },
    };
    controller.abort();
    await expect(
      runPrompt(demoPrompt, { topic: "signal" }, { llm, signal: controller.signal }),
    ).rejects.toThrow("aborted by signal");
    expect(seenSignals[0]).toBe(controller.signal);
  });
});
