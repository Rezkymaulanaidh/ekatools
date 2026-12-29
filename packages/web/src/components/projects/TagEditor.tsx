import { MAX_PROJECT_TAGS } from "@ekatools/shared";
import { useState } from "react";
import { addProjectTag, removeProjectTag } from "../../lib/project-organization";

export interface TagEditorProps {
  tags: string[];
  suggestions?: string[];
  onChange: (tags: string[]) => void;
  id?: string;
  disabled?: boolean;
  label?: string;
}

export function TagEditor({
  tags,
  suggestions = [],
  onChange,
  id = "project-tags",
  disabled = false,
  label = "Tags",
}: TagEditorProps) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const addTag = (raw: string) => {
    const value = raw.trim();
    if (value.length === 0) return;
    const result = addProjectTag(value, tags);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    setDraft("");
    onChange(result.tags);
  };

  const availableSuggestions = suggestions.filter((tag) => !tags.includes(tag)).slice(0, 8);

  return (
    <div>
      <label className="eka-label" htmlFor={id}>
        {label}
      </label>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-surface px-2 py-1.5">
        {tags.map((tag) => (
          <span key={tag} className="eka-chip inline-flex items-center gap-1 text-xs">
            #{tag}
            <button
              type="button"
              aria-label={`Remove tag ${tag}`}
              disabled={disabled}
              onClick={() => onChange(removeProjectTag(tags, tag))}
              className="rounded-full px-1 text-muted hover:text-ink"
            >
              ×
            </button>
          </span>
        ))}
        <input
          id={id}
          value={draft}
          disabled={disabled || tags.length >= MAX_PROJECT_TAGS}
          placeholder={tags.length >= MAX_PROJECT_TAGS ? "Tag limit reached" : "Add a tag…"}
          onChange={(event) => {
            setError(null);
            setDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === ",") {
              event.preventDefault();
              addTag(draft);
            }
          }}
          onBlur={() => addTag(draft)}
          className="min-w-24 flex-1 border-0 bg-transparent px-1 py-1 text-sm text-ink outline-none"
        />
      </div>
      <span className="mt-1 block text-[11px] text-muted">
        Up to {MAX_PROJECT_TAGS} tags. Lowercase, hyphens replace spaces; # is optional.
      </span>
      {availableSuggestions.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {availableSuggestions.map((tag) => (
            <button
              key={tag}
              type="button"
              disabled={disabled || tags.length >= MAX_PROJECT_TAGS}
              onClick={() => addTag(tag)}
              className="eka-chip text-[11px]"
            >
              + #{tag}
            </button>
          ))}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-1 text-[11px] text-status-danger-text">
          {error}
        </p>
      ) : null}
    </div>
  );
}
