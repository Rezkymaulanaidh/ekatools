/** Deploy UI helpers: provider labels, status styles, log grouping and masking. */

export type DeployProviderId = "vercel" | "netlify" | "cloudflare";

export interface DeployProviderOption {
  id: DeployProviderId;
  label: string;
}

/** Providers in the order the UI offers them (plan.md §21.1). */
export const DEPLOY_PROVIDERS: readonly DeployProviderOption[] = [
  { id: "vercel", label: "Vercel" },
  { id: "netlify", label: "Netlify" },
  { id: "cloudflare", label: "Cloudflare Pages" },
];

export const DEPLOY_ENVIRONMENTS = ["production", "preview", "development"] as const;

export type DeployEnvironment = (typeof DEPLOY_ENVIRONMENTS)[number];

/** Production deploys are labeled prominently and get the strongest confirmation. */
export const PRODUCTION_ENVIRONMENT: DeployEnvironment = "production";

export function providerLabel(provider: string): string {
  return DEPLOY_PROVIDERS.find((option) => option.id === provider)?.label ?? provider;
}

/** Badge classes for a deployment status: pending work is warn, success ok, dead ends danger. */
export function deploymentStatusStyle(status: string): string {
  if (status === "ready") {
    return "border-status-ok-border bg-status-ok-bg text-status-ok-text";
  }
  if (status === "failed" || status === "cancelled") {
    return "border-status-danger-border bg-status-danger-bg text-status-danger-text";
  }
  if (status === "queued" || status === "building") {
    return "border-status-warn-border bg-status-warn-bg text-status-warn-text";
  }
  return "border-status-neutral-border bg-status-neutral-bg text-status-neutral-text";
}

const DASH = "—";

function parseTimestamp(value: string): number | null {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Human duration between two ISO timestamps, e.g. `42s`, `2m 05s`, `1h 03m`.
 * Unfinished, invalid or negative spans render as an em dash.
 */
export function formatDeployDuration(startedAt: string | null, finishedAt: string | null): string {
  if (startedAt === null || finishedAt === null) return DASH;
  const start = parseTimestamp(startedAt);
  const end = parseTimestamp(finishedAt);
  if (start === null || end === null || end < start) return DASH;
  const totalSeconds = Math.floor((end - start) / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

const FULL_MASK_THRESHOLD = 8;

/**
 * Never show a full secret: short values become all stars, longer values keep
 * only the first and last four characters.
 */
export function maskEnvValue(value: string): string {
  if (value.length === 0) return "";
  if (value.length <= FULL_MASK_THRESHOLD) return "*".repeat(value.length);
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export type DeployLogPhase = "build" | "upload" | "system";

export interface DeployLogGroup {
  phase: DeployLogPhase;
  lines: string[];
}

function phaseOf(line: string): DeployLogPhase {
  const normalized = line.trim().toLowerCase();
  if (normalized.startsWith("[build]") || normalized.startsWith("build")) return "build";
  if (normalized.startsWith("[upload]") || normalized.startsWith("upload")) return "upload";
  return "system";
}

/** Split a deploy log into consecutive phase runs (build / upload / system). */
export function groupLogLines(lines: readonly string[]): DeployLogGroup[] {
  const groups: DeployLogGroup[] = [];
  for (const line of lines) {
    const phase = phaseOf(line);
    const last = groups[groups.length - 1];
    if (last !== undefined && last.phase === phase) {
      last.lines.push(line);
      continue;
    }
    groups.push({ phase, lines: [line] });
  }
  return groups;
}

const URL_PATTERN = /https?:\/\/[^\s"'<>]+/;

/** First http(s) URL in provider CLI output, with trailing punctuation trimmed. */
export function parseDeployUrl(text: string): string | null {
  const match = URL_PATTERN.exec(text);
  const raw = match?.[0];
  if (raw === undefined) return null;
  const trimmed = raw.replace(/[.,;:!?)\]]+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}
