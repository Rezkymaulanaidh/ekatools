import { extractPrdDigest } from "@ekatools/shared";

export interface PrdDigestCardProps {
  content: unknown;
  compact?: boolean;
  fullOpen?: boolean;
  onOpenFull?: () => void;
}

export function PrdDigestCard({
  content,
  compact = false,
  fullOpen = false,
  onOpenFull,
}: PrdDigestCardProps) {
  const digest = extractPrdDigest(content);
  const requirementPreview = digest.requirementIds.slice(0, 8).join(", ");
  const extraCount = digest.requirementIds.length - 8;

  return (
    <div className="space-y-3" data-prd-digest={compact ? "compact" : "full"}>
      <div>
        <p className="text-sm font-medium leading-snug text-ink">{digest.title}</p>
        <p className={`mt-1 text-xs leading-relaxed text-muted ${compact ? "line-clamp-3" : ""}`}>
          {digest.summary}
        </p>
      </div>

      {!compact && digest.outline.length > 0 ? (
        <div>
          <p className="eka-kicker">Outline</p>
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {digest.outline.map((item) => (
              <li key={item} className="eka-chip">
                {item}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <span className="eka-chip">
          {digest.requirementCount} requirement{digest.requirementCount === 1 ? "" : "s"}
        </span>
        {digest.requirementIds.length > 0 ? (
          <span className="font-mono">
            {requirementPreview}
            {extraCount > 0 ? ` +${extraCount}` : ""}
          </span>
        ) : null}
      </div>

      {onOpenFull ? (
        <button
          type="button"
          onClick={onOpenFull}
          className="eka-button eka-button-secondary"
          aria-expanded={fullOpen}
        >
          {fullOpen ? "Close full PRD" : "Open full PRD"}
        </button>
      ) : null}
    </div>
  );
}
