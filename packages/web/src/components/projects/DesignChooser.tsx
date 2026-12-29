import { DESIGN_TEMPLATES, type DesignInput, getDesignTemplate } from "@ekatools/shared";
import { useState } from "react";
import { designPreviewExcerpt, readImportedDesignFile } from "../../lib/design-guide";

export interface DesignChooserProps {
  value: DesignInput | null;
  onChange: (value: DesignInput | null) => void;
  id?: string;
}

export function DesignChooser({ value, onChange, id = "design-chooser" }: DesignChooserProps) {
  const [importedName, setImportedName] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const selectedTemplate = value && "template" in value ? value.template : null;
  const preview =
    value === null
      ? null
      : "template" in value
        ? getDesignTemplate(value.template).content
        : value.content;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    const result = await readImportedDesignFile(file);
    if (!result.ok) {
      setImportError(result.error);
      return;
    }
    setImportedName(result.name);
    onChange({ content: result.content });
  };

  return (
    <div id={id} className="space-y-2">
      <span className="eka-label">DESIGN.md (optional)</span>
      <div className="grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          aria-pressed={value === null}
          onClick={() => {
            onChange(null);
            setImportedName(null);
            setImportError(null);
          }}
          className={`eka-chip justify-center ${value === null ? "eka-chip-active" : ""}`}
        >
          None
        </button>
        {DESIGN_TEMPLATES.map((template) => (
          <button
            key={template.id}
            type="button"
            aria-pressed={selectedTemplate === template.id}
            onClick={() => {
              onChange({ template: template.id });
              setImportedName(null);
              setImportError(null);
            }}
            className={`eka-chip justify-center ${
              selectedTemplate === template.id ? "eka-chip-active" : ""
            }`}
          >
            {template.name}
          </button>
        ))}
      </div>
      <label className="block text-xs text-muted">
        <span>Import Markdown file</span>
        <input
          type="file"
          accept=".md,.markdown,text/markdown"
          onChange={(event) => void handleFile(event.target.files?.[0])}
          className="mt-1 block w-full text-xs"
        />
      </label>
      {importError ? (
        <p role="alert" className="text-xs text-status-danger-text">
          {importError}
        </p>
      ) : null}
      {importedName && value && "content" in value ? (
        <p className="text-xs text-muted">Imported {importedName}</p>
      ) : null}
      {preview ? (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-canvas p-2 font-mono text-[11px] text-muted">
          {designPreviewExcerpt(preview, 400)}
        </pre>
      ) : null}
    </div>
  );
}
