import { z } from "zod";

export const visionOverrideSchema = z.enum(["auto", "enabled", "disabled"]);
export type VisionOverride = z.infer<typeof visionOverrideSchema>;

export interface VisionFamilyGuidance {
  family: string;
  models: string;
}

export const VISION_FAMILY_GUIDANCE: readonly VisionFamilyGuidance[] = [
  { family: "OpenAI", models: "GPT-4o, GPT-4.1, GPT-4.5, GPT-5, and o3/o4 reasoning models" },
  { family: "Anthropic Claude", models: "Claude 3 and Claude 4 families" },
  { family: "Google", models: "Gemini 1.5+ and vision-capable Gemma 3 variants" },
  { family: "Mistral", models: "Pixtral and Mistral Small 3.1+" },
  { family: "Meta Llama", models: "Llama 4 and Llama 3.2 Vision" },
  { family: "Qwen", models: "Qwen VL model names" },
  { family: "LLaVA", models: "LLaVA family" },
  { family: "MiniCPM-V", models: "MiniCPM-V family" },
  { family: "InternVL", models: "InternVL family" },
  { family: "Microsoft Phi", models: "Phi multimodal and Phi vision variants" },
];

function matchesNumberedFamily(
  name: string,
  family: RegExp,
  accept: (major: number, minor: number) => boolean,
): boolean {
  const match = name.match(family);
  if (!match) return false;
  const major = Number(match[1] ?? 0);
  const minor = Number(match[2] ?? 0);
  return accept(major, minor);
}

export function detectModelVisionSupport(model: string | null | undefined): boolean {
  if (!model) return false;
  const name = model.trim().toLowerCase();
  if (name.length === 0) return false;

  if (/(?:^|[/_.-])gpt-(?:4o|4\.1|4\.5|5)(?:$|[-_.])/.test(name)) return true;
  if (/(?:^|[/_.-])o[34](?:$|[-_.])/.test(name)) return true;

  if (name.includes("claude") && /(?:^|[-_.])(?:3|4)(?:\.\d+)?(?:$|[-_.])/.test(name)) {
    return true;
  }

  if (
    matchesNumberedFamily(name, /gemini[-_.]?(\d+)(?:\.(\d+))?/, (major, minor) => {
      return major > 1 || (major === 1 && minor >= 5);
    })
  ) {
    return true;
  }
  if (/gemma[-_.]?3(?:$|[-_.])/.test(name) && !/gemma[-_.]?3[-_.]1b(?:$|[-_.])/.test(name)) {
    return true;
  }

  if (name.includes("pixtral")) return true;
  if (
    matchesNumberedFamily(name, /mistral[-_.]small[-_.](\d+)(?:\.(\d+))?/, (major, minor) => {
      return major > 3 || (major === 3 && minor >= 1);
    })
  ) {
    return true;
  }

  if (/llama[-_.]?4(?:$|[-_.])/.test(name)) return true;
  if (/(?:^|[:/_ .-])llama[-_.]?3\.2[-_.]?\w*vl|llama[-_.]?3\.2.*vision/.test(name)) return true;

  if (name.includes("qwen") && /(?:^|[-_.])vl(?:$|[-_.])/.test(name)) return true;
  if (name.includes("llava")) return true;
  if (/minicpm[-_.]?v/.test(name)) return true;
  if (name.includes("internvl")) return true;
  if (name.includes("phi") && /vision|multimodal/.test(name)) return true;

  if (/(?:^|[/_.-])vision(?:$|[-_.])/.test(name)) return true;
  if (/(?:^|[/_.-])vl(?:$|[-_.])/.test(name)) return true;
  return false;
}

export function resolveVisionCapability(input: {
  model: string | null;
  override: VisionOverride;
}): {
  supported: boolean;
  reason:
    | "detected"
    | "override_enabled"
    | "override_disabled"
    | "unsupported_model"
    | "unresolved_model";
} {
  if (input.override === "disabled") {
    return { supported: false, reason: "override_disabled" };
  }
  const model = input.model?.trim() ?? "";
  if (model.length === 0) {
    return { supported: false, reason: "unresolved_model" };
  }
  if (input.override === "enabled") {
    return { supported: true, reason: "override_enabled" };
  }
  if (detectModelVisionSupport(model)) {
    return { supported: true, reason: "detected" };
  }
  return { supported: false, reason: "unsupported_model" };
}
