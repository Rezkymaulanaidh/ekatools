import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DesignPreview } from "../src/components/DesignPreview";
import { DesignChooser } from "../src/components/projects/DesignChooser";

const tokenMarkdown = `# Brand

\`\`\`css
:root {
  --color-bg: #f7f8f6;
  --color-surface: #ffffff;
  --color-surface-2: #eef1ee;
  --color-text: #17211c;
  --color-muted: #5b675f;
  --color-border: #dfe5df;
  --color-accent: #1f6b4f;
  --color-accent-text: #ffffff;
  --color-danger: #b42318;
  --color-success: #1f7a4d;
  --color-warning: #9a5b00;
  --radius: 12px;
  --space-4: 18px;
}
\`\`\`
`;

describe("DesignPreview", () => {
  it("renders a token-driven visual preview with swatches and theme controls", () => {
    const html = renderToStaticMarkup(createElement(DesignPreview, { content: tokenMarkdown }));
    expect(html).toContain('data-design-preview="tokens"');
    expect(html).toContain('aria-label="Color swatches"');
    expect(html).toContain('data-swatch="accent"');
    expect(html).toContain("#1f6b4f");
    expect(html).toContain("Visual preview");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Primary action");
    expect(html).toContain("Heading sample");
    expect(html).toContain("border-radius:12px");
  });

  it("renders compact previews and falls back to a text preview without tokens", () => {
    const tokensHtml = renderToStaticMarkup(
      createElement(DesignPreview, { content: tokenMarkdown, compact: true }),
    );
    expect(tokensHtml).toContain("Visual preview");
    expect(tokensHtml).not.toContain("Spacing and radius samples");

    const fallback = "# Plain guide\n\nUse calm surfaces and readable type.";
    const html = renderToStaticMarkup(
      createElement(DesignPreview, { content: fallback, compact: true }),
    );
    expect(html).toContain('data-design-preview="fallback"');
    expect(html).toContain("No design tokens found");
    expect(html).toContain("Plain guide");
    expect(html).not.toContain("Color swatches");
  });

  it("shows the visual preview inside the project design chooser", () => {
    const html = renderToStaticMarkup(
      createElement(DesignChooser, { value: { content: tokenMarkdown }, onChange: () => {} }),
    );
    expect(html).toContain('data-design-preview="tokens"');
    expect(html).toContain("Visual preview");
  });
});
