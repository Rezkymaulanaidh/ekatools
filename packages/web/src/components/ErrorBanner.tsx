import { ApiError } from "../lib/api";
import { Icon } from "./Icon";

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
      className="rounded-xl border border-status-danger-border bg-status-danger-bg px-4 py-3.5 text-status-danger-text"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg border border-status-danger-border bg-surface/70"
        >
          <Icon name="alert" size={15} />
        </span>
        <div className="min-w-0">
          <p className="text-[12px] font-medium leading-snug">
            {title}
            <span className="ml-2 text-[11px] font-normal opacity-75">{code}</span>
          </p>
          <p className="mt-1 text-sm font-medium leading-snug">{message}</p>
          {remediation ? (
            <p className="mt-1.5 text-sm leading-snug">
              <span className="font-medium">Fix:</span> {remediation}
            </p>
          ) : null}
          {details !== undefined ? (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer text-[11px] font-medium">Details</summary>
              <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-status-danger-border/70 bg-surface/70 p-2.5 font-mono text-[11px] leading-relaxed">
                {formatDetails(details)}
              </pre>
            </details>
          ) : null}
        </div>
      </div>
    </div>
  );
}
