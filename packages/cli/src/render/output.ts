import type { InitProjectResult, ProviderKeyStatus } from "@ekatools/core";
import type { DoctorReport, ExportResult, PlanResult } from "@ekatools/shared";

export function formatInitHuman(result: InitProjectResult): string {
  const { project, detection, gitignoreUpdated } = result;
  const git = detection.git.isRepo
    ? `repository (${detection.git.branch ?? "detached"}${detection.git.dirty ? ", dirty" : ""})`
    : "not a git repository";
  return [
    `✓ Initialized ${project.name} at ${project.rootPath}`,
    `  Project ID: ${project.id}`,
    ...(result.template
      ? [`  Template: ${result.template.name} (${result.template.id} v${result.template.version})`]
      : []),
    `  Output language: ${project.outputLanguage}`,
    `  Framework: ${detection.framework}`,
    `  Package manager: ${detection.packageManager ?? "none"}`,
    `  Test runner: ${detection.testRunner ?? "none"}`,
    `  Git: ${git}`,
    `  .gitignore: ${gitignoreUpdated ? "updated" : "already configured"}`,
  ].join("\n");
}

export function formatDoctorHuman(report: DoctorReport): string {
  const lines: string[] = [];
  for (const check of report.checks) {
    const symbol = check.status === "ok" ? "✓" : check.status === "warn" ? "!" : "✗";
    lines.push(`${symbol} ${check.label}: ${check.detail}`);
    if (check.remediation) {
      lines.push(`  Remediation: ${check.remediation}`);
    }
  }
  if (report.fixes && report.fixes.length > 0) {
    lines.push("Applied fixes:");
    for (const fix of report.fixes) {
      lines.push(`  ✓ ${fix}`);
    }
  }
  lines.push(report.ok ? "All required checks passed." : "Doctor found failing checks.");
  return lines.join("\n");
}

export function formatPlanHuman(result: PlanResult): string {
  const totalTokens = result.usage.promptTokens + result.usage.outputTokens;
  const cost =
    result.usage.costUsd === null ? "not reported" : `$${result.usage.costUsd.toFixed(4)}`;
  const lines = [
    `✓ PRD v${result.artifacts.prd.currentVersion}`,
    `✓ Stack v${result.artifacts.stack.currentVersion}`,
    `✓ Tasks ${result.tasks.length}`,
    `Model: ${result.model}`,
  ];
  if (!result.generated) {
    lines.push("Plan already complete; no new artifacts were generated.");
  }
  lines.push(`Usage: ${result.usage.calls} calls, ${totalTokens} tokens, ${cost}`);
  return lines.join("\n");
}

export function formatExportHuman(result: ExportResult): string {
  const header = result.dryRun
    ? `Export (${result.format}) dry run: ${result.files.length} file(s)`
    : `Export (${result.format}) complete: ${result.files.length} file(s)`;
  const lines = [header];
  for (const file of result.files) {
    lines.push(`  ${result.dryRun ? "[dry run] " : ""}${file.path} (${file.bytes} bytes)`);
  }
  return lines.join("\n");
}

export function formatProviderStatusHuman(statuses: ProviderKeyStatus[]): string {
  return statuses
    .map((status) => {
      if (status.configured) {
        return `✓ ${status.provider}: configured (${status.masked}, source ${status.source})`;
      }
      return `! ${status.provider}: missing (${status.envKey})`;
    })
    .join("\n");
}
