export const DESIGN_TEMPLATE_IDS = [
  "clean-product",
  "editorial-warm",
  "dev-tool-dense",
  "bold-launch",
] as const;

export type DesignTemplateId = (typeof DESIGN_TEMPLATE_IDS)[number];

export interface DesignTemplate {
  id: DesignTemplateId;
  name: string;
  description: string;
  content: string;
}

export const MAX_DESIGN_MD_BYTES = 64 * 1024;

function designGuide(sections: {
  name: string;
  principles: string;
  tokens: string;
  typography: string;
  layout: string;
  components: string;
  motion: string;
  voice: string;
}): string {
  return `# ${sections.name} Design Guide

## Visual principles
${sections.principles}

## Design tokens
${sections.tokens}

Define tokens once as CSS custom properties and reuse them everywhere. The light and dark palettes must each meet WCAG AA contrast (4.5:1 for body text, 3:1 for large text and UI boundaries).

## Typography
${sections.typography}

Use local or system font stacks by default; never require a network font or external stylesheet to render the interface. Keep body text at least 14px (0.875rem) with comfortable line height (1.5–1.7) and a clear type scale.

## Layout and spacing
${sections.layout}

Use a 4px spacing scale, consistent container padding, and responsive layouts that reflow down to mobile widths without horizontal overflow. Align interactive controls and keep touch targets at least 44px on touch layouts.

## Components
${sections.components}

Show clear hover, focus-visible, active, disabled, loading, empty, and error states for every interactive component. Use semantic HTML first (button, a, label, fieldset) before adding ARIA.

## Motion
${sections.motion}

Keep motion subtle and purposeful: short durations (120–220ms), ease-out enters, and no essential information conveyed only through animation. Honor prefers-reduced-motion by disabling transforms, loops, and pulses while keeping state changes visible.

## Accessibility
- Maintain AA contrast for text, icons, and focus rings in both light and dark palettes.
- Every control is keyboard reachable with a visible :focus-visible ring; dialogs trap and restore focus.
- Form fields have programmatic labels, helpful error text, and aria-invalid where appropriate.
- Never rely on color alone; pair status colors with text or icons.
- Provide text alternatives for icons and decorative images, and respect reduced-motion settings.

## Voice and rules
${sections.voice}

### Do
- Prefer clear, concise labels over clever copy.
- Reuse tokens and existing components instead of one-off styles.
- Preserve alignment, spacing rhythm, and consistent icon sizing.

### Don't
- Don't use purple gradients, glow effects, gradient text, emoji labels, or pulsing decoration as visual filler.
- Don't add network fonts, icon packs, or animation libraries by default.
- Don't ship motion that ignores prefers-reduced-motion or hides focus indicators.

## Stack adaptation
This guide is stack-agnostic. Translate the tokens into your framework's styling mechanism (CSS variables, Tailwind theme, CSS-in-JS, or native theme objects) and preserve the same values and behavior. If the project stack has established UI primitives, adapt these rules to them rather than adding a parallel UI system.`;
}

