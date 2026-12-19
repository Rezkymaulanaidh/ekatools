import { EkaError } from "@ekatools/shared";

export interface ManagedBlockMarkers {
  start: string;
  end: string;
}

export function managedMarkers(id: string): ManagedBlockMarkers {
  return {
    start: `<!-- >>> ekatools:${id} >>> -->`,
    end: `<!-- <<< ekatools:${id} <<< -->`,
  };
}

export function upsertManagedBlock(existing: string, id: string, body: string): string {
  const { start, end } = managedMarkers(id);
  const startIndex = existing.indexOf(start);
  const endIndex = existing.indexOf(end);

  if (startIndex === -1 && endIndex === -1) {
    const block = `${start}\n${body}\n${end}\n`;
    if (existing.length === 0) return block;
    const separator = existing.endsWith("\n") ? "\n" : "\n\n";
    return `${existing}${separator}${block}`;
  }

  if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Managed block "${id}" has unbalanced or inverted markers`,
      {
        remediation: `Restore both markers for ekatools:${id} or remove them and retry.`,
      },
    );
  }

  const before = existing.slice(0, startIndex);
  const after = existing.slice(endIndex + end.length);
  return `${before}${start}\n${body}\n${end}${after}`;
}
