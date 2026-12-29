import { MAX_DESIGN_MD_BYTES } from "@ekatools/shared";

const MARKDOWN_EXTENSION = /\.(md|markdown)$/i;

export interface ImportedDesignFile {
  name: string;
  size: number;
  text(): Promise<string>;
}

export type ReadImportedDesignFileResult =
  { ok: true; content: string; name: string } | { ok: false; error: string };

export async function readImportedDesignFile(
  file: ImportedDesignFile,
): Promise<ReadImportedDesignFileResult> {
  if (!MARKDOWN_EXTENSION.test(file.name)) {
    return { ok: false, error: "Choose a Markdown file (.md or .markdown)." };
  }
  if (file.size > MAX_DESIGN_MD_BYTES) {
    return {
      ok: false,
      error: `DESIGN.md must be at most ${Math.floor(MAX_DESIGN_MD_BYTES / 1024)} KiB.`,
    };
  }
  let content: string;
  try {
    content = await file.text();
  } catch {
    return { ok: false, error: "Could not read the selected file." };
  }
  if (new TextEncoder().encode(content).byteLength > MAX_DESIGN_MD_BYTES) {
    return {
      ok: false,
      error: `DESIGN.md must be at most ${Math.floor(MAX_DESIGN_MD_BYTES / 1024)} KiB.`,
    };
  }
  if (content.includes("\0")) {
    return { ok: false, error: "DESIGN.md cannot contain NUL bytes." };
  }
  if (content.trim().length === 0) {
    return { ok: false, error: "DESIGN.md cannot be empty." };
  }
  return { ok: true, content, name: file.name };
}

export function designPreviewExcerpt(content: string, maxChars = 400): string {
  const trimmed = content.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return trimmed.slice(0, Math.max(0, maxChars));
}