const templates: DesignTemplate[] = [
  {
    id: "clean-product",
    name: "Clean Product",
    description:
      "Calm, high-clarity product UI with generous whitespace and restrained evergreen accents.",
    content: designGuide({
      name: "Clean Product",
      principles:
        "Prioritize clarity, calm density, and predictable hierarchy. One primary action per view; surfaces stay light with subtle borders and generous whitespace. Accent color is reserved for primary actions and active states.",
      tokens: `\`\`\`css
:root {
  --color-bg: #f7f8f6;
  --color-surface: #ffffff;
  --color-text: #17211c;
  --color-muted: #5b675f;
  --color-border: #dfe5df;
  --color-accent: #1f6b4f;
  --color-accent-text: #ffffff;
  --color-danger: #b42318;
  --color-success: #1f7a4d;
  --color-warning: #9a5b00;
}
:root[data-theme="dark"] {
  --color-bg: #101512;
  --color-surface: #18201b;
  --color-text: #e8efe9;
  --color-muted: #9fb0a4;
  --color-border: #2c3830;
  --color-accent: #63c79b;
  --color-accent-text: #0b1c13;
}
\`\`\``,
      typography:
        "Use a clean system sans stack such as Inter if locally available, then ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif. Use a single family across UI and headings, with headings at semibold weight and body at regular.",
      layout:
        "Use a centered max-width content column, a 240–280px sidebar on desktop, and single-column stacking on mobile. Separate sections with 24–32px gaps and use cards with 12px radius and 1px borders instead of heavy shadows.",
      components:
        "Buttons use 8–10px radius, medium weight labels, and clear primary/secondary/quiet hierarchy. Inputs use visible labels above the field, 10px radius, and a 2px accent focus ring. Status badges combine a soft tinted background with readable text.",
      motion:
        "Use fast opacity/translate fades for panels and lists (160–200ms). Keep hover transitions limited to border, background, and shadow color; pulse only live indicators.",
      voice:
        "Write direct, helpful, sentence-case English. Errors state what happened and how to fix it. Empty states suggest the next action in one short sentence.",
    }),
  },
  {
    id: "editorial-warm",
    name: "Editorial Warm",
    description:
      "Warm paper palette, serif display headings, and magazine-style rhythm for storytelling interfaces.",
    content: designGuide({
      name: "Editorial Warm",
      principles:
        "Lead with typography, warmth, and story. Use a paper-toned background, serif display headings, and editorial spacing with clear reading measure. Color supports content rather than competing with it.",
      tokens: `\`\`\`css
:root {
  --color-bg: #f6f0e6;
  --color-surface: #fffaf1;
  --color-text: #2a211a;
  --color-muted: #6b5d50;
  --color-border: #dfd2bf;
  --color-accent: #a4482a;
  --color-accent-text: #fffaf1;
  --color-danger: #9b2c22;
  --color-success: #3f6b3a;
  --color-warning: #8a5a10;
}
:root[data-theme="dark"] {
  --color-bg: #1a1511;
  --color-surface: #231c16;
  --color-text: #f1e7da;
  --color-muted: #bcae9d;
  --color-border: #40342a;
  --color-accent: #e28b68;
  --color-accent-text: #21130d;
}
\`\`\``,
      typography:
        "Pair a serif display face (Iowan Old Style, Georgia, 'Times New Roman', serif) for headings with a readable system sans or humanist sans for body and controls. Avoid loading remote fonts; rely on locally installed or system faces. Keep reading measure at 60–75 characters.",
      layout:
        "Use asymmetric editorial layouts with a dominant content column and narrower rail for metadata. Generous vertical rhythm (body line height ~1.65) and clear section dividers. Collapse to a single column on mobile while keeping headline hierarchy.",
      components:
        "Buttons are slightly squared (4–6px radius) with confident weight; secondary actions use underlined or quiet styled links. Cards use warm surface fills and hairline borders, avoiding glossy shadows. Pull quotes and callouts use an accent left rule.",
      motion:
        "Use restrained fades and small vertical rises for article and card reveals (200–260ms). No bouncing or looping decoration; hover changes stay to color and underline.",
      voice:
        "Write with warmth, specificity, and a human editorial tone. Headlines can be evocative but must remain clear. Avoid hype and jargon; captions add context rather than repeat the heading.",
    }),
  },
  {
    id: "dev-tool-dense",
    name: "Dev Tool Dense",
    description:
      "Compact, information-rich dark-first interface optimized for terminals, logs, and power users.",
    content: designGuide({
      name: "Dev Tool Dense",
      principles:
        "Optimize for information density, scanability, and keyboard speed. Dark-first neutral surfaces, monospace for data, and tight spacing keep logs, tables, and controls visible together. Accent highlights selection, focus, and live state.",
      tokens: `\`\`\`css
:root {
  --color-bg: #0d1117;
  --color-surface: #151b23;
  --color-surface-2: #1c2430;
  --color-text: #e6edf3;
  --color-muted: #9aa7b4;
  --color-border: #2d3744;
  --color-accent: #4ea1ff;
  --color-accent-text: #06111f;
  --color-danger: #ff7b72;
  --color-success: #3fb950;
  --color-warning: #d29922;
}
:root[data-theme="light"] {
  --color-bg: #f4f6f8;
  --color-surface: #ffffff;
  --color-surface-2: #eef1f5;
  --color-text: #141b23;
  --color-muted: #566270;
  --color-border: #cfd7e0;
  --color-accent: #0969da;
  --color-accent-text: #ffffff;
}
\`\`\``,
      typography:
        "Use the UI system sans stack for labels and controls, and a local monospace stack (ui-monospace, SFMono-Regular, Menlo, Consolas, monospace) for logs, code, IDs, and numeric data. Body and control sizes can be compact (13px) but never below 12px for primary text; keep line height readable for logs (1.5).",
      layout:
        "Prefer split panes, sticky toolbars, and full-width data tables over oversized cards. Use 4–8px spacing increments and 1px borders. Ensure wide tables scroll horizontally inside their own container rather than overflowing the page; collapse panes into tabs on narrow screens.",
      components:
        "Buttons are compact (28–32px height) with clear focus rings and monospace shortcut hints. Tables and lists support dense rows, hover highlight, and selected-row accent. Status uses small colored dots plus text; tooltips and popovers must be keyboard accessible.",
      motion:
        "Keep motion minimal (100–140ms color/opacity changes) so dense views do not feel busy. Avoid layout-shifting animation; pulse only active/live indicators, and disable pulses under reduced motion.",
      voice:
        "Write terse, precise, technical English. Prefer concrete nouns and verbs, show commands and values verbatim, and put remediation steps directly in errors. Avoid decorative copy.",
    }),
  },
  {
    id: "bold-launch",
    name: "Bold Launch",
    description:
      "High-contrast expressive landing style with oversized type, dramatic blocks, and confident CTAs.",
    content: designGuide({
      name: "Bold Launch",
      principles:
        "Make a strong first impression with oversized display type, high-contrast blocks, and one unmistakable primary call to action. Use asymmetry and bold color fields deliberately, while keeping content readable and focused.",
      tokens: `\`\`\`css
:root {
  --color-bg: #fdfbf5;
  --color-surface: #ffffff;
  --color-text: #111111;
  --color-muted: #4f4f4f;
  --color-border: #1d1d1d;
  --color-accent: #ff5a36;
  --color-accent-text: #111111;
  --color-ink-block: #111111;
  --color-on-block: #fdfbf5;
  --color-danger: #b42318;
  --color-success: #1f7a4d;
  --color-warning: #9a5b00;
}
:root[data-theme="dark"] {
  --color-bg: #0f0f0f;
  --color-surface: #1a1a1a;
  --color-text: #f8f5ec;
  --color-muted: #bdb8ac;
  --color-border: #f8f5ec;
  --color-accent: #ff7a5c;
  --color-accent-text: #111111;
  --color-ink-block: #f8f5ec;
  --color-on-block: #111111;
}
\`\`\``,
      typography:
        "Use an expressive local/system display stack with heavy weights for hero headings (clamp scale from 40px mobile to 72px+ desktop), paired with a neutral sans for body. Tighten heading line height (1.02–1.1) and keep body copy at a comfortable 16–18px with 1.55 line height; avoid remote fonts.",
      layout:
        "Build bold full-width sections with clear contrast bands and generous hero spacing, then collapse to stacked mobile blocks. Constrain body copy to a readable measure and avoid overlapping text on decorative blocks. Use large buttons (48–56px height) in hero areas.",
      components:
        "Buttons use strong fills, thick borders or offset shadows, and clear labels. Cards may use prominent borders and flat color fields rather than soft shadows. Keep interactive states obvious (inverted colors, visible focus rings) and never rely on hover alone.",
      motion:
        "Use a decisive hero entrance (staggered fade/rise under 350ms) and restrained hover lifts (2–4px) on major cards. Avoid infinite decorative motion; reduce all transforms and loops under prefers-reduced-motion.",
      voice:
        "Write confident, concrete launch copy: short headline, specific benefit, and one clear CTA. Avoid vague superlatives and filler; supporting copy should answer who it is for and what happens next.",
    }),
  },
];

export const DESIGN_TEMPLATES: readonly DesignTemplate[] = templates;

export function getDesignTemplate(id: DesignTemplateId): DesignTemplate {
  const template = templates.find((entry) => entry.id === id);
  if (!template) throw new Error(`Unknown design template: ${id}`);
  return template;
}

export function isDesignTemplateId(value: unknown): value is DesignTemplateId {
  return typeof value === "string" && (DESIGN_TEMPLATE_IDS as readonly string[]).includes(value);
}
