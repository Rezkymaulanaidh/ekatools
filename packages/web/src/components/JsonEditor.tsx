import { useId, useState } from "react";

export interface JsonEditorProps {
  value: unknown;
  onSave: (parsed: unknown) => void | Promise<void>;
  onCancel: () => void;
  saving?: boolean;
  label?: string;
}

export function JsonEditor({
  value,
  onSave,
  onCancel,
  saving = false,
  label = "Artifact JSON",
}: JsonEditorProps) {
  const textareaId = useId();
  const errorId = useId();
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (parseError) {
      setError(parseError instanceof Error ? parseError.message : "Invalid JSON");
      return;
    }
    setError(null);
    try {
      await onSave(parsed);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save JSON");
    }
  };

  return (
    <div className="space-y-3">
      <label htmlFor={textareaId} className="block text-[12px] font-medium text-muted">
        {label}
      </label>
      <textarea
        id={textareaId}
        value={text}
        onChange={(event) => setText(event.target.value)}
        disabled={saving}
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className="eka-textarea h-80 resize-y p-3.5 font-mono text-xs leading-relaxed"
      />
      {error ? (
        <p
          id={errorId}
          role="alert"
          className="rounded-lg border border-status-danger-border bg-status-danger-bg px-3 py-2 text-xs font-medium text-status-danger-text"
        >
          Invalid JSON: {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="eka-button eka-button-primary"
        >
          {saving ? "Saving…" : "Save JSON"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="eka-button eka-button-secondary"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
