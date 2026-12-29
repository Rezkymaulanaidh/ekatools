import { randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type DesignFileResponse,
  type DesignInput,
  EkaError,
  getDesignTemplate,
  MAX_DESIGN_MD_BYTES,
} from "@ekatools/shared";
import { redactSecrets } from "../export/secret-scan";

export const DESIGN_FILE_NAME = "DESIGN.md";

function designPath(rootPath: string): string {
  return join(rootPath, DESIGN_FILE_NAME);
}

function assertRegularOrMissing(rootPath: string): "missing" | "file" {
  const path = designPath(rootPath);
  let stats: ReturnType<typeof lstatSync>;
  try {
    stats = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
  if (stats.isSymbolicLink()) {
    throw new EkaError(
      "VALIDATION_ERROR",
      "DESIGN.md must be a regular file; symbolic links are not allowed.",
    );
  }
  if (!stats.isFile()) {
    throw new EkaError("VALIDATION_ERROR", "DESIGN.md must be a regular file, not a directory.");
  }
  return "file";
}

export function assertDesignFileAbsent(rootPath: string): void {
  const path = designPath(rootPath);
  try {
    lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new EkaError(
    "VALIDATION_ERROR",
    "DESIGN.md already exists in this project folder. Choose Replace or keep the existing file.",
  );
}

export function resolveDesignContent(input: DesignInput): string {
  let content: string;
  if ("template" in input) {
    content = getDesignTemplate(input.template).content;
  } else {
    content = input.content;
  }
  if (typeof content !== "string" || content.trim().length === 0) {
    throw new EkaError("VALIDATION_ERROR", "DESIGN.md cannot be empty.");
  }
  if (content.includes("\0")) {
    throw new EkaError("VALIDATION_ERROR", "DESIGN.md cannot contain NUL bytes.");
  }
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > MAX_DESIGN_MD_BYTES) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `DESIGN.md must be at most ${MAX_DESIGN_MD_BYTES} bytes (received ${bytes}).`,
    );
  }
  return content;
}

export function readDesignFile(
  rootPath: string,
  opts: { maxBytes?: number } = {},
): DesignFileResponse {
  const maxBytes = opts.maxBytes ?? MAX_DESIGN_MD_BYTES;
  const state = assertRegularOrMissing(rootPath);
  if (state === "missing") {
    return { exists: false, content: null, truncated: false, maxBytes };
  }
  const path = designPath(rootPath);
  const stats = lstatSync(path);
  const bytesToRead = Math.min(stats.size, maxBytes);
  const buffer = Buffer.alloc(bytesToRead);
  if (bytesToRead > 0) {
    const fd = openSync(path, "r");
    try {
      let offset = 0;
      while (offset < bytesToRead) {
        const read = readSync(fd, buffer, offset, bytesToRead - offset, offset);
        if (read <= 0) break;
        offset += read;
      }
    } finally {
      closeSync(fd);
    }
  }
  return {
    exists: true,
    content: buffer.toString("utf8"),
    truncated: stats.size > maxBytes,
    maxBytes,
  };
}

export function writeDesignFile(
  rootPath: string,
  input: DesignInput,
  opts: { allowOverwrite?: boolean } = {},
): DesignFileResponse {
  const content = resolveDesignContent(input);
  const state = assertRegularOrMissing(rootPath);
  if (state === "file" && opts.allowOverwrite === false) {
    throw new EkaError(
      "VALIDATION_ERROR",
      "DESIGN.md already exists in this project folder. Choose Replace or keep the existing file.",
    );
  }
  mkdirSync(rootPath, { recursive: true });
  const path = designPath(rootPath);
  const tempPath = join(rootPath, `.${randomUUID()}.DESIGN.md.tmp`);
  try {
    writeFileSync(tempPath, content, "utf8");
    renameSync(tempPath, path);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore cleanup errors when the temp file was never created.
    }
    throw error;
  }
  return readDesignFile(rootPath);
}

export function removeDesignFile(rootPath: string): { removed: boolean } {
  const state = assertRegularOrMissing(rootPath);
  if (state === "missing") return { removed: false };
  unlinkSync(designPath(rootPath));
  return { removed: true };
}

export function loadDesignGuideForPrompt(
  rootPath: string,
  knownSecrets: readonly string[] = [],
): { content: string; truncated: boolean } | null {
  try {
    const file = readDesignFile(rootPath);
    if (!file.exists || file.content === null) return null;
    return {
      content: redactSecrets(file.content, [...knownSecrets]),
      truncated: file.truncated,
    };
  } catch {
    return null;
  }
}
