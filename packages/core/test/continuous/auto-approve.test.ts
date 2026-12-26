import { describe, expect, it } from "vitest";
import { isAutoApprovablePath } from "../../src/continuous/auto-approve";

describe("isAutoApprovablePath", () => {
  it.each([
    "docs/guide.md",
    "docs/nested/setup.txt",
    "README.md",
    "CHANGELOG.md",
    "notes/release.md",
    "tests/fixtures/sample.txt",
    "test/fixtures/sample.txt",
    "__fixtures__/a.txt",
    "tests/fixtures/docs/readme.md",
  ])("allows documentation, markdown, and fixture path %s", (path) => {
    expect(isAutoApprovablePath(path)).toBe(true);
  });

  it.each([
    "package.json",
    "packages/web/package.json",
    "bun.lock",
    "bun.lockb",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    ".github/workflows/ci.yml",
    ".github/README.md",
    ".gitlab-ci.yml",
    ".circleci/config.yml",
    "ci.yml",
    "workflow.yaml",
    ".env",
    ".env.local",
    "docs/.env.local",
    "docs/../package.json",
    "tests/fixtures/../../bun.lock",
    "docs/guide.md\\..\\package.json",
    "docs/%2e%2e/package.json",
    "/docs/guide.md",
    "C:/docs/guide.md",
    "docs//guide.md",
    "docs/./guide.md",
    "docs/guide.md\0",
    "",
  ])("rejects non-allowlisted or unsafe path %s", (path) => {
    expect(isAutoApprovablePath(path)).toBe(false);
  });
});
