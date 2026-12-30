export interface DesignThemeTokens {
  bg: string;
  surface: string;
  surface2: string;
  text: string;
  muted: string;
  border: string;
  accent: string;
  accentText: string;
  danger: string;
  success: string;
  warning: string;
  inkBlock: string;
  onBlock: string;
  colors: Record<string, string>;
}

export interface ParsedDesignTokens {
  defaultTheme: "light" | "dark";
  light: DesignThemeTokens;
  dark: DesignThemeTokens;
  fontSans: string;
  fontMono: string;
  radius: string;
  spacing: string;
}

const DEFAULT_LIGHT = {
  bg: "#f7f8f6",
  surface: "#ffffff",
  surface2: "#eef1ee",
  text: "#17211c",
  muted: "#5b675f",
  border: "#dfe5df",
  accent: "#1f6b4f",
  accentText: "#ffffff",
  danger: "#b42318",
  success: "#1f7a4d",
  warning: "#9a5b00",
  inkBlock: "#17211c",
  onBlock: "#ffffff",
};

const DEFAULT_DARK = {
  bg: "#101512",
  surface: "#18201b",
  surface2: "#233029",
  text: "#e8efe9",
  muted: "#9fb0a4",
  border: "#2c3830",
  accent: "#63c79b",
  accentText: "#0b1c13",
  danger: "#ff7b72",
  success: "#3fb950",
  warning: "#d29922",
  inkBlock: "#e8efe9",
  onBlock: "#101512",
};

const SAFE_TOKEN_NAME = /^--(color|font|radius|space|text)[a-z0-9-]*$/;
const SAFE_TOKEN_VALUE = /^[#(),.%\-\s/'"a-zA-Z0-9_]+$/;
const FORBIDDEN_VALUE = /(?:url\s*\(|expression\s*\(|javascript:|@import|[<>{};])/i;

function isSafeColorValue(value: string): boolean {
  if (!SAFE_TOKEN_VALUE.test(value) || FORBIDDEN_VALUE.test(value)) return false;
  return /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|lab|lch)\([^()]+\)|[a-z]+)$/i.test(value);
}

function isSafeGenericValue(value: string): boolean {
  return SAFE_TOKEN_VALUE.test(value) && !FORBIDDEN_VALUE.test(value);
}

function normalizeValue(value: string): string {
  return value.replace(/\s*!important\s*$/i, "").trim();
}

function parseDeclarations(body: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const declaration of body.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon <= 0) continue;
    const name = declaration.slice(0, colon).trim().toLowerCase();
    const value = normalizeValue(declaration.slice(colon + 1));
    if (!name || !value || !SAFE_TOKEN_NAME.test(name)) continue;
    if (name.startsWith("--color-")) {
      if (!isSafeColorValue(value)) continue;
    } else if (!isSafeGenericValue(value)) {
      continue;
    }
    result[name] = value;
  }
  return result;
}

function extractCssBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  const pattern = /```css\s*\n([\s\S]*?)```/gi;
  for (const match of markdown.matchAll(pattern)) {
    if (match[1]) blocks.push(match[1]);
  }
  return blocks;
}

