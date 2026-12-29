import { extractTokenFromUrl, getCsrfToken, TOKEN_STORAGE_KEY } from "./token";

let memoryToken: string | null = null;

export interface ApiErrorOptions {
  code?: string;
  status?: number;
  details?: unknown;
  remediation?: string;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;
  readonly remediation?: string;

  constructor(message: string, options: ApiErrorOptions = {}) {
    super(message);
    this.name = "ApiError";
    this.code = options.code ?? "UNKNOWN_ERROR";
    this.status = options.status ?? 0;
    if (options.details !== undefined) this.details = options.details;
    if (options.remediation !== undefined) this.remediation = options.remediation;
  }
}

function getSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function setSessionToken(token: string | null): void {
  memoryToken = token !== null && token.length > 0 ? token : null;
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    if (memoryToken === null) {
      storage.removeItem(TOKEN_STORAGE_KEY);
    } else {
      storage.setItem(TOKEN_STORAGE_KEY, memoryToken);
    }
  } catch {
    // Private browsing modes can deny storage; the in-memory token still works.
  }
}

export function getSessionToken(): string | null {
  const storage = getSessionStorage();
  if (storage) {
    try {
      const stored = storage.getItem(TOKEN_STORAGE_KEY);
      if (stored && stored.length > 0) return stored;
    } catch {
      // Fall through to the in-memory token.
    }
  }
  return memoryToken;
}

export function captureTokenFromLocation(): void {
  if (typeof window === "undefined" || !window.location) return;
  const { token, cleanUrl } = extractTokenFromUrl(window.location.href);
  if (token === null) return;
  setSessionToken(token);
  try {
    window.history?.replaceState({}, "", cleanUrl);
  } catch {
    // History updates are cosmetic; keep the token even if they are blocked.
  }
}

export interface BuildApiHeadersOptions {
  token: string | null;
  csrf?: string | null;
  method?: string;
  hasBody?: boolean;
}

export function buildApiHeaders(options: BuildApiHeadersOptions): Record<string, string> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const method = (options.method ?? "GET").toUpperCase();
  if (method !== "GET") {
    headers["X-EKA-CSRF"] = options.csrf ?? "";
  }
  if (options.hasBody) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}

export interface ApiFetchInit {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
}

function apiUrl(path: string): string {
  if (path === "/api" || path.startsWith("/api/") || path.startsWith("/api?")) {
    return path;
  }
  return path.startsWith("/") ? `/api${path}` : `/api/${path}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function parseApiErrorResponse(response: Response): Promise<ApiError> {
  const text = await response.text();
  let parsed: unknown;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = undefined;
    }
  }
  return errorFromResponse(response.status, parsed);
}

function errorFromResponse(status: number, parsed: unknown): ApiError {
  const envelope = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : null;
  const code =
    typeof envelope?.code === "string" && envelope.code.length > 0
      ? envelope.code
      : `HTTP_${status}`;
  const message =
    typeof envelope?.message === "string" && envelope.message.length > 0
      ? envelope.message
      : `Request failed with status ${status}`;
  const details = envelope?.details;
  const remediation =
    typeof envelope?.remediation === "string" && envelope.remediation.length > 0
      ? envelope.remediation
      : undefined;
  return new ApiError(message, {
    code,
    status,
    ...(details !== undefined ? { details } : {}),
    ...(remediation !== undefined ? { remediation } : {}),
  });
}

function requireSessionToken(): string {
  const token = getSessionToken();
  if (token === null) {
    throw new ApiError(
      "Session token missing. Open this studio via `eka open` (session token required).",
      {
        code: "AUTH_MISSING_TOKEN",
        status: 401,
        remediation: "Run `eka open` and open the printed URL containing the session token.",
      },
    );
  }
  return token;
}

export async function apiFetch<T>(path: string, init: ApiFetchInit = {}): Promise<T> {
  const url = apiUrl(path);
  const method = (init.method ?? "GET").toUpperCase();
  const isHealth = url === "/api/health" || url.startsWith("/api/health?");
  const token = isHealth && getSessionToken() === null ? null : requireSessionToken();

  const hasBody = init.body !== undefined;
  const headers = buildApiHeaders({
    token,
    csrf: getCsrfToken(),
    method,
    hasBody,
  });
  const requestInit: RequestInit = {
    method,
    headers,
    ...(hasBody ? { body: JSON.stringify(init.body) } : {}),
    ...(init.signal ? { signal: init.signal } : {}),
  };

  const response = await fetch(url, requestInit);
  const text = await response.text();
  let parsed: unknown;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = undefined;
    }
  }

  if (!response.ok) {
    throw errorFromResponse(response.status, parsed);
  }
  if (text.length === 0) {
    return undefined as T;
  }
  if (parsed === undefined) {
    throw new ApiError("Server returned an invalid JSON response", {
      code: "INVALID_RESPONSE",
      status: response.status,
    });
  }
  return parsed as T;
}

export interface LiveFrameUploadResult {
  accepted: true;
  expiresAt: string;
}

export async function uploadLiveFrame(
  sessionId: string,
  blob: Blob,
  signal?: AbortSignal,
): Promise<LiveFrameUploadResult> {
  const token = requireSessionToken();
  const headers = buildApiHeaders({
    token,
    csrf: getCsrfToken(),
    method: "PUT",
    hasBody: false,
  });
  headers["Content-Type"] = "image/jpeg";
  const response = await fetch(
    apiUrl(`/chat/sessions/${encodeURIComponent(sessionId)}/live-screen/frame`),
    {
      method: "PUT",
      headers,
      body: blob,
      credentials: "same-origin",
      ...(signal ? { signal } : {}),
    },
  );
  if (!response.ok) {
    throw await parseApiErrorResponse(response);
  }
  let parsed: unknown;
  try {
    parsed = (await response.json()) as unknown;
  } catch {
    parsed = undefined;
  }
  if (
    !isRecord(parsed) ||
    parsed.accepted !== true ||
    typeof parsed.expiresAt !== "string" ||
    parsed.expiresAt.length === 0
  ) {
    throw new ApiError("Server returned an invalid live frame response", {
      code: "INVALID_RESPONSE",
      status: response.status,
    });
  }
  return { accepted: true, expiresAt: parsed.expiresAt };
}

export async function clearLiveFrame(sessionId: string): Promise<void> {
  const token = requireSessionToken();
  const headers = buildApiHeaders({
    token,
    csrf: getCsrfToken(),
    method: "DELETE",
    hasBody: false,
  });
  const response = await fetch(
    apiUrl(`/chat/sessions/${encodeURIComponent(sessionId)}/live-screen`),
    {
      method: "DELETE",
      headers,
      credentials: "same-origin",
    },
  );
  if (!response.ok) {
    throw await parseApiErrorResponse(response);
  }
}
