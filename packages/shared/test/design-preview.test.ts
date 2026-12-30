import { describe, expect, it } from "vitest";
import { DESIGN_TEMPLATES, parseDesignTokens } from "../src";

describe("parseDesignTokens", () => {
  it("parses light and dark tokens from a built-in template", () => {
    const template = DESIGN_TEMPLATES.find((item) => item.id === "clean-product");
    expect(template).toBeDefined();
    const tokens = parseDesignTokens(template!.content);
    expect(tokens).not.toBeNull();
    expect(tokens!.defaultTheme).toBe("light");
    expect(tokens!.light.bg).toBe("#f7f8f6");
    expect(tokens!.light.accent).toBe("#1f6b4f");
    expect(tokens!.dark.bg).toBe("#101512");
    expect(tokens!.dark.accent).toBe("#63c79b");
  });

  it("handles dark-first templates with a light override", () => {
    const template = DESIGN_TEMPLATES.find((item) => item.id === "dev-tool-dense");
    expect(template).toBeDefined();
    const tokens = parseDesignTokens(template!.content);
    expect(tokens).not.toBeNull();
    expect(tokens!.defaultTheme).toBe("dark");
    expect(tokens!.dark.bg).toBe("#0d1117");
    expect(tokens!.light.bg).toBe("#f4f6f8");
    expect(tokens!.light.accent).toBe("#0969da");
  });

  it("returns null when no CSS color tokens exist", () => {
    expect(parseDesignTokens("# Guide\n\nOnly prose.")).toBeNull();
    expect(parseDesignTokens("```css\n:root { --font-sans: system-ui; }\n```")).toBeNull();
  });

  it("ignores unsafe values and disallowed properties", () => {
    const tokens = parseDesignTokens(`# Unsafe
\`\`\`css
:root {
  --color-bg: #101010;
  --color-accent: url(javascript:alert(1));
  --color-text: red; background: red;
  --font-sans: "Inter", sans-serif;
}
\`\`\`
`);
    expect(tokens).not.toBeNull();
    expect(tokens!.light.bg).toBe("#101010");
    expect(tokens!.light.accent).toBe("#1f6b4f");
    expect(tokens!.fontSans).toContain("Inter");
  });
});