function parseRules(css: string): {
  base: Record<string, string>;
  themes: Record<string, Record<string, string>>;
} {
  const base: Record<string, string> = {};
  const themes: Record<string, Record<string, string>> = { light: {}, dark: {} };
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of css.matchAll(rulePattern)) {
    const selector = (match[1] ?? "").trim();
    const declarations = parseDeclarations(match[2] ?? "");
    const themeMatch = selector.match(/\[data-theme\s*=\s*["']?(dark|light)["']?\]/i);
    if (themeMatch) {
      const theme = themeMatch[1]?.toLowerCase() as "light" | "dark";
      Object.assign(themes[theme] ?? {}, declarations);
    } else if (selector === ":root") {
      Object.assign(base, declarations);
    }
  }
  return { base, themes };
}

function looksDark(colors: Record<string, string>): boolean {
  const bg = colors["--color-bg"];
  if (!bg?.startsWith("#")) return false;
  let hex = bg.slice(1);
  if (hex.length === 3) {
    hex = hex
      .split("")
      .map((char) => `${char}${char}`)
      .join("");
  }
  if (hex.length < 6) return false;
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);
  const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
  return luminance < 0.45;
}

function themeTokens(
  colors: Record<string, string>,
  fallback: typeof DEFAULT_LIGHT,
): DesignThemeTokens {
  const extras: Record<string, string> = {};
  for (const [name, value] of Object.entries(colors)) {
    if (!name.startsWith("--color-")) continue;
    const key = name.slice("--color-".length);
    if (
      ![
        "bg",
        "surface",
        "surface-2",
        "text",
        "muted",
        "border",
        "accent",
        "accent-text",
        "danger",
        "success",
        "warning",
        "ink-block",
        "on-block",
      ].includes(key)
    ) {
      extras[key] = value;
    }
  }
  return {
    bg: colors["--color-bg"] ?? fallback.bg,
    surface: colors["--color-surface"] ?? fallback.surface,
    surface2: colors["--color-surface-2"] ?? fallback.surface2,
    text: colors["--color-text"] ?? fallback.text,
    muted: colors["--color-muted"] ?? fallback.muted,
    border: colors["--color-border"] ?? fallback.border,
    accent: colors["--color-accent"] ?? fallback.accent,
    accentText: colors["--color-accent-text"] ?? fallback.accentText,
    danger: colors["--color-danger"] ?? fallback.danger,
    success: colors["--color-success"] ?? fallback.success,
    warning: colors["--color-warning"] ?? fallback.warning,
    inkBlock: colors["--color-ink-block"] ?? fallback.inkBlock,
    onBlock: colors["--color-on-block"] ?? fallback.onBlock,
    colors: { ...colors },
  };
}

/**
 * Parse whitelisted design tokens from fenced CSS blocks in a DESIGN.md guide.
 * Returns null when the guide does not define any safe color tokens.
 */
export function parseDesignTokens(markdown: string): ParsedDesignTokens | null {
  if (typeof markdown !== "string" || markdown.length === 0) return null;
  const blocks = extractCssBlocks(markdown);
  if (blocks.length === 0) return null;

  let base: Record<string, string> = {};
  let themes: Record<string, Record<string, string>> = { light: {}, dark: {} };
  for (const block of blocks) {
    const parsed = parseRules(block);
    base = { ...base, ...parsed.base };
    themes = {
      light: { ...themes.light, ...parsed.themes.light },
      dark: { ...themes.dark, ...parsed.themes.dark },
    };
  }

  const baseColors: Record<string, string> = {};
  const allTokens: Record<string, string> = { ...base };
  for (const [name, value] of Object.entries(base)) {
    if (name.startsWith("--color-")) baseColors[name] = value;
  }
  for (const theme of ["light", "dark"] as const) {
    for (const [name, value] of Object.entries(themes[theme] ?? {})) {
      allTokens[name] = value;
    }
  }

  const baseIsDark = looksDark(baseColors);
  if (Object.keys(baseColors).length === 0) return null;

  const lightColors = { ...baseColors, ...themes.light };
  const darkColors = { ...baseColors, ...themes.dark };

  const fontSans =
    allTokens["--font-sans"] ??
    allTokens["--font-body"] ??
    allTokens["--font-display"] ??
    "system-ui, -apple-system, sans-serif";
  const fontMono = allTokens["--font-mono"] ?? "ui-monospace, SFMono-Regular, monospace";

  return {
    defaultTheme: baseIsDark ? "dark" : "light",
    light: themeTokens(lightColors, DEFAULT_LIGHT),
    dark: themeTokens(darkColors, DEFAULT_DARK),
    fontSans,
    fontMono,
    radius: allTokens["--radius"] ?? "10px",
    spacing: allTokens["--space-4"] ?? allTokens["--space-2"] ?? "16px",
  };
}
