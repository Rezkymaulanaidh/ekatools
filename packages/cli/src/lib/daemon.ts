import { SESSION_TOKEN_ENV } from "@ekatools/shared";

export interface DaemonTarget {
  baseUrl: string;
  token: string;
  csrfToken: string;
}

/**
 * Resolve the local studio daemon the CLI should talk to.
 *
 * Scripted use: EKA_DAEMON_URL + EKA_SESSION_TOKEN (+ optional EKA_DAEMON_CSRF).
 * Interactive use: start the in-process server with `eka open`, which writes the
 * session token into .ekatools/.env.local (EKA_SESSION_TOKEN) and uses the same
 * value as the CSRF token.
 */
export function resolveDaemonTarget(env: Record<string, string | undefined>): DaemonTarget | null {
  const explicitUrl = env.EKA_DAEMON_URL?.trim();
  const token = env[SESSION_TOKEN_ENV]?.trim();
  const csrf = env.EKA_DAEMON_CSRF?.trim();

  if (
    explicitUrl !== undefined &&
    explicitUrl.length > 0 &&
    token !== undefined &&
    token.length > 0
  ) {
    return {
      baseUrl: explicitUrl.replace(/\/$/, ""),
      token,
      csrfToken: csrf !== undefined && csrf.length > 0 ? csrf : token,
    };
  }

  if (token === undefined || token.length === 0) return null;
  const port = env.EKA_DAEMON_PORT?.trim();
  const portNumber = port !== undefined && /^\d+$/.test(port) ? Number.parseInt(port, 10) : 4321;
  return {
    baseUrl: `http://127.0.0.1:${portNumber}`,
    token,
    csrfToken: csrf !== undefined && csrf.length > 0 ? csrf : token,
  };
}
