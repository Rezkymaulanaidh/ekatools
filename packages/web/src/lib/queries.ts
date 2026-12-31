import type {
  AnalyticsOverview,
  AnalyticsSettings,
  ApproveTaskRequest,
  ApproveTaskResponse,
  ArtifactDto,
  ArtifactVersionMeta,
  AuditEventDto,
  BuiltinProviderOverrideRequest,
  ContinuousActionResponse,
  CreateReviewCommentRequest,
  CustomProviderInput,
  DeleteReviewCommentResponse,
  DeploymentDto,
  DeployPreflightDto,
  DeployProvider,
  DesignFileResponse,
  DesignInput,
  DetectionReport,
  EnvVarDto,
  ExportResult,
  GraphKind,
  GraphResponse,
  PlanningSessionDto,
  PlanResult,
  PreviewApp,
  ProjectCategory,
  ProjectConfig,
  ProjectDto,
  ProjectTemplateId,
  ProjectTemplateSummary,
  ProviderInfo,
  RejectTaskRequest,
  RejectTaskResponse,
  RequestChangesRequest,
  RequestChangesResponse,
  RerunTaskResponse,
  ReviewCommentResponse,
  ReviewCommentsResponse,
  RunDto,
  RunEvent,
  ServerNetworkInfo,
  StartDeploymentResponse,
  StartRunRequest,
  StartRunResponse,
  StartTaskResponse,
  TaskBoard,
  TaskDiff,
  TaskDto,
  UpdateConfigRequest,
  UpdateReviewCommentRequest,
} from "@ekatools/shared";
import {
  isProjectCategory,
  MAX_PROJECT_TAG_LENGTH,
  MAX_PROJECT_TAGS,
  normalizeProjectTags,
} from "@ekatools/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { AdaptersResponse } from "./adapters";
import { ApiError, apiFetch, getSessionToken } from "./api";
import type { DeployEnvironment } from "./deploy";
import { graphQueryPath } from "./insights";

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
  template?: ProjectTemplateId;
  category?: ProjectCategory;
  tags?: string[];
}

export interface CreateProjectResponse {
  project: ProjectDto;
  detection: DetectionReport;
  config: ProjectConfig;
  template?: ProjectTemplateSummary | null;
}

export function createProjectPayload(input: {
  name: string;
  idea?: string;
  path?: string;
  outputLanguage?: "en" | "id" | "auto";
  template?: ProjectTemplateId | "" | null;
  category?: ProjectCategory;
  tags?: string[];
  design?: DesignInput | null;
}): CreateProjectRequest {
  const name = input.name.trim();
  const idea = (input.idea ?? "").trim();
  const tags = normalizeProjectTags(input.tags ?? []);
  const cleanedTags =
    tags.length > 0 &&
    tags.length <= MAX_PROJECT_TAGS &&
    tags.every((tag) => tag.length <= MAX_PROJECT_TAG_LENGTH)
      ? tags
      : [];
  return {
    name,
    ...(idea.length > 0 ? { idea } : {}),
    ...(input.path !== undefined ? { path: input.path } : {}),
    ...(input.outputLanguage !== undefined ? { outputLanguage: input.outputLanguage } : {}),
    ...(input.template ? { template: input.template } : {}),
    ...(input.category && isProjectCategory(input.category) ? { category: input.category } : {}),
    ...(cleanedTags.length > 0 ? { tags: cleanedTags } : {}),
    ...(input.design ? { design: input.design } : {}),
  };
}

export interface PlanVariables {
  model?: string;
  regenerate?: boolean;
  idea?: string;
  mode?: "auto" | "custom";
  prompt?: string;
  longForm?: boolean;
}

export interface PlanningSessionResponse {
  session: PlanningSessionDto | null;
}

export interface SendPlanningMessageResponse {
  session: PlanningSessionDto;
  message: PlanningSessionDto["messages"][number];
}

export interface DraftPlanningPromptResponse {
  session: PlanningSessionDto;
  prompt: string;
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
  projectId?: string;
}

export function projectRemovalConfirmationMessage(name: string, rootPath: string): string {
  return `Remove "${name}" from the workspace? Files in ${rootPath} and its local state are kept.`;
}

export function useHealth() {
  return useQuery({
    queryKey: ["health"],
    queryFn: () => apiFetch<HealthResponse>("/health"),
  });
}

