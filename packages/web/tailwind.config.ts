import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#f5f1e8",
        surface: "#fffdf7",
        ink: "#1d2621",
        muted: "#5b665f",
        line: "#d8d0bf",
        accent: {
          DEFAULT: "#1f5c4a",
          strong: "#174537",
          soft: "#e3efe9",
        },
        status: {
          ok: { bg: "#e6f4ea", text: "#14532d", border: "#86c79a" },
          warn: { bg: "#fdf3d8", text: "#713f12", border: "#e0b45c" },
          danger: { bg: "#fde8e6", text: "#7f1d1d", border: "#e59a92" },
          info: { bg: "#e6f0fb", text: "#1e3a5f", border: "#93b8df" },
          neutral: { bg: "#efede6", text: "#3f4842", border: "#c9c4b8" },
          stale: { bg: "#f3e8ff", text: "#581c87", border: "#c4a1e8" },
        },
      },
      fontFamily: {
        display: ["Georgia", "'Iowan Old Style'", "'Palatino Linotype'", "serif"],
        sans: ["ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      boxShadow: {
        card: "0 1px 0 rgba(29, 38, 33, 0.06), 0 8px 24px -18px rgba(29, 38, 33, 0.35)",
      },
    },
  },
  plugins: [],
};

export default config;
