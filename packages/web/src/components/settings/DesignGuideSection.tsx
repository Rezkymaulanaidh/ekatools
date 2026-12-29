import type { DesignInput } from "@ekatools/shared";
import { useState } from "react";
import {
  useDeleteDesignMutation,
  useDesignGuide,
  useUpdateDesignMutation,
} from "../../lib/queries";
import { ErrorBanner } from "../ErrorBanner";
import { DesignChooser } from "../projects/DesignChooser";

export interface DesignGuideSectionProps {
  projectId: string;
}

export function DesignGuideSection({ projectId }: DesignGuideSectionProps) {
  const design = useDesignGuide(projectId);
  const update = useUpdateDesignMutation(projectId);
  const remove = useDeleteDesignMutation(projectId);
  const [selection, setSelection] = useState<DesignInput | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = async () => {
    if (!selection) return;
    setNotice(null);
    try {
      await update.mutateAsync(selection);
      setSelection(null);
      setNotice("DESIGN.md saved.");
    } catch {
      // Error rendered below.
    }
  };

  const clear = async () => {
    if (
      !window.confirm("Remove DESIGN.md from this project? Existing artifacts are not rewritten.")
    ) {
      return;
    }
    setNotice(null);
    try {
      await remove.mutateAsync();
      setNotice("DESIGN.md removed.");
    } catch {
      // Error rendered below.
    }
  };

  const current = design.data;
  return (
    <section id="design-guide" className="eka-card scroll-mt-24 space-y-4 p-5">
      <div>
        <p className="eka-kicker">Design system</p>
        <h2 className="mt-1 font-display text-xl font-medium text-ink">DESIGN.md</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          Guide future plans and UI work. Changes apply to future plans, regenerations, and runs.
          Existing artifacts are not rewritten.
        </p>
      </div>

      {design.error ? (
        <ErrorBanner error={design.error} title="Cannot load DESIGN.md" />
      ) : design.isLoading ? (
        <p className="text-xs text-muted">Loading DESIGN.md…</p>
      ) : current?.exists && current.content ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className="eka-chip">Present</span>
            <span>{new TextEncoder().encode(current.content).byteLength} bytes</span>
            {current.truncated ? (
              <span className="text-status-warn-text">
                Preview truncated to {current.maxBytes} bytes.
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void clear()}
              disabled={remove.isPending}
              className="eka-button eka-button-quiet"
            >
              {remove.isPending ? "Removing…" : "Remove DESIGN.md"}
            </button>
          </div>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-canvas p-3 font-mono text-[11px] text-ink">
            {current.content}
          </pre>
        </div>
      ) : (
        <p className="text-xs text-muted">No DESIGN.md in this project yet.</p>
      )}

      <div className="border-t border-line pt-3">
        <p className="mb-2 text-xs font-medium text-ink">
          {current?.exists ? "Replace DESIGN.md" : "Add DESIGN.md"}
        </p>
        <DesignChooser value={selection} onChange={setSelection} />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void apply()}
            disabled={selection === null || update.isPending}
            className="eka-button eka-button-primary"
          >
            {update.isPending ? "Applying…" : "Apply DESIGN.md"}
          </button>
          {notice ? <span className="text-xs text-muted">{notice}</span> : null}
        </div>
        {update.error ? (
          <div className="mt-2">
            <ErrorBanner error={update.error} title="Could not save DESIGN.md" />
          </div>
        ) : null}
        {remove.error ? (
          <div className="mt-2">
            <ErrorBanner error={remove.error} title="Could not remove DESIGN.md" />
          </div>
        ) : null}
      </div>
    </section>
  );
}
