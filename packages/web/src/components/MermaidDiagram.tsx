import mermaid from "mermaid";
import { useEffect, useState } from "react";
import { copyMermaid, downloadPng, downloadSvg } from "../lib/mermaid-export";

let mermaidInitialized = false;
let renderCounter = 0;

function ensureMermaidInitialized(): void {
  if (mermaidInitialized) return;
  const dark = typeof document !== "undefined" && document.documentElement.dataset.theme === "dark";
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: dark ? "dark" : "neutral",
    themeVariables: {
      fontFamily: "Avenir Next, Segoe UI, ui-sans-serif, system-ui, sans-serif",
      fontSize: "13px",
      primaryColor: dark ? "#1e332c" : "#e8f1ec",
      primaryTextColor: dark ? "#f0eee6" : "#1f2521",
      primaryBorderColor: dark ? "#3f6355" : "#9dbdae",
      lineColor: dark ? "#5c7066" : "#9aa69f",
      secondaryColor: dark ? "#24302a" : "#f4f1e9",
      tertiaryColor: dark ? "#1b221e" : "#fbfaf6",
    },
  });
  mermaidInitialized = true;
}

export interface MermaidDiagramProps {
  code: string;
  className?: string;
  title?: string;
}

function exportFilename(title: string, extension: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "diagram"}.${extension}`;
}

const toolbarButtonClass =
  "rounded-lg border border-line bg-surface px-2 py-1 text-[11px] font-medium text-muted transition-colors duration-150 hover:border-line-strong hover:text-ink disabled:cursor-not-allowed disabled:opacity-50";

export function MermaidDiagram({
  code,
  className = "",
  title = "Task dependency graph",
}: MermaidDiagramProps) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [exportError, setExportError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    ensureMermaidInitialized();
    renderCounter += 1;
    const id = `eka-mermaid-${renderCounter}`;

    const renderDiagram = async () => {
      try {
        const result = await mermaid.render(id, code);
        if (!cancelled) {
          setSvg(result.svg);
          setError(null);
        }
      } catch (renderError) {
        if (!cancelled) {
          setSvg(null);
          setError(renderError instanceof Error ? renderError.message : String(renderError));
        }
      }
    };

    void renderDiagram();
    return () => {
      cancelled = true;
    };
  }, [code]);

  const rendered = svg !== null;

  if (error) {
    return (
      <div
        role="alert"
        className={`rounded-xl border border-status-danger-border bg-status-danger-bg p-3.5 text-status-danger-text ${className}`}
      >
        <p className="text-xs font-medium">Diagram could not be rendered: {error}</p>
        <pre className="mt-2 overflow-auto whitespace-pre-wrap rounded-lg border border-status-danger-border/70 bg-surface/70 p-2.5 font-mono text-[11px]">
          {code}
        </pre>
      </div>
    );
  }

  const onCopy = async () => {
    const ok = await copyMermaid(code);
    setCopyState(ok ? "copied" : "failed");
  };

  const onDownloadSvg = () => {
    if (!svg) return;
    setExportError(null);
    downloadSvg(svg, exportFilename(title, "svg"));
  };

  const onDownloadPng = async () => {
    if (!svg) return;
    setExportError(null);
    try {
      await downloadPng(svg, exportFilename(title, "png"));
    } catch (pngError) {
      setExportError(pngError instanceof Error ? pngError.message : String(pngError));
    }
  };

  return (
    <div className={`space-y-2 ${className}`}>
      <div
        className="flex flex-wrap items-center gap-1.5"
        role="toolbar"
        aria-label="Diagram actions"
      >
        <button
          type="button"
          className={toolbarButtonClass}
          onClick={() => void onCopy()}
          disabled={!rendered}
          title="Copy Mermaid source"
        >
          {copyState === "copied" ? "Copied" : "Copy Mermaid"}
        </button>
        <button
          type="button"
          className={toolbarButtonClass}
          onClick={onDownloadSvg}
          disabled={!rendered}
          title="Download SVG"
        >
          Download SVG
        </button>
        <button
          type="button"
          className={toolbarButtonClass}
          onClick={() => void onDownloadPng()}
          disabled={!rendered}
          title="Download PNG (2x)"
        >
          Download PNG
        </button>
        <button
          type="button"
          className={toolbarButtonClass}
          onClick={() => setExpanded(true)}
          disabled={!rendered}
          title="Expand diagram"
        >
          Expand
        </button>
      </div>
      <div
        role="img"
        aria-label={title}
        className="min-h-32 overflow-x-auto rounded-xl border border-line bg-canvas p-3"
      >
        {svg ? (
          <div
            className="mx-auto w-full max-w-full [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
            // Mermaid returns sanitized SVG with securityLevel "strict".
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : (
          <p className="py-10 text-center text-[12px] text-muted" role="status">
            Loading diagram…
          </p>
        )}
      </div>
      {copyState === "failed" ? (
        <p className="text-[11px] text-status-danger-text" role="status">
          Could not copy to clipboard.
        </p>
      ) : null}
      {exportError ? (
        <p className="text-[11px] text-status-danger-text" role="status">
          PNG export failed: {exportError}
        </p>
      ) : null}
      {expanded && svg ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${title} expanded`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="max-h-full w-full max-w-6xl overflow-auto rounded-xl border border-line bg-surface p-4 shadow-overlay">
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="font-display text-lg text-ink">{title}</p>
              <button
                type="button"
                className="eka-button eka-button-secondary"
                onClick={() => setExpanded(false)}
              >
                Close
              </button>
            </div>
            <div
              className="[&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