export function useNetwork() {
  const enabled = getSessionToken() !== null;
  return useQuery({
    queryKey: ["network"],
    queryFn: () => apiFetch<ServerNetworkInfo>("/network"),
    enabled,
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

export function useContinuousStatus(projectId: string | null | undefined) {
  const id = projectId ?? "";
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["continuous", id],
    queryFn: () =>
      apiFetch<ContinuousActionResponse>(`/projects/${encodeURIComponent(id)}/continuous`),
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

export function usePlanningSession(projectId: string) {
  const enabled = getSessionToken() !== null;
  return useQuery({
    queryKey: ["planning", projectId],
    queryFn: () =>
      apiFetch<PlanningSessionResponse>(`/projects/${encodeURIComponent(projectId)}/planning`),
    enabled,
  });
}

export function useSendPlanningMessageMutation(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: { content: string }) =>
      apiFetch<SendPlanningMessageResponse>(
        `/projects/${encodeURIComponent(projectId)}/planning/messages`,
        { method: "POST", body: variables },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData<PlanningSessionResponse>(["planning", projectId], {
        session: data.session,
      });
    },
  });
}

export function useDraftPlanningPromptMutation(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: { instruction?: string }) =>
      apiFetch<DraftPlanningPromptResponse>(
        `/projects/${encodeURIComponent(projectId)}/planning/draft-prompt`,
        { method: "POST", body: variables },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData<PlanningSessionResponse>(["planning", projectId], {
        session: data.session,
      });
    },
  });
}

export function useResetPlanningMutation(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<{ reset: true }>(`/projects/${encodeURIComponent(projectId)}/planning`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      queryClient.setQueryData<PlanningSessionResponse>(["planning", projectId], {
        session: null,
      });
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

export interface ProvidersResponse {
  providers: ProviderInfo[];
}

export interface ProviderMutationResponse {
  provider: ProviderInfo;
  providers: ProviderInfo[];
}

export interface ProviderKeyMutationResponse {
  removed: boolean;
  providers: ProviderInfo[];
}

export interface ProviderTestResponse {
  ok: true;
  provider: string;
  source: string;
}

function providerPath(projectId?: string | null): string {
  if (!projectId) return "/providers";
  return `/providers?projectId=${encodeURIComponent(projectId)}`;
}

export function useProviders(projectId?: string | null) {
  const enabled = getSessionToken() !== null;
  return useQuery({
    queryKey: ["providers", projectId ?? ""],
    queryFn: () => apiFetch<ProvidersResponse>(providerPath(projectId)),
    enabled,
  });
}

export function useProjectConfig(projectId: string | null | undefined) {
  const id = projectId ?? "";
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["project-config", id],
    queryFn: () =>
      apiFetch<{ config: ProjectConfig }>(`/projects/${encodeURIComponent(id)}/config`),
    enabled,
  });
}

export function useUpdateProjectConfigMutation(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: UpdateConfigRequest) =>
      apiFetch<{ config: ProjectConfig }>(`/projects/${encodeURIComponent(projectId)}/config`, {
        method: "PUT",
        body: patch,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["config"] }),
        queryClient.invalidateQueries({ queryKey: ["project-config", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["project", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        queryClient.invalidateQueries({ queryKey: ["providers"] }),
        queryClient.invalidateQueries({ queryKey: ["adapters"] }),
      ]);
    },
  });
}

export function useDesignGuide(projectId: string | null | undefined) {
  const id = projectId ?? "";
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["project-design", id],
    queryFn: () => apiFetch<DesignFileResponse>(`/projects/${encodeURIComponent(id)}/design`),
    enabled,
  });
}

export function useUpdateDesignMutation(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: DesignInput) =>
      apiFetch<DesignFileResponse>(`/projects/${encodeURIComponent(projectId)}/design`, {
        method: "PUT",
        body: input,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["project-design", projectId] });
    },
  });
}

export function useDeleteDesignMutation(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<{ removed: boolean }>(`/projects/${encodeURIComponent(projectId)}/design`, {
        method: "DELETE",
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["project-design", projectId] });
    },
  });
}

export function useSetProviderKeyMutation(projectId?: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: { providerId: string; key: string }) =>
      apiFetch<ProviderMutationResponse>(
        `/providers/${encodeURIComponent(variables.providerId)}/key${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
        { method: "PUT", body: { key: variables.key } },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["providers"] });
    },
  });
}

export function useRemoveProviderKeyMutation(projectId?: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (providerId: string) =>
      apiFetch<ProviderKeyMutationResponse>(
        `/providers/${encodeURIComponent(providerId)}/key${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
        { method: "DELETE" },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["providers"] });
    },
  });
}

