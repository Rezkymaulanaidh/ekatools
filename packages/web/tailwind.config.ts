import type { Config } from "tailwindcss";

const rgb = (token: string) => `rgb(var(--eka-${token}-rgb) / <alpha-value>)`;

const config: Config = {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: rgb("canvas"),
        surface: {
          DEFAULT: rgb("surface"),
          raised: rgb("surface-raised"),
        },
        ink: rgb("ink"),
        muted: rgb("muted"),
        line: {
          DEFAULT: rgb("line"),
          strong: rgb("line-strong"),
        },
        accent: {
          DEFAULT: rgb("accent"),
          strong: rgb("accent-strong"),
          soft: rgb("accent-soft"),
          foreground: rgb("on-accent"),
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
        sans: ["Avenir Next", "'Segoe UI'", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: [
          "'IBM Plex Mono'",
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Consolas",
          "monospace",
        ],
      },
      borderRadius: {
        sm: "8px",
        DEFAULT: "10px",
        md: "12px",
        lg: "14px",
        xl: "18px",
      },
      boxShadow: {
        card: "0 1px 2px rgb(var(--eka-ink-rgb) / 0.04), 0 16px 40px -28px rgb(var(--eka-ink-rgb) / 0.28)",
        overlay: "0 24px 64px -24px rgb(0 0 0 / 0.32), 0 4px 16px -8px rgb(0 0 0 / 0.16)",
      },
    },
  },
  plugins: [],
};

export default config;
