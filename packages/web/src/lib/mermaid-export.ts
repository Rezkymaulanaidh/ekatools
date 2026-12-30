export interface DownloadDeps {
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  triggerDownload?: (href: string, filename: string) => void;
}

export interface ClipboardLike {
  writeText(text: string): Promise<void>;
}

export async function copyMermaid(
  code: string,
  clipboard?: ClipboardLike | null,
): Promise<boolean> {
  const target =
    clipboard === undefined
      ? typeof navigator !== "undefined"
        ? navigator.clipboard
        : undefined
      : clipboard;
  if (!target) return false;
  try {
    await target.writeText(code);
    return true;
  } catch {
    return false;
  }
}

function defaultTriggerDownload(href: string, filename: string): void {
  if (typeof document === "undefined") return;
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function downloadBlob(blob: Blob, filename: string, deps: DownloadDeps = {}): void {
  const createObjectURL = deps.createObjectURL ?? ((value: Blob) => URL.createObjectURL(value));
  const revokeObjectURL = deps.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));
  const triggerDownload = deps.triggerDownload ?? defaultTriggerDownload;
  const url = createObjectURL(blob);
  try {
    triggerDownload(url, filename);
  } finally {
    revokeObjectURL(url);
  }
}

export function downloadSvg(svg: string, filename: string, deps: DownloadDeps = {}): void {
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  downloadBlob(blob, filename, deps);
}

export const PNG_EXPORT_SCALE = 2;

export interface PngExportImage {
  width: number;
  height: number;
}

export interface PngExportContext {
  drawImage(image: PngExportImage, dx: number, dy: number, width: number, height: number): void;
}

export interface PngExportCanvas {
  width: number;
  height: number;
  getContext(type: "2d"): PngExportContext | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string): void;
}

export interface PngExportDeps extends DownloadDeps {
  scale?: number;
  loadImage?: (svg: string) => Promise<PngExportImage>;
  createCanvas?: (width: number, height: number) => PngExportCanvas;
}

function parsePositiveNumber(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^\s*([0-9]+(?:\.[0-9]+)?)/.exec(value);
  if (!match) return null;
  const parsed = Number.parseFloat(match[1] ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function extractSvgDimensions(svg: string): { width: number; height: number } | null {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? "";
  const viewBox = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(root)?.[1];
  if (viewBox) {
    const parts = viewBox
      .trim()
      .split(/[\s,]+/)
      .map((part) => Number.parseFloat(part));
    if (parts.length === 4) {
      const width = parts[2] ?? 0;
      const height = parts[3] ?? 0;
      if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
        return { width, height };
      }
    }
  }
  const width = parsePositiveNumber(/\bwidth\s*=\s*["']([^"']+)["']/i.exec(root)?.[1]);
  const height = parsePositiveNumber(/\bheight\s*=\s*["']([^"']+)["']/i.exec(root)?.[1]);
  if (width && height) return { width, height };
  return null;
}

export function pngDimensions(
  width: number,
  height: number,
  scale: number = PNG_EXPORT_SCALE,
): { width: number; height: number } {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    width: Math.max(1, Math.round(width * safeScale)),
    height: Math.max(1, Math.round(height * safeScale)),
  };
}

function defaultLoadImage(svg: string): Promise<PngExportImage> {
  return new Promise((resolve, reject) => {
    if (typeof Image === "undefined" || typeof URL === "undefined") {
      reject(new Error("Image loading is unavailable in this environment"));
      return;
    }
    const svgBlob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(svgBlob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      const dimensions = extractSvgDimensions(svg) ?? {
        width: image.naturalWidth || image.width || 800,
        height: image.naturalHeight || image.height || 600,
      };
      resolve(dimensions);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not load diagram as an image"));
    };
    image.src = url;
  });
}

function defaultCreateCanvas(width: number, height: number): PngExportCanvas {
  if (typeof document === "undefined") {
    throw new Error("Canvas rendering is unavailable in this environment");
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas as unknown as PngExportCanvas;
}

export async function downloadPng(
  svg: string,
  filename: string,
  deps: PngExportDeps = {},
): Promise<void> {
  const scale = deps.scale ?? PNG_EXPORT_SCALE;
  const image = await (deps.loadImage ?? defaultLoadImage)(svg);
  const base = extractSvgDimensions(svg) ??
    (image.width > 0 && image.height > 0 ? image : null) ?? { width: 800, height: 600 };
  const size = pngDimensions(base.width, base.height, scale);
  const canvas = (deps.createCanvas ?? defaultCreateCanvas)(size.width, size.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2D canvas context unavailable");
  context.drawImage(image, 0, 0, size.width, size.height);
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((value) => resolve(value), "image/png");
  });
  if (!blob) throw new Error("PNG export failed");
  downloadBlob(blob, filename, deps);
}
