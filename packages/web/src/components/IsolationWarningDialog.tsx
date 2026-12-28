import { useEffect, useRef } from "react";

export interface IsolationWarningDialogProps {
  open: boolean;
  agentId: string;
  onAcknowledge: () => void;
  onCancel: () => void;
  pending?: boolean;
}

export function IsolationWarningDialog({
  open,
  agentId,
  onAcknowledge,
  onCancel,
  pending,
}: IsolationWarningDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement;
    cancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
        return;
      }
      if (event.key !== "Tab" || dialogRef.current === null) return;
      const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
        "button:not([disabled]), a[href]",
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div className="eka-fade fixed inset-0 z-50 grid place-items-center bg-black/50 px-4 backdrop-blur-[2px]">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="isolation-warning-title"
        className="w-full max-w-lg rounded-2xl border border-line bg-surface p-6 shadow-[var(--eka-shadow-overlay)]"
      >
        <p className="eka-kicker">External agent</p>
        <h2 id="isolation-warning-title" className="mt-1 font-display text-xl font-medium text-ink">
          Run with {agentId}?
        </h2>
        <div className="mt-3 space-y-2 text-sm leading-relaxed text-muted">
          <p>
            The <span className="font-mono text-ink">{agentId}</span> adapter runs as your user.
            ekatools policy cannot stop it from running commands like <code>rm -rf</code> outside
            the task worktree.
          </p>
          <p>The worktree is disposable, but your other files are not.</p>
          <p>Use the built-in loop if you need strict policy enforcement.</p>
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <button
            type="button"
            ref={cancelRef}
            onClick={onAcknowledge}
            disabled={pending}
            className="eka-button eka-button-primary"
          >
            {pending ? "Starting…" : "Acknowledge and run"}
          </button>
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            className="eka-button eka-button-quiet"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