export function useCreateCustomProviderMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CustomProviderInput) =>
      apiFetch<ProviderMutationResponse>("/providers/custom", { method: "POST", body: input }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["providers"] });
    },
  });
}

export function useUpdateCustomProviderMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: { providerId: string; input: CustomProviderInput }) =>
      apiFetch<ProviderMutationResponse>(
        `/providers/custom/${encodeURIComponent(variables.providerId)}`,
        { method: "PUT", body: variables.input },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["providers"] });
    },
  });
}

export function useDeleteCustomProviderMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (providerId: string) =>
      apiFetch<ProviderKeyMutationResponse & { removed: true }>(
        `/providers/custom/${encodeURIComponent(providerId)}`,
        { method: "DELETE" },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["providers"] });
    },
  });
}

export function useUpdateBuiltinProviderConfigMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: { providerId: string; input: BuiltinProviderOverrideRequest }) =>
      apiFetch<ProviderMutationResponse>(
        `/providers/${encodeURIComponent(variables.providerId)}/config`,
        { method: "PUT", body: variables.input },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["providers"] });
    },
  });
}

export function useResetBuiltinProviderConfigMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (providerId: string) =>
      apiFetch<ProviderMutationResponse>(`/providers/${encodeURIComponent(providerId)}/config`, {
        method: "DELETE",
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["providers"] });
    },
  });
}

export function useTestProviderMutation(projectId?: string | null) {
  return useMutation({
    mutationFn: (providerId: string) =>
      apiFetch<ProviderTestResponse>(
        `/providers/${encodeURIComponent(providerId)}/test${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
        { method: "POST", body: {} },
      ),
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

export function useRemoveProjectMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) =>
      apiFetch<void>(`/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" }),
    onSuccess: async (_result, projectId) => {
      queryClient.removeQueries({
        predicate: (query) => query.queryKey.some((part) => part === projectId),
      });
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });
}

export function useArchivedProjects() {
  const enabled = getSessionToken() !== null;
  return useQuery({
    queryKey: ["projects", "archived"],
    queryFn: () => apiFetch<ProjectsResponse>("/projects?archived=true"),
    enabled,
  });
}

export function useArchiveProjectMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) =>
      apiFetch<{ project: ProjectDto }>(`/projects/${encodeURIComponent(projectId)}/archive`, {
        method: "POST",
        body: {},
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        queryClient.invalidateQueries({ queryKey: ["project"] }),
      ]);
    },
  });
}

export function useRestoreProjectMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) =>
      apiFetch<{ project: ProjectDto }>(`/projects/${encodeURIComponent(projectId)}/restore`, {
        method: "POST",
        body: {},
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        queryClient.invalidateQueries({ queryKey: ["project"] }),
      ]);
    },
  });
}

export interface ProjectBackupInfo {
  id: string;
  projectId: string;
  projectName: string;
  createdAt: string;
  archivePath: string;
  sizeBytes: number;
}

export interface ProjectBackupsResponse {
  backups: ProjectBackupInfo[];
}

export interface RestoreProjectBackupResponse {
  project: ProjectDto;
  targetPath: string;
}

export function useProjectBackups(projectId: string | null | undefined) {
  const id = projectId ?? "";
  const enabled = getSessionToken() !== null;
  return useQuery({
    queryKey: ["backups", id || "all"],
    queryFn: () =>
      apiFetch<ProjectBackupsResponse>(
        id ? `/backups?projectId=${encodeURIComponent(id)}` : "/backups",
      ),
    enabled,
  });
}

export function useCreateBackupMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) =>
      apiFetch<{ backup: ProjectBackupInfo }>(`/projects/${encodeURIComponent(projectId)}/backup`, {
        method: "POST",
        body: {},
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["backups"] });
    },
  });
}

export function useRestoreBackupMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: { backupId: string; targetPath?: string }) =>
      apiFetch<RestoreProjectBackupResponse>(
        `/backups/${encodeURIComponent(variables.backupId)}/restore`,
        {
          method: "POST",
          body: variables.targetPath ? { targetPath: variables.targetPath } : {},
        },
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        queryClient.invalidateQueries({ queryKey: ["backups"] }),
      ]);
    },
  });
}

