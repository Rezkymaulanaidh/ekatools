import { EkaError } from "@ekatools/shared";
import { redactSecrets } from "../export/secret-scan";
import type { AgentPolicy, PolicyDecision } from "./runner";
import { resolveInsideWorktree } from "./tools";

export type { PolicyDecision };

export interface PolicyConfig {
  policy: {
    allow: string[];
    deny: string[];
    requireConfirmation: string[];
  };
  mode?: "strict" | "standard" | "permissive";
  knownSecrets?: string[];
}

const BUILTIN_DENY: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /(^|\s)sudo\s/, reason: "sudo is not allowed" },
  { pattern: /rm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+\/+/, reason: "rm -rf on / is not allowed" },
  {
    pattern: /rm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+~?\/?\s*$/,
    reason: "rm -rf on home is not allowed",
  },
  { pattern: /git\s+push\s+.*(-f|--force)/, reason: "force push is not allowed" },
  {
    pattern: /(curl|wget)\b[^|;]*\|\s*(ba)?sh\b/,
    reason: "piping curl/wget into a shell is not allowed",
  },
  { pattern: /mkfs(\.\w+)?\s/, reason: "mkfs is not allowed" },
  { pattern: /dd\s+.*of=\/dev\//, reason: "dd to a device is not allowed" },
  { pattern: /chmod\s+-R\s+777\s+\/(\s|$)/, reason: "chmod -R 777 / is not allowed" },
  { pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: "fork bomb is not allowed" },
  {
    pattern: /(printenv|echo)\s+\$?\w*(TOKEN|SECRET|PASSWORD|API_KEY|ACCESS_KEY)\w*/i,
    reason: "printing secret env vars is not allowed",
  },
];

const CONFIRMATION_BUILTIN: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /rm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+node_modules/,
    reason: "removing node_modules requires confirmation",
  },
  { pattern: /git\s+reset\s+--hard/, reason: "git reset --hard requires confirmation" },
];

function normalizeShellCommand(command: string): string {
  let normalized = "";
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index] ?? "";
    if (quote === "'") {
      if (character === "'") quote = null;
      else normalized += character;
      continue;
    }
    if (quote === '"') {
      if (character === '"') {
        quote = null;
        continue;
      }
      if (
        character === "\\" &&
        index + 1 < command.length &&
        '"\\$`'.includes(command[index + 1] ?? "")
      ) {
        index += 1;
        normalized += command[index] ?? "";
        continue;
      }
      normalized += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === "\\" && index + 1 < command.length) {
      index += 1;
      normalized += command[index] ?? "";
      continue;
    }
    normalized += character;
  }
  return normalized.replace(/\s+/g, " ").trim();
}

function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[^\\s]*")
    .replace(/\|/g, "\\|");
  return new RegExp(`(^|\\s)${escaped}(\\s|$)`);
}

function allowlistToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\|/g, "\\|");
  return new RegExp(`^${escaped}(?=\\s|$)`);
}

function splitCommandSegments(command: string): string[] {
  return command
    .split(/&&|\|\||;|\||\n/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

function classifySegment(segment: string, config: PolicyConfig): PolicyDecision {
  const normalized = normalizeShellCommand(segment);
  const denyPatterns = config.policy.deny.map(wildcardToRegExp);
  const allowPatterns = config.policy.allow.map(allowlistToRegExp);
  const confirmPatterns = config.policy.requireConfirmation.map(wildcardToRegExp);

  for (const { pattern, reason } of BUILTIN_DENY) {
    if (pattern.test(normalized)) return { decision: "deny", reason };
  }
  for (const pattern of denyPatterns) {
    if (pattern.test(normalized)) {
      return { decision: "deny", reason: `Command matches deny pattern` };
    }
  }
  for (const { pattern, reason } of CONFIRMATION_BUILTIN) {
    if (pattern.test(normalized)) return { decision: "ask", reason };
  }
  for (const pattern of confirmPatterns) {
    if (pattern.test(normalized)) {
      return { decision: "ask", reason: "Command requires user confirmation" };
    }
  }
  for (const pattern of allowPatterns) {
    if (pattern.test(normalized)) return { decision: "allow", reason: "Command is allowlisted" };
  }
  const mode = config.mode ?? "standard";
  if (mode === "strict") {
    return { decision: "deny", reason: "Command is not allowlisted and policy mode is strict" };
  }
  return {
    decision: "allow",
    reason:
      mode === "permissive"
        ? "Policy mode is permissive"
        : "No policy rule matched (standard mode)",
  };
}

function assertSafeInputPath(worktree: string, path: string): void {
  resolveInsideWorktree(worktree, path);
}

function pathFields(tool: string, input: Record<string, unknown>): string[] {
  const fields: string[] = [];
  if (typeof input.path === "string") fields.push(input.path);
  if (typeof input.cwd === "string") fields.push(input.cwd);
  if (tool === "edit_file" || tool === "write_file") {
    // path already covered
  }
  return fields;
}

export function evaluateToolCall(
  policy: AgentPolicy & { __config?: PolicyConfig },
  call: { tool: string; input: unknown },
  opts: { worktree?: string } = {},
): PolicyDecision {
  const config = policy.__config;
  if (!config) {
    return policy.evaluate(call);
  }
  const input = (call.input ?? {}) as Record<string, unknown>;
  if (call.tool === "run_command") {
    const command = typeof input.command === "string" ? input.command : "";
    const normalizedCommand = normalizeShellCommand(command);
    const timeout = typeof input.timeout === "number" ? input.timeout : undefined;
    if (timeout !== undefined && timeout > 300) {
      return { decision: "deny", reason: "Command timeout exceeds the 300s cap" };
    }
    for (const { pattern, reason } of BUILTIN_DENY) {
      if (pattern.test(command) || pattern.test(normalizedCommand)) {
        return { decision: "deny", reason };
      }
    }
    for (const segment of splitCommandSegments(command)) {
      const decision = classifySegment(segment, config);
      if (decision.decision !== "allow") return decision;
    }
    if (command.trim().length === 0) {
      return { decision: "deny", reason: "Empty command" };
    }
    return { decision: "allow", reason: "All command segments allowed" };
  }
  if (opts.worktree) {
    for (const path of pathFields(call.tool, input)) {
      try {
        assertSafeInputPath(opts.worktree, path);
      } catch (error) {
        const message = error instanceof EkaError ? error.message : "Path rejected";
        return { decision: "deny", reason: message };
      }
    }
  }
  return { decision: "allow", reason: "Tool allowed by policy" };
}

export function createPolicy(config: PolicyConfig): AgentPolicy & { __config: PolicyConfig } {
  const agentPolicy: AgentPolicy & { __config: PolicyConfig } = {
    __config: config,
    evaluate(call: { tool: string; input: unknown }): PolicyDecision {
      return evaluateToolCall(agentPolicy, call);
    },
  };
  return agentPolicy;
}

export function redactOutput(text: string, knownSecrets: string[] = []): string {
  return redactSecrets(text, knownSecrets);
}
