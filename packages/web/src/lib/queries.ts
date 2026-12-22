import type {
  ApproveTaskRequest,
  ApproveTaskResponse,
  ArtifactDto,
  ArtifactVersionMeta,
  AuditEventDto,
  DetectionReport,
  ExportResult,
  PlanResult,
  ProjectConfig,
  ProjectDto,
  RejectTaskRequest,
  RejectTaskResponse,
  RequestChangesRequest,
  RequestChangesResponse,
  RunDto,
  RunEvent,
  StartRunRequest,
  StartRunResponse,
  StartTaskResponse,
  TaskBoard,
  TaskDiff,
  TaskDto,
} from "@ekatools/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { AdaptersResponse } from "./adapters";
import { ApiError, apiFetch, getSessionToken } from "./api";

export interface HealthResponse {
  status: "ok";
  name: string;
  version: string;
  schemaVersion: number;
}

export interface ProjectsResponse {
  projects: ProjectDto[];
}

export interface ProjectResponse {
  project: ProjectDto;
  config: ProjectConfig;
}

export interface ArtifactsResponse {
  artifacts: ArtifactDto[];
}

export interface TasksResponse {
  tasks: TaskDto[];
}

export interface ArtifactDetailsResponse {
  artifact: ArtifactDto;
  versions: ArtifactVersionMeta[];
}

export interface ArtifactVersionResponse {
  meta: ArtifactVersionMeta;
  content: unknown;
}

export interface ArtifactMutationResult {
  artifact: ArtifactDto;
  tasks: TaskDto[];
  staleTaskIds: string[];
}

export interface CreateProjectRequest {
  name: string;
  idea?: string;
  path?: string;
  outputLanguage?: "en" | "id" | "auto";
}

export interface CreateProjectResponse {
  project: ProjectDto;
  detection: DetectionReport;
  config: ProjectConfig;
}

export type UpdateConfigRequest = Partial<Omit<ProjectConfig, "schemaVersion" | "id">>;

export interface PlanVariables {
  model?: string;
  regenerate?: boolean;
  idea?: string;
}

export interface UpdateArtifactVariables {
  artifactId: string;
  content: unknown;
}

export interface RegenerateArtifactVariables {
  artifactId: string;
  model?: string;
}

export interface ExportVariables {
  format: "markdown" | "json";
  outDir?: string;
  dryRun?: boolean;
}

export function useHealth() {
  return useQuery({
    queryKey: ["health"],
    queryFn: () => apiFetch<HealthResponse>("/health"),
  });
}

export function useProjects() {
  const enabled = getSessionToken() !== null;
  return useQuery({
    queryKey: ["projects"],
    queryFn: () => apiFetch<ProjectsResponse>("/projects"),
    enabled,
  });
}

export function useProject(projectId: string | null | undefined) {
  const id = projectId ?? "";
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["project", id],
    queryFn: () => apiFetch<ProjectResponse>(`/projects/${encodeURIComponent(id)}`),
    enabled,
  });
}

export function useArtifacts(projectId: string | null | undefined) {
  const id = projectId ?? "";
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["artifacts", id],
    queryFn: () => apiFetch<ArtifactsResponse>(`/projects/${encodeURIComponent(id)}/artifacts`),
    enabled,
  });
}

export function useTasks(projectId: string | null | undefined) {
  const id = projectId ?? "";
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["tasks", id],
    queryFn: () => apiFetch<TasksResponse>(`/projects/${encodeURIComponent(id)}/tasks`),
    enabled,
  });
}

export function useConfig() {
  const enabled = getSessionToken() !== null;
  return useQuery({
    queryKey: ["config"],
    queryFn: () => apiFetch<{ config: ProjectConfig }>("/config"),
    enabled,
  });
}

export function useArtifactDetails(artifactId: string | null | undefined) {
  const id = artifactId ?? "";
  const enabled = Boolean(artifactId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["artifact", id],
    queryFn: () => apiFetch<ArtifactDetailsResponse>(`/artifacts/${encodeURIComponent(id)}`),
    enabled,
  });
}