export function useAnalyticsOverview() {
  const enabled = getSessionToken() !== null;
  return useQuery({
    queryKey: ["analytics", "overview"],
    queryFn: () => apiFetch<AnalyticsOverview>("/analytics/overview"),
    enabled,
  });
}

export function useSetAnalyticsEnabledMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      apiFetch<AnalyticsSettings>("/analytics/settings", {
        method: "PUT",
        body: { enabled },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["analytics"] });
    },
  });
}

export function useClearAnalyticsEventsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<{ deleted: number }>("/analytics/events", { method: "DELETE" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["analytics"] });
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

export function useGraph(projectId: string | null | undefined, kind: GraphKind) {
  const id = projectId ?? "";
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["graph", id, kind],
    queryFn: () => apiFetch<GraphResponse>(graphQueryPath(id, kind)),
    enabled,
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

export function useTaskComments(taskId: string | null | undefined, enabled = true) {
  const id = taskId ?? "";
  return useQuery({
    queryKey: ["task-comments", id],
    queryFn: () => apiFetch<ReviewCommentsResponse>(`/tasks/${encodeURIComponent(id)}/comments`),
    enabled: Boolean(taskId) && enabled,
  });
}

export interface CreateTaskCommentVariables {
  request: CreateReviewCommentRequest;
}

export function useCreateTaskComment(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: CreateTaskCommentVariables) =>
      apiFetch<ReviewCommentResponse>(`/tasks/${encodeURIComponent(taskId)}/comments`, {
        method: "POST",
        body: variables.request,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["task-comments", taskId] }),
        queryClient.invalidateQueries({ queryKey: ["task-audit", taskId] }),
      ]);
    },
  });
}

export interface UpdateTaskCommentVariables {
  commentId: string;
  request: UpdateReviewCommentRequest;
}

export function useUpdateTaskComment(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: UpdateTaskCommentVariables) =>
      apiFetch<ReviewCommentResponse>(
        `/tasks/${encodeURIComponent(taskId)}/comments/${encodeURIComponent(variables.commentId)}`,
        { method: "PATCH", body: variables.request },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["task-comments", taskId] });
    },
  });
}

export function useDeleteTaskComment(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) =>
      apiFetch<DeleteReviewCommentResponse>(
        `/tasks/${encodeURIComponent(taskId)}/comments/${encodeURIComponent(commentId)}`,
        { method: "DELETE" },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["task-comments", taskId] });
    },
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

export function useRerunTaskMutation(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (taskId: string) =>
      apiFetch<RerunTaskResponse>(`/tasks/${encodeURIComponent(taskId)}/rerun`, {
        method: "POST",
        body: {},
      }),
    onSettled: async (_data, _error, taskId) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["runs"] }),
        queryClient.invalidateQueries({ queryKey: ["run"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["board", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["task-diff", taskId] }),
        queryClient.invalidateQueries({ queryKey: ["task-audit", taskId] }),
      ]);
    },
  });
}

export type ContinuousAction = "start" | "pause" | "resume" | "stop";

export function useContinuousAction(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: ContinuousAction) =>
      apiFetch<ContinuousActionResponse>(
        `/projects/${encodeURIComponent(projectId)}/continuous/${action}`,
        { method: "POST", body: {} },
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["continuous", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["board", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["runs"] }),
        queryClient.invalidateQueries({ queryKey: ["project-config", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["tasks", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["project", projectId] }),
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
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) =>
      apiFetch<{ runId: string; status: string }>(`/runs/${encodeURIComponent(runId)}/cancel`, {
        method: "POST",
        body: {},
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["run"] }),
        queryClient.invalidateQueries({ queryKey: ["runs"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["board"] }),
        queryClient.invalidateQueries({ queryKey: ["task-diff"] }),
        queryClient.invalidateQueries({ queryKey: ["task-audit"] }),
        queryClient.invalidateQueries({ queryKey: ["continuous"] }),
      ]);
    },
  });
}

