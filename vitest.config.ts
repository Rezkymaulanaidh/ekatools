import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@ekatools/shared": fromRoot("./packages/shared/src/index.ts"),
      "@ekatools/core": fromRoot("./packages/core/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    env: {
      NO_COLOR: "1",
    },
    include: ["packages/**/test/**/*.test.ts", "scripts/**/*.test.ts", "e2e/**/*.test.ts"],
    testTimeout: 30000,
    hookTimeout: 30000,
    coverage: {
      provider: "v8",
      include: ["packages/{shared,core,server}/src/**/*.ts"],
      exclude: ["**/*.d.ts"],
      thresholds: {
        lines: 70,
        functions: 70,
        branches: 60,
        statements: 70,
      },
    },
  },
});
