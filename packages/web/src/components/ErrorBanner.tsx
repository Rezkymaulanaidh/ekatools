import { ApiError } from "../lib/api";

export interface ErrorBannerProps {
  error: unknown;
  title?: string;
}

function formatDetails(details: unknown): string {
  if (typeof details === "string") return details;
  try {
    return JSON.stringify(details, null, 2);
  } catch {
    return String(details);
  }
}

export function ErrorBanner({ error, title = "Request failed" }: ErrorBannerProps) {
  if (error === null || error === undefined) return null;
  const apiError = error instanceof ApiError ? error : null;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "An unexpected error occurred.";
  const code = apiError ? apiError.code : "ERROR";
  const remediation = apiError?.remediation;
  const details = apiError?.details;

  return (
    <div
      role="alert"
      className="rounded-sm border border-status-danger-border bg-status-danger-bg px-3.5 py-3 text-status-danger-text"
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-sm border border-status-danger-border bg-surface font-mono text-xs font-bold text-status-danger-text"
        >
          !
        </span>
        <div className="min-w-0">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em]">
            {title} · {code}
          </p>
          <p className="mt-1 text-sm font-medium leading-snug">{message}</p>
          {remediation ? (
            <p className="mt-1.5 text-sm leading-snug">
              <span className="font-semibold">Remediation:</span> {remediation}
            </p>
          ) : null}
          {details !== undefined ? (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer font-mono text-[10px] font-semibold uppercase tracking-[0.12em]">
                Details
              </summary>
              <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-sm border border-status-danger-border/70 bg-surface/70 p-2 font-mono text-[11px] leading-relaxed">
                {formatDetails(details)}
              </pre>
            </details>
          ) : null}
        </div>
      </div>
    </div>
  );
}
