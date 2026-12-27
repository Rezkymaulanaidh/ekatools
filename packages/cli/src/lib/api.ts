import type {
  ContinuousActionResponse,
  SetEnvVarRequest,
  StartDeploymentRequest,
  StartPreviewRequest,
  StartRunRequest,
} from "@ekatools/shared";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_TOKEN_ENV } from "@ekatools/shared";

export interface ApiRequestLike {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  token: string;
  csrfToken: string;
  fetchImpl?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cookieHeader(csrfToken: string): string {
  return `${CSRF_COOKIE}=${csrfToken}`;
}

export function buildHeaders(csrfToken: string, method: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const upper = method.toUpperCase();
  if (upper !== "GET" && upper !== "HEAD" && upper !== "OPTIONS") {
    headers[CSRF_HEADER] = csrfToken;
    headers.Cookie = cookieHeader(csrfToken);
  }
  return headers;
}

export function resolveSessionToken(env: Record<string, string | undefined>): string | null {
  const token = env[SESSION_TOKEN_ENV]?.trim();
  return token !== undefined && token.length > 0 ? token : null;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly csrfToken: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: ApiClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, "");
    this.token = opts.token;
    this.csrfToken = opts.csrfToken;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async request<T>(
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    const method = init.method ?? "GET";
    const headers = buildHeaders(this.csrfToken, method);
    headers.Authorization = `Bearer ${this.token}`;
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return parseJsonResponse<T>(response);
  }

  async startRun(taskId: string, request: StartRunRequest): Promise<StartRunResponse> {
    return this.request<StartRunResponse>(`/api/tasks/${encodeURIComponent(taskId)}/run`, {
      method: "POST",
      body: request,
    });
  }

