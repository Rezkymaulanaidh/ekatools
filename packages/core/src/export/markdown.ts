import {
  prdSchema,
  renderPrdAsMarkdown,
  type StackArtifact,
  type TasksArtifact,
} from "@ekatools/shared";
import { taskGraphMermaid } from "../planning/graph";
import { upsertManagedBlock } from "./managed-block";

function bulletList(items: string[], emptyText = "None."): string {
  if (items.length === 0) return emptyText;
  return items.map((item) => `- ${item}`).join("\n");
}

export function renderPrdMarkdown(content: unknown): string {
  if (typeof content === "string") return content;
  const parsed = prdSchema.safeParse(content);
  if (!parsed.success) return renderPrdAsMarkdown(content);
  const prd = parsed.data;
  const lines: string[] = ["# Product Requirements Document", "", `Version: ${prd.version}`, ""];
  lines.push("## Problem", "", prd.problem, "");

  lines.push("## Users", "");
  for (const user of prd.users) {
    lines.push(`- **${user.persona}**`);
    for (const need of user.needs) lines.push(`  - ${need}`);
  }
  lines.push("");

  lines.push("## Jobs", "");
  for (const job of prd.jobs) lines.push(`- **${job.id}** ${job.statement}`);
  lines.push("");

  lines.push("## Requirements", "");
  for (const requirement of prd.requirements) {
    lines.push(`### ${requirement.id}: ${requirement.statement}`, "");
    lines.push(`- Priority: ${requirement.priority}`);
    lines.push("- Acceptance criteria:");
    for (const criterion of requirement.acceptance) {
      lines.push(`  - [ ] ${criterion}`);
    }
    lines.push("");
  }

  lines.push("## Non-goals", "", bulletList(prd.non_goals), "");
  lines.push("## Open questions", "", bulletList(prd.open_questions), "");

  return lines.join("\n");
}

export function renderStackMarkdown(stack: StackArtifact): string {
  const lines: string[] = [
    "# Technical Stack",
    "",
    `Version: ${stack.version}`,
    "",
    "## Primary stack",
    "",
    "| Layer | Choice |",
    "| --- | --- |",
    `| Runtime | ${stack.primary.runtime} |`,
    `| Framework | ${stack.primary.framework} |`,
    `| UI | ${stack.primary.ui} |`,
    `| Database | ${stack.primary.db} |`,
    `| Deploy | ${stack.primary.deploy} |`,
    "",
    "## Rationale",
    "",
  ];
  for (const item of stack.rationale) lines.push(`- **${item.choice}**: ${item.why}`);
  lines.push("", "## Alternatives considered", "");
  for (const item of stack.alternatives) lines.push(`- **${item.choice}**: ${item.why_not}`);
  lines.push("", "## Risks", "", bulletList(stack.risks), "");
  lines.push("## Install", "", "```bash");
  for (const command of stack.install) lines.push(command);
  lines.push("```", "");
  return lines.join("\n");
}

export function renderTasksMarkdown(tasks: TasksArtifact, opts: { title?: string } = {}): string {
  const lines: string[] = [`# ${opts.title ?? "Implementation Tasks"}`, ""];

  for (const task of tasks.tasks) {
    lines.push(
      `- [ ] **${task.id}** ${task.title}`,
      `  - Priority: ${task.priority}`,
      `  - Estimate runs: ${task.estimateRuns}`,
      `  - Depends on: ${task.dependsOn.length > 0 ? task.dependsOn.join(", ") : "None"}`,
      `  - Requirements: ${
        task.requirementIds.length > 0 ? task.requirementIds.join(", ") : "None"
      }`,
      `  - Description: ${task.description.trim()}`,
      "  - Acceptance criteria:",
    );
    for (const criterion of task.acceptance) lines.push(`    - [ ] ${criterion}`);
    lines.push(
      `  - Files hint: ${task.filesHint.length > 0 ? task.filesHint.join(", ") : "None"}`,
      "",
    );
  }

  lines.push("## Task graph", "", "```mermaid", taskGraphMermaid(tasks.tasks), "```", "");
  return lines.join("\n");
}

export function renderPlanReadme(existing: string | null): string {
  const body = [
    "## Plan Artifacts",
    "",
    "- [PRD](./prd.md)",
    "- [Stack](./stack.md)",
    "- [Tasks](./tasks.md)",
  ].join("\n");
  return upsertManagedBlock(existing ?? "", "plan", body);
}