export function usePlanMutation(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: PlanVariables) =>
      apiFetch<PlanResult>(`/projects/${encodeURIComponent(projectId)}/plan`, {
        method: "POST",
        body: variables,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        queryClient.invalidateQueries({ queryKey: ["project", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["artifacts", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["artifact"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks", projectId] }),
      ]);
    },
  });
}

export function useUpdateArtifactMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: UpdateArtifactVariables) =>
      apiFetch<ArtifactMutationResult>(`/artifacts/${encodeURIComponent(variables.artifactId)}`, {
        method: "PUT",
        body: { content: variables.content },
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["artifacts"] }),
        queryClient.invalidateQueries({ queryKey: ["artifact"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
      ]);
    },
  });
}

export function useRegenerateArtifactMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: RegenerateArtifactVariables) =>
      apiFetch<ArtifactMutationResult>(
        `/artifacts/${encodeURIComponent(variables.artifactId)}/regenerate`,
        {
          method: "POST",
          body: variables.model !== undefined ? { model: variables.model } : {},
        },
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["artifacts"] }),
        queryClient.invalidateQueries({ queryKey: ["artifact"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
      ]);
    },
  });
}

export function useExportMutation() {
  return useMutation({
    mutationFn: (variables: ExportVariables) =>
      apiFetch<ExportResult>("/export", { method: "POST", body: variables }),
  });
}

export function useUpdateConfigMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: UpdateConfigRequest) =>
      apiFetch<{ config: ProjectConfig }>("/config", { method: "PUT", body: patch }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["config"] }),
        queryClient.invalidateQueries({ queryKey: ["project"] }),
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
      ]);
    },
  });
}

export function useCreateProjectMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateProjectRequest) =>
      apiFetch<CreateProjectResponse>("/projects", { method: "POST", body: input }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });
}

export interface BoardResponse {
  board: TaskBoard;
}

export function useBoard(projectId: string | null | undefined) {
  const id = projectId ?? "";
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["board", id],
    queryFn: () => apiFetch<TaskBoard>(`/projects/${encodeURIComponent(id)}/board`),
    enabled,
    refetchInterval: 5000,
  });
}

export function useTaskDiff(taskId: string | null | undefined, enabled = true) {
  const id = taskId ?? "";
  return useQuery({
    queryKey: ["task-diff", id],
    queryFn: () => apiFetch<TaskDiff>(`/tasks/${encodeURIComponent(id)}/diff`),
    enabled: Boolean(taskId) && enabled,
  });
}

export interface AuditResponse {
  events: AuditEventDto[];
}

export function useTaskAudit(taskId: string | null | undefined) {
  const id = taskId ?? "";
  return useQuery({
    queryKey: ["task-audit", id],
    queryFn: () => apiFetch<AuditResponse>(`/tasks/${encodeURIComponent(id)}/audit`),
    enabled: Boolean(taskId),
  });
}

export interface StartTaskVariables {
  taskId: string;
  base?: string;
}

export interface StartRunVariables {
  taskId: string;
  request: StartRunRequest;
}

export function useStartTask(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: StartTaskVariables) =>
      apiFetch<StartTaskResponse>(`/tasks/${encodeURIComponent(variables.taskId)}/start`, {
        method: "POST",
        body: variables.base !== undefined ? { base: variables.base } : {},
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["board", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["task-diff"] }),
        queryClient.invalidateQueries({ queryKey: ["task-audit"] }),
      ]);
    },
  });
}

export interface ApproveTaskVariables {
  taskId: string;
  request: ApproveTaskRequest;
}

export function useApproveTask(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: ApproveTaskVariables) =>
      apiFetch<ApproveTaskResponse>(`/tasks/${encodeURIComponent(variables.taskId)}/approve`, {
        method: "POST",
        body: variables.request,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["board", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["task-diff"] }),
        queryClient.invalidateQueries({ queryKey: ["task-audit"] }),
      ]);
    },
  });
}

export interface RejectTaskVariables {
  taskId: string;
  request: RejectTaskRequest;
}