export interface PreviewDto {
  id: string;
  taskId: string;
  appId?: string | null;
  appLabel?: string | null;
  appDir?: string | null;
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

export interface PreviewAppsResponse {
  apps: PreviewApp[];
}

export interface PreviewResponse {
  preview: PreviewDto;
}

export interface DeployStatusEvent {
  type: "deploy.status";
  deploymentId: string;
  status: "queued" | "building" | "ready" | "failed" | "cancelled";
  at: string;
}

export interface DeployLogEvent {
  type: "deploy.log";
  deploymentId: string;
  line: string;
  at: string;
}

export type DeployEvent = DeployLogEvent | DeployStatusEvent;

export interface DeployLogLine {
  text: string;
  at: string;
  id: number;
}

export interface DeployEventsState {
  lines: DeployLogLine[];
  status: "connecting" | "live" | "done" | "error";
  error: string | null;
}

export interface DeploymentsResponse {
  deployments: DeploymentDto[];
}

export interface DeploymentResponse {
  deployment: DeploymentDto;
}

const TERMINAL_STATUSES: ReadonlySet<DeployStatusEvent["status"]> = new Set([
  "ready",
  "failed",
  "cancelled",
]);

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

export interface PreviewStartRequest {
  appId?: string;
  command?: string[];
  confirmCommand?: boolean;
  installFirst?: boolean;
  envOptIn?: boolean;
}

export interface StartPreviewVariables {
  taskId: string;
  request?: PreviewStartRequest;
}

export function usePreviewApps(projectId: string, taskId?: string) {
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  const query = taskId !== undefined ? `?taskId=${encodeURIComponent(taskId)}` : "";
  return useQuery({
    queryKey: ["preview-apps", projectId, taskId ?? "base"],
    queryFn: () =>
      apiFetch<PreviewAppsResponse>(
        `/projects/${encodeURIComponent(projectId)}/preview/apps${query}`,
      ),
    enabled,
  });
}

export function useStartPreview(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: PreviewStartRequest) =>
      apiFetch<PreviewResponse>(`/tasks/${encodeURIComponent(taskId)}/preview/start`, {
        method: "POST",
        body: variables ?? {},
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["previews", taskId] });
    },
  });
}

export type BasePreviewRequestVariables = PreviewStartRequest;

export function useStartBasePreview(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: BasePreviewRequestVariables) =>
      apiFetch<PreviewResponse>(`/projects/${encodeURIComponent(projectId)}/preview/start`, {
        method: "POST",
        body: variables ?? {},
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["previews"] });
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

const DEPLOY_POLL_MS = 3000;

export function useDeployments(projectId: string | null | undefined) {
  const id = projectId ?? "";
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["deployments", id],
    queryFn: () =>
      apiFetch<DeploymentsResponse>(`/deployments?projectId=${encodeURIComponent(id)}`),
    enabled,
  });
}

export function useDeployment(deploymentId: string | null | undefined) {
  const id = deploymentId ?? "";
  const enabled = Boolean(deploymentId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["deployment", id],
    queryFn: () => apiFetch<DeploymentResponse>(`/deployments/${encodeURIComponent(id)}`),
    enabled,
    refetchInterval: (query) => {
      const status = query.state.data?.deployment.status;
      return status === "queued" || status === "building" ? DEPLOY_POLL_MS : false;
    },
  });
}

export function useDeployPreflight(projectId: string, provider: DeployProvider) {
  const enabled = getSessionToken() !== null;
  return useQuery({
    queryKey: ["deploy-preflight", projectId, provider],
    queryFn: () =>
      apiFetch<DeployPreflightDto>(
        `/projects/${encodeURIComponent(projectId)}/deploy/preflight?provider=${provider}`,
      ),
    enabled,
  });
}

export interface StartDeploymentVariables {
  provider: DeployProvider;
  environment?: DeployEnvironment;
  confirm: boolean;
}

export function useStartDeployment(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: StartDeploymentVariables) =>
      apiFetch<StartDeploymentResponse>(`/projects/${encodeURIComponent(projectId)}/deployments`, {
        method: "POST",
        body: variables,
      }),
    onSuccess: async (data) => {
      queryClient.setQueryData(["deployment", data.deployment.id], data);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["deployments", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["deploy-preflight", projectId] }),
      ]);
    },
  });
}

export function useCancelDeployment(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (deploymentId: string) =>
      apiFetch<DeploymentResponse>(`/deployments/${encodeURIComponent(deploymentId)}/cancel`, {
        method: "POST",
        body: {},
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["deployments", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["deployment"] }),
      ]);
    },
  });
}

