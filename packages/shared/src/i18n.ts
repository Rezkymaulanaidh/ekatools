import { z } from "zod";

export type OutputLanguage = "en" | "id";

export const outputLanguageSettingSchema = z.enum(["en", "id", "auto"]);

export type OutputLanguageSetting = z.infer<typeof outputLanguageSettingSchema>;

const INDONESIAN_HINTS =
  /\b(dan|yang|untuk|dengan|aplikasi|saya|ingin|buat|membuat|kelola|data)\b/i;

export function resolveOutputLanguage(
  setting: OutputLanguageSetting,
  idea: string,
): OutputLanguage {
  if (setting !== "auto") return setting;
  return INDONESIAN_HINTS.test(idea) ? "id" : "en";
}

const enCatalog: Record<string, string> = {
  "cli.init.created": 'Initialized ekatools project "{name}"',
};

const idCatalog: Record<string, string> = {};

export function t(
  key: string,
  params?: Record<string, string | number>,
  locale: OutputLanguage = "en",
): string {
  const catalog = locale === "id" ? idCatalog : enCatalog;
  const template = catalog[key] ?? enCatalog[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}