export function useRejectTask(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: RejectTaskVariables) =>
      apiFetch<RejectTaskResponse>(`/tasks/${encodeURIComponent(variables.taskId)}/reject`, {
        method: "POST",
        body: variables.request,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["board", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["task-diff"] }),
        queryClient.invalidateQueries({ queryKey: ["task-audit"] }),
      ]);
    },
  });
}

export interface RequestChangesVariables {
  taskId: string;
  request: RequestChangesRequest;
}
export function useRequestChanges(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: RequestChangesVariables) =>
      apiFetch<RequestChangesResponse>(
        `/tasks/${encodeURIComponent(variables.taskId)}/request-changes`,
        { method: "POST", body: variables.request },
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["board", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["task-diff"] }),
        queryClient.invalidateQueries({ queryKey: ["task-audit"] }),
      ]);
    },
  });
}

export interface RunEventRecord {
  runId: string;
  seq: number;
  type: string;
  event: RunEvent;
}

export interface RunEventsState {
  events: RunEvent[];
  status: "connecting" | "live" | "done" | "error";
  error: string | null;
}

const TERMINAL_EVENT_TYPES = new Set(["run.finished", "run.failed", "run.cancelled"]);

function parseSseChunk(buffer: string): {
  frames: Array<{ event: string | null; id: string | null; data: string }>;
  rest: string;
} {
  const frames: Array<{ event: string | null; id: string | null; data: string }> = [];
  let rest = buffer;
  let separator = rest.indexOf("\n\n");
  while (separator !== -1) {
    const rawFrame = rest.slice(0, separator);
    rest = rest.slice(separator + 2);
    let event: string | null = null;
    let id: string | null = null;
    const dataLines: string[] = [];
    for (const line of rawFrame.split("\n")) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("id:")) id = line.slice(3).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) frames.push({ event, id, data: dataLines.join("\n") });
    separator = rest.indexOf("\n\n");
  }
  return { frames, rest };
}

export function useRunEvents(runId: string | null | undefined): RunEventsState {
  const id = runId ?? "";
  const enabled = Boolean(runId) && getSessionToken() !== null;
  const [state, setState] = useState<RunEventsState>({
    events: [],
    status: enabled ? "connecting" : "done",
    error: null,
  });

  useEffect(() => {
    if (!enabled || id.length === 0) {
      setState({ events: [], status: "done", error: null });
      return;
    }
    const controller = new AbortController();
    let buffer = "";
    let cancelled = false;

    const run = async () => {
      try {
        const token = getSessionToken();
        const response = await fetch(`/api/runs/${encodeURIComponent(id)}/events`, {
          headers: token !== null ? { Authorization: `Bearer ${token}` } : {},
          signal: controller.signal,
        });
        if (!response.ok || response.body === null) {
          setState({
            events: [],
            status: "error",
            error: `Run stream failed with status ${response.status}`,
          });
          return;
        }
        setState((prev) => ({ ...prev, status: "live" }));
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read();
          if (done || cancelled) break;
          buffer += decoder.decode(value, { stream: true });
          const { frames, rest } = parseSseChunk(buffer);
          buffer = rest;
          if (frames.length === 0) continue;
          setState((prev) => {
            const events = [...prev.events];
            let status: RunEventsState["status"] = "live";
            for (const frame of frames) {
              try {
                const parsed = JSON.parse(frame.data) as RunEvent;
                events.push(parsed);
                if (TERMINAL_EVENT_TYPES.has(parsed.type)) status = "done";
              } catch {
                // Skip malformed frames; the server controls the format.
              }
            }
            return { events, status, error: null };
          });
          if (
            frames.some((frame) => frame.event !== null && TERMINAL_EVENT_TYPES.has(frame.event))
          ) {
            controller.abort();
            break;
          }
        }
      } catch (error) {
        if (!cancelled && !(error instanceof DOMException && error.name === "AbortError")) {
          setState({
            events: [],
            status: "error",
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [enabled, id]);

  return state;
}

export interface RunResponse {
  run: RunDto;
}

export function useRun(runId: string | null | undefined) {
  const id = runId ?? "";
  const enabled = Boolean(runId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["run", id],
    queryFn: () => apiFetch<RunResponse>(`/runs/${encodeURIComponent(id)}`),
    enabled,
  });
}

export function useStartRun(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: StartRunVariables) =>
      apiFetch<StartRunResponse>(`/tasks/${encodeURIComponent(variables.taskId)}/run`, {
        method: "POST",
        body: variables.request,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["runs"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["board", projectId] }),
      ]);
    },
  });
}

