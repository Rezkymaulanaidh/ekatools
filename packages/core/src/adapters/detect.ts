import { EkaError } from "@ekatools/shared";
import type { AdapterId, AdapterInfo, BuiltinAdapterId } from "./types";

export type { AdapterId, AdapterInfo, BuiltinAdapterId };

export const BUILTIN_ADAPTER_IDS: readonly BuiltinAdapterId[] = [
  "opencode",
  "claude-code",
  "cursor",
  "aider",
];

export interface AdapterSpec {
  id: AdapterId;
  binary: string;
  installHint: string;
  /** Required flags verified against `--help`; empty when the adapter has no probe. */
  flagProbes: string[][];
}

export const ADAPTER_SPECS: Record<BuiltinAdapterId, AdapterSpec> = {
  opencode: {
    id: "opencode",
    binary: "opencode",
    installHint: "npm i -g opencode-ai",
    flagProbes: [],
  },
  "claude-code": {
    id: "claude-code",
    binary: "claude",
    installHint: "npm i -g @anthropic-ai/claude-code",
    flagProbes: [["--output-format", "stream-json"]],
  },
  cursor: {
    id: "cursor",
    binary: "cursor-agent",
    installHint: "curl -fsSL https://cursor.com/install.sh | bash",
    flagProbes: [["--output-format", "stream-json"]],
  },
  aider: {
    id: "aider",
    binary: "aider",
    installHint: "pip install aider-chat",
    flagProbes: [],
  },
};

export const ADAPTER_IDS = Object.keys(ADAPTER_SPECS) as AdapterId[];

export interface DetectOptions {
  /** PATH used for lookup; defaults to process.env.PATH. */
  pathEnv?: string;
}

function which(binary: string, pathEnv: string | undefined): string | null {
  const proc = Bun.which(binary, { PATH: pathEnv ?? process.env.PATH ?? "" });
  return proc ?? null;
}

function probeVersion(binary: string, pathEnv: string | undefined): string | null {
  const proc = Bun.spawnSync([binary, "--version"], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: { PATH: pathEnv ?? process.env.PATH ?? "", HOME: process.env.HOME ?? "/tmp" },
    timeout: 10_000,
  });
  const out = proc.stdout?.toString().trim() ?? "";
  if (out.length > 0) return out;
  return proc.stderr?.toString().trim() ?? null;
}

function probeFlag(binary: string, flag: string[], pathEnv: string | undefined): boolean {
  const proc = Bun.spawnSync([binary, "--help"], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: { PATH: pathEnv ?? process.env.PATH ?? "", HOME: process.env.HOME ?? "/tmp" },
    timeout: 10_000,
  });
  const out = `${proc.stdout?.toString() ?? ""}${proc.stderr?.toString() ?? ""}`;
  return flag.every((part) => out.includes(part));
}

export function flagsFor(spec: AdapterSpec, supported: boolean): string[] {
  if (!supported) return [];
  return spec.flagProbes.map((flag) => flag.join(" "));
}

function builtinAdapterSpec(id: AdapterId): AdapterSpec {
  const spec = (ADAPTER_SPECS as Record<string, AdapterSpec | undefined>)[id];
  if (spec === undefined) {
    throw new EkaError("ADAPTER_NOT_FOUND", `Adapter "${id}" is not registered`, {
      details: { adapter: id },
      remediation: "Run `eka adapters` to list available adapters.",
    });
  }
  return spec;
}

export async function detectAdapter(
  id: AdapterId,
  options: DetectOptions = {},
): Promise<AdapterInfo> {
  const spec = builtinAdapterSpec(id);
  const found = which(spec.binary, options.pathEnv);
  if (!found) {
    return {
      id,
      binary: spec.binary,
      available: false,
      version: null,
      flags: [],
      installHint: spec.installHint,
    };
  }
  const version = probeVersion(spec.binary, options.pathEnv);
  const supportedFlags: string[] = [];
  for (const flag of spec.flagProbes) {
    if (probeFlag(spec.binary, flag, options.pathEnv)) supportedFlags.push(flag.join(" "));
  }
  return {
    id,
    binary: spec.binary,
    available: true,
    version,
    flags: supportedFlags,
    installHint: spec.installHint,
  };
}

export async function detectAllAdapters(options: DetectOptions = {}): Promise<AdapterInfo[]> {
  return Promise.all(ADAPTER_IDS.map((id) => detectAdapter(id, options)));
}

export async function requireAdapter(
  id: AdapterId,
  options: DetectOptions = {},
): Promise<AdapterInfo> {
  const spec = builtinAdapterSpec(id);
  const info = await detectAdapter(id, options);
  if (!info.available) {
    throw new EkaError(
      "ADAPTER_NOT_FOUND",
      `Adapter "${id}" is not installed: ${spec.binary} not found on PATH. Install it with: ${spec.installHint}`,
      {
        details: { adapter: id, binary: spec.binary },
        remediation: spec.installHint,
      },
    );
  }
  const missing = spec.flagProbes.filter((flag) => !info.flags.includes(flag.join(" ")));
  if (missing.length > 0) {
    const version = info.version ?? "unknown";
    throw new EkaError(
      "unsupported_version",
      `Adapter "${id}" (${version}) does not support required flags: ${missing
        .map((flag) => flag.join(" "))
        .join(", ")}`,
      {
        details: { adapter: id, binary: spec.binary, version, missingFlags: missing },
        remediation: spec.installHint,
      },
    );
  }
  return info;
}
