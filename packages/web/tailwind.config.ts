import type { Config } from "tailwindcss";

const rgb = (token: string) => `rgb(var(--eka-${token}-rgb) / <alpha-value>)`;

const config: Config = {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: rgb("canvas"),
        surface: rgb("surface"),
        ink: rgb("ink"),
        muted: rgb("muted"),
        line: rgb("line"),
        accent: {
          DEFAULT: rgb("accent"),
          strong: rgb("accent-strong"),
          soft: rgb("accent-soft"),
        },
        status: {
          ok: {
            bg: rgb("status-ok-bg"),
            text: rgb("status-ok-text"),
            border: rgb("status-ok-border"),
          },
          warn: {
            bg: rgb("status-warn-bg"),
            text: rgb("status-warn-text"),
            border: rgb("status-warn-border"),
          },
          danger: {
            bg: rgb("status-danger-bg"),
            text: rgb("status-danger-text"),
            border: rgb("status-danger-border"),
          },
          info: {
            bg: rgb("status-info-bg"),
            text: rgb("status-info-text"),
            border: rgb("status-info-border"),
          },
          neutral: {
            bg: rgb("status-neutral-bg"),
            text: rgb("status-neutral-text"),
            border: rgb("status-neutral-border"),
          },
          stale: {
            bg: rgb("status-stale-bg"),
            text: rgb("status-stale-text"),
            border: rgb("status-stale-border"),
          },
        },
      },
      fontFamily: {
        display: ["Georgia", "'Iowan Old Style'", "'Palatino Linotype'", "serif"],
        sans: ["ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      boxShadow: {
        card: "0 1px 0 rgba(0, 0, 0, 0.08), 0 8px 24px -18px rgba(0, 0, 0, 0.45)",
      },
    },
  },
  plugins: [],
};

export default config;