export function useAdapters() {
  return useQuery({
    queryKey: ["adapters"],
    queryFn: () => apiFetch<AdaptersResponse>("/adapters"),
  });
}

export interface AdapterAckVariables {
  projectId: string;
  acknowledged: boolean;
}

export function useAdapterAck(_projectId: string) {
  return useMutation({
    mutationFn: (variables: AdapterAckVariables) =>
      apiFetch<{ ok: boolean }>(
        `/projects/${encodeURIComponent(variables.projectId)}/adapter-ack`,
        { method: "POST", body: { acknowledged: variables.acknowledged } },
      ),
  });
}

export function useCancelRun() {
  return useMutation({
    mutationFn: (runId: string) =>
      apiFetch<{ runId: string; status: string }>(`/runs/${encodeURIComponent(runId)}/cancel`, {
        method: "POST",
        body: {},
      }),
  });
}

export interface PreviewDto {
  id: string;
  taskId: string;
  port: number;
  url: string;
  status: "starting" | "ready" | "stopping" | "stopped" | "crashed";
  framework: string;
  startedAt: string;
  lastActivityAt: string;
}

export interface PreviewsResponse {
  previews: PreviewDto[];
}

export interface PreviewResponse {
  preview: PreviewDto;
}

export interface StartPreviewVariables {
  taskId: string;
  request?: { command?: string; installFirst?: boolean };
}

const PREVIEW_POLL_MS = 3000;

function previewPollInterval(preview: PreviewDto | undefined): number | false {
  if (preview === undefined) return false;
  return preview.status === "starting" ? PREVIEW_POLL_MS : false;
}

export function usePreviews(taskId: string | null | undefined) {
  const id = taskId ?? "";
  const enabled = Boolean(taskId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["previews", id],
    queryFn: () => apiFetch<PreviewsResponse>(`/previews?taskId=${encodeURIComponent(id)}`),
    enabled,
  });
}

export function useStartPreview(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: StartPreviewVariables["request"]) =>
      apiFetch<PreviewResponse>(`/tasks/${encodeURIComponent(taskId)}/preview/start`, {
        method: "POST",
        body: variables ?? {},
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["previews", taskId] });
    },
  });
}

export function useStopPreview() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (previewId: string) =>
      apiFetch<{ ok: boolean }>(`/previews/${encodeURIComponent(previewId)}/stop`, {
        method: "POST",
        body: {},
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["previews"] });
    },
  });
}

/**
 * Deviation from plan.md §20.3: preview status changes are polled (3s while
 * starting) instead of streamed over SSE; the console panel and status banner
 * only need second-level freshness.
 */
export function usePreview(previewId: string | null | undefined) {
  const id = previewId ?? "";
  const enabled = Boolean(previewId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["preview", id],
    queryFn: () => apiFetch<PreviewResponse>(`/previews/${encodeURIComponent(id)}`),
    enabled,
    refetchInterval: (query) => previewPollInterval(query.state.data?.preview),
  });
}

export function usePreviewLog(previewId: string | null | undefined) {
  const id = previewId ?? "";
  const enabled = Boolean(previewId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["preview-log", id],
    queryFn: async () => {
      const token = getSessionToken();
      const response = await fetch(`/api/previews/${encodeURIComponent(id)}?lines=200`, {
        headers: token !== null ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) {
        throw new ApiError(`Preview log failed with status ${response.status}`, {
          code: `HTTP_${response.status}`,
          status: response.status,
        });
      }
      return response.text();
    },
    enabled,
  });
}
