import type { ArtifactVersionMeta } from "@ekatools/shared";
import { useState } from "react";
import { apiFetch } from "../lib/api";

export interface VersionHistoryProps {
  artifactId: string;
  currentVersion: number;
  versions: readonly ArtifactVersionMeta[];
  onRestore: (content: unknown) => void | Promise<void>;
  disabled?: boolean;
}

interface VersionContentResponse {
  meta: ArtifactVersionMeta;
  content: unknown;
}

export function VersionHistory({
  artifactId,
  currentVersion,
  versions,
  onRestore,
  disabled = false,
}: VersionHistoryProps) {
  const [busyVersion, setBusyVersion] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const previous = versions
    .filter((version) => version.version < currentVersion)
    .sort((a, b) => b.version - a.version);

  if (previous.length === 0) {
    return null;
  }

  const restore = async (version: number) => {
    setBusyVersion(version);
    setError(null);
    try {
      const response = await apiFetch<VersionContentResponse>(
        `/artifacts/${encodeURIComponent(artifactId)}/versions/${version}`,
      );
      await onRestore(response.content);
    } catch (restoreError) {
      setError(restoreError instanceof Error ? restoreError.message : String(restoreError));
    } finally {
      setBusyVersion(null);
    }
  };

  return (
    <details className="mt-3">
      <summary className="cursor-pointer font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
        Version history ({previous.length})
      </summary>
      <ul className="mt-2 space-y-1.5">
        {previous.map((version) => (
          <li
            key={version.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-canvas px-2 py-1.5"
          >
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
              v{version.version} · {version.source} · {new Date(version.createdAt).toLocaleString()}
            </span>
            <button
              type="button"
              onClick={() => void restore(version.version)}
              disabled={disabled || busyVersion !== null}
              className="eka-button eka-button-quiet"
            >
              {busyVersion === version.version ? "Restoring…" : "Restore"}
            </button>
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="mt-2 text-xs font-medium text-status-danger-text">
          Could not restore version: {error}
        </p>
      ) : null}
    </details>
  );
}