  getContinuousStatus(projectId: string): Promise<ContinuousActionResponse> {
    return this.request<ContinuousActionResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/continuous`,
    );
  }

  continuousAction(
    projectId: string,
    action: "start" | "pause" | "resume" | "stop",
  ): Promise<ContinuousActionResponse> {
    return this.request<ContinuousActionResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/continuous/${action}`,
      { method: "POST", body: {} },
    );
  }

  listAdapters(): Promise<{ adapters: AdapterDtoLike[] }> {
    return this.request<{ adapters: AdapterDtoLike[] }>("/api/adapters");
  }

  async listRuns(taskId?: string): Promise<{ runs: RunDtoLike[] }> {
    const query = taskId !== undefined ? `?taskId=${encodeURIComponent(taskId)}` : "";
    return this.request<{ runs: RunDtoLike[] }>(`/api/runs${query}`);
  }

  async getRun(runId: string): Promise<{ run: RunDtoLike }> {
    return this.request<{ run: RunDtoLike }>(`/api/runs/${encodeURIComponent(runId)}`);
  }

  async runLog(runId: string): Promise<string> {
    const headers = buildHeaders(this.csrfToken, "GET");
    headers.Authorization = `Bearer ${this.token}`;
    const response = await this.fetchImpl(
      `${this.baseUrl}/api/runs/${encodeURIComponent(runId)}/log`,
      { method: "GET", headers },
    );
    if (!response.ok) {
      await throwFromResponse(response);
    }
    return response.text();
  }

  streamEvents(runId: string, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "text/event-stream",
    };
    return this.fetchImpl(`${this.baseUrl}/api/runs/${encodeURIComponent(runId)}/events`, {
      method: "GET",
      headers,
      ...(signal !== undefined ? { signal } : {}),
    });
  }

  startPreview(taskId: string, request: StartPreviewRequest): Promise<StartPreviewResponse> {
    return this.request<StartPreviewResponse>(
      `/api/tasks/${encodeURIComponent(taskId)}/preview/start`,
      { method: "POST", body: request },
    );
  }

  startBasePreview(projectId: string, request: StartPreviewRequest): Promise<StartPreviewResponse> {
    return this.request<StartPreviewResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/preview/start`,
      { method: "POST", body: request },
    );
  }

  stopPreview(previewId: string): Promise<StartPreviewResponse> {
    return this.request<StartPreviewResponse>(
      `/api/previews/${encodeURIComponent(previewId)}/stop`,
      { method: "POST", body: {} },
    );
  }

  listPreviews(taskId?: string): Promise<{ previews: PreviewDtoLike[] }> {
    const query = taskId !== undefined ? `?taskId=${encodeURIComponent(taskId)}` : "";
    return this.request<{ previews: PreviewDtoLike[] }>(`/api/previews${query}`);
  }

  getPreview(previewId: string): Promise<{ preview: PreviewDtoLike }> {
    return this.request<{ preview: PreviewDtoLike }>(
      `/api/previews/${encodeURIComponent(previewId)}`,
    );
  }

  async previewLog(previewId: string, lines?: string): Promise<string> {
    const headers = buildHeaders(this.csrfToken, "GET");
    headers.Authorization = `Bearer ${this.token}`;
    const query = lines !== undefined ? `?lines=${encodeURIComponent(lines)}` : "";
    const response = await this.fetchImpl(
      `${this.baseUrl}/api/previews/${encodeURIComponent(previewId)}/log${query}`,
      { method: "GET", headers },
    );
    if (!response.ok) {
      await throwFromResponse(response);
    }
    return response.text();
  }

  streamPreviewEvents(previewId: string, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "text/event-stream",
    };
    return this.fetchImpl(`${this.baseUrl}/api/previews/${encodeURIComponent(previewId)}/events`, {
      method: "GET",
      headers,
      ...(signal !== undefined ? { signal } : {}),
    });
  }

  deployPreflight(projectId: string, provider: string): Promise<DeployPreflightDtoLike> {
    return this.request<DeployPreflightDtoLike>(
      `/api/projects/${encodeURIComponent(projectId)}/deploy/preflight?provider=${encodeURIComponent(provider)}`,
    );
  }

  startDeployment(
    projectId: string,
    request: StartDeploymentRequest,
  ): Promise<StartDeploymentResponse> {
    return this.request<StartDeploymentResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/deployments`,
      { method: "POST", body: request },
    );
  }

  async listDeployments(projectId?: string): Promise<{ deployments: DeploymentDtoLike[] }> {
    const query = projectId !== undefined ? `?projectId=${encodeURIComponent(projectId)}` : "";
    return this.request<{ deployments: DeploymentDtoLike[] }>(`/api/deployments${query}`);
  }

  getDeployment(deploymentId: string): Promise<{ deployment: DeploymentDtoLike }> {
    return this.request<{ deployment: DeploymentDtoLike }>(
      `/api/deployments/${encodeURIComponent(deploymentId)}`,
    );
  }

  async deploymentLog(deploymentId: string, lines?: string): Promise<string> {
    const headers = buildHeaders(this.csrfToken, "GET");
    headers.Authorization = `Bearer ${this.token}`;
    const query = lines !== undefined ? `?lines=${encodeURIComponent(lines)}` : "";
    const response = await this.fetchImpl(
      `${this.baseUrl}/api/deployments/${encodeURIComponent(deploymentId)}/log${query}`,
      { method: "GET", headers },
    );
    if (!response.ok) {
      await throwFromResponse(response);
    }
    return response.text();
  }

  streamDeploymentEvents(deploymentId: string, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "text/event-stream",
    };
    return this.fetchImpl(
      `${this.baseUrl}/api/deployments/${encodeURIComponent(deploymentId)}/events`,
      {
        method: "GET",
        headers,
        ...(signal !== undefined ? { signal } : {}),
      },
    );
  }

  cancelDeployment(deploymentId: string): Promise<{ deployment: DeploymentDtoLike }> {
    return this.request<{ deployment: DeploymentDtoLike }>(
      `/api/deployments/${encodeURIComponent(deploymentId)}/cancel`,
      { method: "POST", body: {} },
    );
  }

  rollbackDeployment(deploymentId: string): Promise<{ deployment: DeploymentDtoLike }> {
    return this.request<{ deployment: DeploymentDtoLike }>(
      `/api/deployments/${encodeURIComponent(deploymentId)}/rollback`,
      { method: "POST", body: {} },
    );
  }

  listEnvVars(projectId: string): Promise<{ envVars: EnvVarDtoLike[] }> {
    return this.request<{ envVars: EnvVarDtoLike[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/env-vars`,
    );
  }

  setEnvVar(projectId: string, request: SetEnvVarRequest): Promise<{ envVar: EnvVarDtoLike }> {
    return this.request<{ envVar: EnvVarDtoLike }>(
      `/api/projects/${encodeURIComponent(projectId)}/env-vars`,
      { method: "PUT", body: request },
    );
  }

  async deleteEnvVar(envVarId: string): Promise<void> {
    const headers = buildHeaders(this.csrfToken, "DELETE");
    headers.Authorization = `Bearer ${this.token}`;
    const response = await this.fetchImpl(
      `${this.baseUrl}/api/env-vars/${encodeURIComponent(envVarId)}`,
      { method: "DELETE", headers },
    );
    if (!response.ok && response.status !== 204) {
      await throwFromResponse(response);
    }
  }
}

export interface StartRunResponse {
  runId: string;
  taskId: string;
  status: string;
  eventsUrl: string;
}

export interface DeploymentDtoLike {
  id: string;
  projectId: string;
  provider: string;
  environment: string;
  branch: string;
  commitSha: string;
  url: string | null;
  providerId: string | null;
  status: "queued" | "building" | "ready" | "failed" | "cancelled";
  logPath: string | null;
  rollbackOf: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface StartDeploymentResponse {
  deployment: DeploymentDtoLike;
}

export interface DeployPreflightDtoLike {
  provider: string;
  tokenPresent: boolean;
  tokenMasked: string | null;
  cliAvailable: boolean;
  branch: string;
  commitSha: string;
  buildCommand: string[];
  outputDir: string;
  missingEnvKeys: string[];
  dirtyTree: boolean;
  warnings: string[];
}

export interface EnvVarDtoLike {
  id: string;
  key: string;
  provider: string | null;
  environment: string | null;
  maskedValue: string;
  updatedAt: string;
}

export interface AdapterDtoLike {
  id: string;
  binary: string;
  available: boolean;
  version: string | null;
  installHint: string;
}

export interface RunDtoLike {
  id: string;
  taskId: string;
  agent: string;
  model: string | null;
  status: string;
  promptTokens: number;
  outputTokens: number;
  steps: number;
  exitCode: number | null;
  error: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface PreviewDtoLike {
  id: string;
  taskId: string;
  port: number;
  url: string;
  status: "starting" | "ready" | "stopping" | "stopped" | "crashed";
  framework: string;
  startedAt: string;
  lastActivityAt: string;
}

export interface StartPreviewResponse {
  preview: PreviewDtoLike;
}

async function throwFromResponse(response: Response): Promise<never> {
  let code = `HTTP_${response.status}`;
  let message = `Request failed with status ${response.status}`;
  try {
    const text = await response.text();
    if (text.length > 0) {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed) && isRecord(parsed.error)) {
        const envelope = parsed.error;
        if (typeof envelope.code === "string" && envelope.code.length > 0) code = envelope.code;
        if (typeof envelope.message === "string" && envelope.message.length > 0) {
          message = envelope.message;
        }
      }
    }
  } catch {
    // keep defaults
  }
  throw new ApiError(message, code, response.status);
}

async function parseJsonResponse<T>(response: Response): Promise<T> {
  if (!response.ok) await throwFromResponse(response);
  const text = await response.text();
  if (text.length === 0) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(
      "Server returned an invalid JSON response",
      "INVALID_RESPONSE",
      response.status,
    );
  }
}
