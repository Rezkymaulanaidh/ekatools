import { describe, expect, it } from "vitest";
import {
  detectModelVisionSupport,
  resolveVisionCapability,
  VISION_FAMILY_GUIDANCE,
} from "../src/vision";

describe("detectModelVisionSupport", () => {
  it("recognizes representative vision-capable model families", () => {
    for (const model of [
      "openai/gpt-4.1",
      "openai/gpt-4o-mini",
      "openai/o4-mini",
      "anthropic/claude-sonnet-4",
      "google/gemini-2.5-pro",
      "mistral/pixtral-large-latest",
      "meta-llama/llama-4-maverick",
      "qwen/qwen2.5-vl-72b-instruct",
      "ollama/llava",
      "ollama/minicpm-v",
      "ollama/internvl2",
      "microsoft/phi-4-multimodal-instruct",
    ]) {
      expect(detectModelVisionSupport(model), model).toBe(true);
    }
  });

  it("rejects known non-vision, empty, and custom model names", () => {
    for (const model of [
      "openai/gpt-3.5-turbo",
      "anthropic/claude-2",
      "custom/my-model",
      null,
      undefined,
      "",
    ]) {
      expect(detectModelVisionSupport(model), String(model)).toBe(false);
    }
  });
});

describe("resolveVisionCapability", () => {
  it("applies disabled, unresolved, enabled, detected, and unsupported precedence", () => {
    expect(resolveVisionCapability({ model: "openai/gpt-4.1", override: "disabled" })).toEqual({
      supported: false,
      reason: "override_disabled",
    });
    expect(resolveVisionCapability({ model: null, override: "disabled" })).toEqual({
      supported: false,
      reason: "override_disabled",
    });
    expect(resolveVisionCapability({ model: null, override: "auto" })).toEqual({
      supported: false,
      reason: "unresolved_model",
    });
    expect(resolveVisionCapability({ model: "custom/my-model", override: "enabled" })).toEqual({
      supported: true,
      reason: "override_enabled",
    });
    expect(resolveVisionCapability({ model: "openai/gpt-4.1", override: "auto" })).toEqual({
      supported: true,
      reason: "detected",
    });
    expect(resolveVisionCapability({ model: "custom/my-model", override: "auto" })).toEqual({
      supported: false,
      reason: "unsupported_model",
    });
  });

  it("exposes guidance for the recognized families", () => {
    expect(VISION_FAMILY_GUIDANCE.length).toBeGreaterThanOrEqual(8);
    expect(VISION_FAMILY_GUIDANCE.map((entry) => entry.family)).toContain("OpenAI");
    expect(VISION_FAMILY_GUIDANCE.map((entry) => entry.family)).toContain("Anthropic Claude");
  });
});
