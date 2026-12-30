import { networkInterfaces } from "node:os";
import {
  classifyStudioHost,
  EkaError,
  SESSION_TOKEN_ENV,
  selectPrivateLanAddress,
  studioUrl,
} from "@ekatools/shared";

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
  const rawHost = env.EKA_DAEMON_HOST?.trim() || env.EKATOOLS_HOST?.trim() || "127.0.0.1";
  let host = rawHost;
  if (rawHost.toLowerCase() === "lan") {
    const addresses = Object.values(networkInterfaces())
      .flat()
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
      .map((entry) => ({
        address: entry.address,
        family: entry.family,
        internal: entry.internal,
      }));
    const selected = selectPrivateLanAddress(addresses);
    if (!selected) {
      throw new EkaError("VALIDATION_ERROR", "No private LAN address found for host lan", {
        remediation: "Pass EKA_DAEMON_HOST with an explicit private IP address.",
      });
    }
    host = selected;
  }
  const studio = classifyStudioHost(host);
  return {
    baseUrl: studioUrl(studio.host, portNumber),
    token,
    csrfToken: csrf !== undefined && csrf.length > 0 ? csrf : token,
  };
}
