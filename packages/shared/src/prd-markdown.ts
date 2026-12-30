import { type PrdArtifact, prdSchema } from "./schemas/artifacts";

export interface PrdDigest {
  title: string;
  summary: string;
  outline: string[];
  requirementIds: string[];
  requirementCount: number;
}

export interface PrdRequirementSection {
  id: string;
  text: string;
}

const REQUIREMENT_ID = /R-\d{2,}/;

function asLegacyPrd(content: unknown): PrdArtifact | null {
  const parsed = prdSchema.safeParse(content);
  return parsed.success ? parsed.data : null;
}

/** Convert either a legacy JSON PRD or a Markdown PRD to Markdown. */
export function renderPrdAsMarkdown(content: unknown): string {
  if (typeof content === "string") return content.trim();
  const legacy = asLegacyPrd(content);
  if (!legacy) return "";
  const lines: string[] = [
    "# Product Requirements Document",
    "",
    "## Problem",
    legacy.problem,
    "",
    "## Users",
  ];
  for (const user of legacy.users) {
    lines.push("", `### ${user.persona}`);
    for (const need of user.needs) lines.push(`- ${need}`);
  }
  lines.push("", "## Jobs");
  for (const job of legacy.jobs) lines.push(`- **${job.id}** ${job.statement}`);
  lines.push("", "## Requirements");
  for (const requirement of legacy.requirements) {
    lines.push(
      "",
      `### ${requirement.id} ${requirement.statement}`,
      "",
      `**Priority:** P${requirement.priority}`,
      "",
      "**Acceptance criteria:**",
      ...requirement.acceptance.map((item) => `- ${item}`),
    );
  }
  lines.push("", "## Non-goals");
  if (legacy.non_goals.length === 0) lines.push("- None recorded.");
  for (const item of legacy.non_goals) lines.push(`- ${item}`);
  lines.push("", "## Open questions");
  if (legacy.open_questions.length === 0) lines.push("- None recorded.");
  for (const item of legacy.open_questions) lines.push(`- ${item}`);
  return lines.join("\n").trim();
}

function headingLevel(line: string): number {
  const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
  return match ? match[1]!.length : 0;
}

function headingText(line: string): string | null {
  const match = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
  return match ? match[1]!.trim() : null;
}

/** Extract requirement IDs from Markdown headings or legacy JSON requirements. */
export function extractPrdRequirementIds(content: unknown): string[] {
  if (typeof content !== "string") {
    const legacy = asLegacyPrd(content);
    return legacy ? legacy.requirements.map((requirement) => requirement.id) : [];
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    if (headingLevel(line) === 0) continue;
    const text = headingText(line) ?? "";
    const match = text.match(/^(R-\d{2,})\b/);
    if (match?.[1] && !seen.has(match[1])) {
      seen.add(match[1]);
      ids.push(match[1]);
    }
  }
  return ids;
}

/** Extract per-requirement section text for stale detection. */
export function extractPrdRequirements(content: unknown): PrdRequirementSection[] {
  if (typeof content !== "string") {
    const legacy = asLegacyPrd(content);
    return legacy
      ? legacy.requirements.map((requirement) => ({
          id: requirement.id,
          text: JSON.stringify(requirement),
        }))
      : [];
  }
  const lines = content.split(/\r?\n/);
  const sections: PrdRequirementSection[] = [];
  let current: { id: string; level: number; lines: string[] } | null = null;
  for (const line of lines) {
    const level = headingLevel(line);
    if (level > 0) {
      const text = headingText(line) ?? "";
      const match = text.match(/^(R-\d{2,})\b/);
      if (match?.[1]) {
        if (current) {
          sections.push({ id: current.id, text: current.lines.join("\n").trim() });
        }
        current = { id: match[1], level, lines: [line] };
        continue;
      }
      if (current && level <= current.level) {
        sections.push({ id: current.id, text: current.lines.join("\n").trim() });
        current = null;
        continue;
      }
    }
    if (current) current.lines.push(line);
  }
  if (current) {
    sections.push({ id: current.id, text: current.lines.join("\n").trim() });
  }
  return sections;
}

function cleanSummary(text: string): string {
  const plain = text
    .replace(/^[-*+]\s+/gm, "")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= 240) return plain;
  return `${plain.slice(0, 237).trimEnd()}...`;
}

function extractSummary(lines: string[]): string {
  const summaryHeadingIndex = lines.findIndex((line) => {
    const text = headingText(line);
    return /^(summary|overview|executive summary)$/i.test(text ?? "");
  });
  if (summaryHeadingIndex >= 0) {
    const level = headingLevel(lines[summaryHeadingIndex]!) ?? 2;
    const collected: string[] = [];
    for (let i = summaryHeadingIndex + 1; i < lines.length; i += 1) {
      const line = lines[i]!;
      const nextLevel = headingLevel(line);
      if (nextLevel > 0 && nextLevel <= level) break;
      if (line.trim().length > 0) collected.push(line);
      if (collected.join(" ").length > 300) break;
    }
    if (collected.length > 0) return cleanSummary(collected.join(" "));
  }
  let started = false;
  const paragraph: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!started) {
      if (trimmed.length === 0) continue;
      if (headingLevel(line) > 0) {
        started = true;
        continue;
      }
      started = true;
      paragraph.push(trimmed);
    } else if (trimmed.length === 0) {
      if (paragraph.length > 0) break;
    } else if (headingLevel(line) > 0) {
      break;
    } else {
      paragraph.push(trimmed);
    }
  }
  return cleanSummary(paragraph.join(" "));
}

/** Build a compact UI digest for a Markdown or legacy PRD. */
export function extractPrdDigest(content: unknown): PrdDigest {
  const markdown = renderPrdAsMarkdown(content);
  const lines = markdown.split(/\r?\n/);
  const titleLine = lines.find((line) => headingLevel(line) === 1);
  const title = titleLine
    ? (headingText(titleLine) ?? "Product Requirements Document")
    : "Product Requirements Document";
  const outline: string[] = [];
  for (const line of lines) {
    if (headingLevel(line) !== 2) continue;
    const text = headingText(line);
    if (text && !outline.includes(text)) outline.push(text);
  }
  const requirementIds = extractPrdRequirementIds(content);
  return {
    title,
    summary: extractSummary(lines) || "No summary yet.",
    outline,
    requirementIds,
    requirementCount: requirementIds.length,
  };
}

/** True when the value roughly contains a requirement id (used by task hints). */
export function hasRequirementId(value: string): boolean {
  return REQUIREMENT_ID.test(value);
}
