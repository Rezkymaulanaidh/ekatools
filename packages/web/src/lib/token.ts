export const TOKEN_STORAGE_KEY = "eka_session_token";

const CSRF_COOKIE_NAME = "eka_csrf";
const RELATIVE_BASE = "http://localhost";

export interface ExtractedToken {
  token: string | null;
  cleanUrl: string;
}

function isAbsoluteUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

export function extractTokenFromUrl(url: string): ExtractedToken {
  const absolute = isAbsoluteUrl(url);
  const parsed = new URL(url, RELATIVE_BASE);
  const rawToken = parsed.searchParams.get("token");
  if (rawToken === null) {
    return { token: null, cleanUrl: url };
  }
  parsed.searchParams.delete("token");
  const token = rawToken.length > 0 ? rawToken : null;
  const cleanUrl = absolute
    ? parsed.toString()
    : `${parsed.pathname}${parsed.search}${parsed.hash}`;
  return { token, cleanUrl };
}

export function parseCookies(header: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const segment of header.split(";")) {
    const trimmed = segment.trim();
    if (trimmed.length === 0) continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    const name = trimmed.slice(0, separator).trim();
    if (name.length === 0) continue;
    const rawValue = trimmed.slice(separator + 1).trim();
    let value = rawValue;
    try {
      value = decodeURIComponent(rawValue);
    } catch {
      value = rawValue;
    }
    cookies[name] = value;
  }
  return cookies;
}

export function getCsrfToken(): string | null {
  if (typeof document === "undefined") return null;
  const cookies = parseCookies(document.cookie);
  return cookies[CSRF_COOKIE_NAME] ?? null;
}
