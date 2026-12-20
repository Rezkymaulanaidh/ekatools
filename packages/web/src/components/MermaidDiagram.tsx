import mermaid from "mermaid";
import { useEffect, useState } from "react";

let mermaidInitialized = false;
let renderCounter = 0;

function ensureMermaidInitialized(): void {
  if (mermaidInitialized) return;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "default",
  });
  mermaidInitialized = true;
}

export interface MermaidDiagramProps {
  code: string;
  className?: string;
}

export function MermaidDiagram({ code, className = "" }: MermaidDiagramProps) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  if (error) {
    return (
      <div
        role="alert"
        className={`rounded-sm border border-status-danger-border bg-status-danger-bg p-3 text-status-danger-text ${className}`}
      >
        <p className="text-xs font-semibold">Diagram could not be rendered: {error}</p>
        <pre className="mt-2 overflow-auto whitespace-pre-wrap rounded-sm border border-status-danger-border/70 bg-surface/70 p-2 font-mono text-[11px]">
          {code}
        </pre>
      </div>
    );
  }

  return (
    <div
      role="img"
      aria-label="Task dependency graph"
      className={`min-h-32 overflow-x-auto rounded-sm border border-line bg-surface p-3 ${className}`}
    >
      {svg ? (
        <div
          className="mx-auto w-full max-w-full [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
          // Mermaid returns sanitized SVG with securityLevel "strict".
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <p className="py-10 text-center font-mono text-[11px] text-muted" role="status">
          Loading…
        </p>
      )}
    </div>
  );
}