export function useRollbackDeployment(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (deploymentId: string) =>
      apiFetch<DeploymentResponse>(`/deployments/${encodeURIComponent(deploymentId)}/rollback`, {
        method: "POST",
        body: { confirm: true },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["deployments", projectId] });
    },
  });
}

export function useDeployLog(
  deploymentId: string | null | undefined,
  refetchInterval: number | false = false,
) {
  const id = deploymentId ?? "";
  const enabled = Boolean(deploymentId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["deploy-log", id],
    queryFn: async () => {
      const token = getSessionToken();
      const response = await fetch(`/api/deployments/${encodeURIComponent(id)}/log`, {
        headers: token !== null ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) {
        throw new ApiError(`Deploy log failed with status ${response.status}`, {
          code: `HTTP_${response.status}`,
          status: response.status,
        });
      }
      return response.text();
    },
    enabled,
    refetchInterval,
  });
}

/** Splits a stored deploy log into lines, dropping the trailing newline. */
export function logTextToLines(text: string | undefined): string[] {
  if (text === undefined || text.length === 0) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * Streams `deploy.log` / `deploy.status` SSE frames while a deployment runs.
 * The terminal status closes the stream; `useDeployLog` remains the source of
 * the full persisted log afterwards (and the fallback when SSE is unavailable).
 */
export function useDeployEvents(deploymentId: string | null | undefined): DeployEventsState {
  const id = deploymentId ?? "";
  const enabled = Boolean(deploymentId) && getSessionToken() !== null;
  const [state, setState] = useState<DeployEventsState>({
    lines: [],
    status: enabled ? "connecting" : "done",
    error: null,
  });

  useEffect(() => {
    if (!enabled || id.length === 0) {
      setState({ lines: [], status: "done", error: null });
      return;
    }
    const controller = new AbortController();
    let buffer = "";
    let cancelled = false;
    let lineId = 0;

    const run = async () => {
      try {
        const token = getSessionToken();
        const response = await fetch(`/api/deployments/${encodeURIComponent(id)}/events`, {
          headers: token !== null ? { Authorization: `Bearer ${token}` } : {},
          signal: controller.signal,
        });
        if (!response.ok || response.body === null) {
          setState({
            lines: [],
            status: "error",
            error: `Deploy stream failed with status ${response.status}`,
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
          const newLines: DeployLogLine[] = [];
          let terminal = false;
          for (const frame of frames) {
            try {
              const parsed = JSON.parse(frame.data) as DeployEvent;
              if (parsed.type === "deploy.log") {
                lineId += 1;
                newLines.push({ text: parsed.line, at: parsed.at, id: lineId });
              } else if (TERMINAL_STATUSES.has(parsed.status)) {
                terminal = true;
              }
            } catch {
              // Skip malformed frames; the server controls the format.
            }
          }
          setState((prev) => ({
            lines: newLines.length > 0 ? [...prev.lines, ...newLines] : prev.lines,
            status: terminal ? "done" : "live",
            error: null,
          }));
          if (terminal) {
            controller.abort();
            break;
          }
        }
        if (!cancelled) {
          setState((prev) => (prev.status === "live" ? { ...prev, status: "done" } : prev));
        }
      } catch (error) {
        if (!cancelled && !(error instanceof DOMException && error.name === "AbortError")) {
          setState({
            lines: [],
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

export interface EnvVarsResponse {
  envVars: EnvVarDto[];
}

export function useEnvVars(projectId: string | null | undefined) {
  const id = projectId ?? "";
  const enabled = Boolean(projectId) && getSessionToken() !== null;
  return useQuery({
    queryKey: ["env-vars", id],
    queryFn: () => apiFetch<EnvVarsResponse>(`/projects/${encodeURIComponent(id)}/env-vars`),
    enabled,
  });
}

export interface SetEnvVarVariables {
  key: string;
  value: string;
  provider?: DeployProvider;
  environment?: DeployEnvironment;
}

export function useSetEnvVar(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: SetEnvVarVariables) =>
      apiFetch<{ envVar: EnvVarDto }>(`/projects/${encodeURIComponent(projectId)}/env-vars`, {
        method: "PUT",
        body: variables,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["env-vars", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["deploy-preflight", projectId] }),
      ]);
    },
  });
}

export function useDeleteEnvVar(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (envVarId: string) =>
      apiFetch<undefined>(`/api/env-vars/${encodeURIComponent(envVarId)}`, {
        method: "DELETE",
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["env-vars", projectId] });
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
