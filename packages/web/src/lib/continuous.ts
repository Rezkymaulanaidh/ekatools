import type { ContinuousStatusDto } from "@ekatools/shared";

export function continuousStateLabel(state: ContinuousStatusDto["state"]): string {
  if (state === "running") return "Running";
  if (state === "paused") return "Paused";
  return "Stopped";
}

export function describeContinuousStatus(status: ContinuousStatusDto): string {
  return `${continuousStateLabel(status.state)} · ${status.activeRunIds.length} active, ${status.queuedRunIds.length} queued, ${status.readyTaskIds.length} ready`;
}

export function continuousStopConfirmationMessage(projectName: string): string {
  return `Stop continuous mode for ${projectName}? Queued continuous runs will be cancelled. Active runs keep running. Manual queued runs are not cancelled.`;
}
