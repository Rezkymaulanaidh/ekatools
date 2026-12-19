import { describe, expect, it } from "vitest";
import { outputLanguageSettingSchema, resolveOutputLanguage, t } from "../src/i18n";

describe("resolveOutputLanguage", () => {
  it("detects Indonesian ideas in auto mode", () => {
    expect(resolveOutputLanguage("auto", "Aplikasi untuk mengelola data invoice")).toBe("id");
  });

  it("falls back to English for non-Indonesian ideas in auto mode", () => {
    expect(resolveOutputLanguage("auto", "Build a CLI todo app")).toBe("en");
  });

  it("honors explicit settings", () => {
    expect(resolveOutputLanguage("en", "Aplikasi untuk mengelola data")).toBe("en");
    expect(resolveOutputLanguage("id", "Build a CLI todo app")).toBe("id");
  });

  it("validates the setting enum", () => {
    expect(outputLanguageSettingSchema.parse("auto")).toBe("auto");
    expect(outputLanguageSettingSchema.safeParse("fr").success).toBe(false);
  });
});

describe("t", () => {
  it("interpolates parameters", () => {
    expect(t("cli.init.created", { name: "invoice-app" })).toBe(
      'Initialized ekatools project "invoice-app"',
    );
  });

  it("falls back to the key when missing", () => {
    expect(t("missing.key")).toBe("missing.key");
  });

  it("leaves unknown placeholders untouched", () => {
    expect(t("cli.init.created")).toContain("{name}");
  });
});
