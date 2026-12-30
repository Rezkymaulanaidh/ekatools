import { type DesignThemeTokens, parseDesignTokens } from "@ekatools/shared";
import { type CSSProperties, useEffect, useState } from "react";
import { designPreviewExcerpt } from "../lib/design-guide";

export interface DesignPreviewProps {
  content: string;
  compact?: boolean;
  className?: string;
}

const SWATCHES: Array<{ key: keyof DesignThemeTokens; label: string }> = [
  { key: "bg", label: "Background" },
  { key: "surface", label: "Surface" },
  { key: "surface2", label: "Surface 2" },
  { key: "text", label: "Text" },
  { key: "muted", label: "Muted" },
  { key: "border", label: "Border" },
  { key: "accent", label: "Accent" },
  { key: "danger", label: "Danger" },
  { key: "success", label: "Success" },
  { key: "warning", label: "Warning" },
];

export function DesignPreview({ content, compact = false, className = "" }: DesignPreviewProps) {
  const tokens = parseDesignTokens(content);
  const [theme, setTheme] = useState<"light" | "dark">(tokens?.defaultTheme ?? "light");
  const defaultTheme = tokens?.defaultTheme;

  useEffect(() => {
    if (defaultTheme) setTheme(defaultTheme);
  }, [defaultTheme]);

  if (!tokens) {
    return (
      <div
        className={`rounded-xl border border-line bg-canvas p-3 ${className}`}
        data-design-preview="fallback"
      >
        <p className="text-[11px] leading-relaxed text-muted">
          No design tokens found. Showing a text preview of DESIGN.md.
        </p>
        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-ink">
          {designPreviewExcerpt(content, compact ? 400 : 1200)}
        </pre>
      </div>
    );
  }

  const palette = theme === "dark" ? tokens.dark : tokens.light;
  const previewStyle = {
    background: palette.bg,
    color: palette.text,
    fontFamily: tokens.fontSans,
    borderRadius: tokens.radius,
    borderColor: palette.border,
    "--preview-surface": palette.surface,
    "--preview-surface2": palette.surface2,
    "--preview-border": palette.border,
    "--preview-muted": palette.muted,
    "--preview-accent": palette.accent,
    "--preview-accent-text": palette.accentText,
    "--preview-radius": tokens.radius,
    "--preview-space": tokens.spacing,
  } as CSSProperties;

  return (
    <div
      className={`space-y-3 rounded-xl border p-3 ${className}`}
      data-design-preview="tokens"
      data-theme={theme}
      style={previewStyle}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium">Visual preview</span>
          <span className="text-[10px] opacity-70">from DESIGN.md tokens</span>
        </div>
        <fieldset className="flex gap-1">
          <legend className="sr-only">Preview theme</legend>
          {(["light", "dark"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={theme === option}
              onClick={() => setTheme(option)}
              className="rounded-md border px-2 py-1 text-[10px] font-medium capitalize"
              style={{
                borderColor: palette.border,
                background: theme === option ? palette.accent : palette.surface,
                color: theme === option ? palette.accentText : palette.text,
              }}
            >
              {option}
            </button>
          ))}
        </fieldset>
      </div>

      <ul className="flex flex-wrap gap-1.5" aria-label="Color swatches">
        {SWATCHES.map(({ key, label }) => {
          const value = palette[key] as string;
          return (
            <li
              key={key}
              data-swatch={key}
              title={`${label}: ${value}`}
              className="inline-flex items-center gap-1 rounded-md border px-1.5 py-1 text-[10px]"
              style={{ borderColor: palette.border, background: palette.surface }}
            >
              <span
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 rounded-sm border"
                style={{ background: value, borderColor: palette.border }}
              />
              <span>{label}</span>
              <code className="font-mono opacity-75">{value}</code>
            </li>
          );
        })}
      </ul>

      <div className="grid gap-2.5 sm:grid-cols-2">
        <div
          className="space-y-1.5 border p-2.5"
          style={{
            background: palette.surface,
            borderColor: palette.border,
            borderRadius: tokens.radius,
          }}
        >
          <p className="text-[10px] font-medium uppercase tracking-wide opacity-60">Typography</p>
          <p className="text-base font-semibold leading-tight">Heading sample</p>
          <p className="text-xs leading-relaxed" style={{ color: palette.muted }}>
            Body copy shows the sans font, text color and muted secondary text.
          </p>
          <code
            className="block text-[11px]"
            style={{ fontFamily: tokens.fontMono, color: palette.accent }}
          >
            console.log("mono sample")
          </code>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="px-2.5 py-1.5 text-[11px] font-medium"
              style={{
                background: palette.accent,
                color: palette.accentText,
                borderRadius: tokens.radius,
              }}
            >
              Primary action
            </button>
            <button
              type="button"
              className="border px-2.5 py-1.5 text-[11px] font-medium"
              style={{
                background: palette.surface,
                color: palette.text,
                borderColor: palette.border,
                borderRadius: tokens.radius,
              }}
            >
              Secondary
            </button>
          </div>
          <div
            className="flex flex-wrap items-center gap-1.5 rounded-lg border p-2"
            style={{ background: palette.surface2, borderColor: palette.border }}
          >
            {(["danger", "success", "warning"] as const).map((key) => (
              <span
                key={key}
                className="rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize"
                style={{
                  background: palette.surface,
                  color: palette[key],
                  borderColor: palette.border,
                }}
              >
                {key}
              </span>
            ))}
          </div>
          {!compact ? (
            <div className="flex items-end gap-2">
              <span
                className="inline-block h-3 w-3"
                style={{ background: palette.accent, borderRadius: tokens.radius }}
                title={`Radius ${tokens.radius}`}
              />
              <span
                className="inline-block h-4"
                style={{
                  width: tokens.spacing,
                  background: palette.surface2,
                  border: `1px solid ${palette.border}`,
                }}
                title={`Spacing ${tokens.spacing}`}
              />
              <span className="text-[10px] opacity-70">
                radius {tokens.radius} · space {tokens.spacing}
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
