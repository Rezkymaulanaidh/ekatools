import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectConfig } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { CHAT_OUTPUT_MAX_BYTES, CHAT_WRITE_MAX_BYTES } from "../../src/chat/constants";
import {
  type ChatToolRuntimeContext,
  classifyChatToolScope,
  executeChatToolCall,
  getChatToolDefinitions,
  prepareChatToolCall,
  resolveChatPath,
  validateChatToolInput,
} from "../../src/chat/tool-broker";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];

function tempDir(prefix = "ekatools-chat-tool-"): string {
  const dir = makeTempDir(prefix);
  tempDirs.push(dir);
  return dir;
}

function baseContext(
  root: string,
  overrides: Partial<ChatToolRuntimeContext> = {},
): ChatToolRuntimeContext {
  return {
    projectRoot: root,
    homeDir: root,
    policy: defaultProjectConfig({ id: "prj_test", name: "Test" }).policy,
    ...overrides,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    removeDir(dir);
  }
});

describe("getChatToolDefinitions", () => {
  it("exposes all eleven tools with camelCase parameter schemas", () => {
    const defs = getChatToolDefinitions();
    expect(defs.map((def) => def.name)).toEqual([
      "read_file",
      "list_dir",
      "search_files",
      "write_file",
      "edit_file",
      "run_command",
      "git_diff",
      "git_log",
      "project_summary",
      "read_artifact",
      "task_details",
    ]);
    const props = (name: string) => {
      const def = defs.find((item) => item.name === name);
      const parameters = def?.parameters as {
        properties?: Record<string, unknown>;
        required?: string[];
      };
      return {
        properties: Object.keys(parameters.properties ?? {}),
        required: parameters.required,
      };
    };
    expect(props("read_file")).toEqual({
      properties: ["path", "offset", "limit"],
      required: ["path"],
    });
    expect(props("list_dir")).toEqual({ properties: ["path"], required: ["path"] });
    expect(props("search_files")).toEqual({
      properties: ["path", "query", "glob"],
      required: ["path", "query"],
    });
    expect(props("write_file")).toEqual({
      properties: ["path", "content"],
      required: ["path", "content"],
    });
    expect(props("edit_file")).toEqual({
      properties: ["path", "oldText", "newText", "replaceAll"],
      required: ["path", "oldText", "newText"],
    });
    expect(props("run_command")).toEqual({
      properties: ["command", "cwd", "timeout"],
      required: ["command"],
    });
  });
});

describe("resolveChatPath and classifyChatToolScope", () => {
  it("resolves relative paths against the project root or home directory", () => {
    const projectRoot = "/tmp/example-project";
    const homeDir = "/tmp/example-home";
    const projectCtx = { projectRoot, homeDir };
    expect(resolveChatPath("src/app.ts", projectCtx)).toBe(join(projectRoot, "src/app.ts"));
    expect(resolveChatPath("notes.txt", { projectRoot: null, homeDir })).toBe(
      join(homeDir, "notes.txt"),
    );
    expect(resolveChatPath("~/notes.txt", projectCtx)).toBe(join(homeDir, "notes.txt"));
    expect(resolveChatPath("/etc/hosts", projectCtx)).toBe("/etc/hosts");
    expect(() => resolveChatPath("", projectCtx)).toThrow(/VALIDATION|non-empty/);
    expect(() => resolveChatPath("bad\0path", projectCtx)).toThrow(/VALIDATION|NUL/);
  });

  it("classifies inside/outside project scope for paths and command cwd", () => {
    const projectRoot = "/tmp/example-project";
    const homeDir = "/tmp/example-home";
    const ctx = { projectRoot, homeDir };
    expect(classifyChatToolScope("read_file", { path: "src/app.ts" }, ctx)).toBe("inside_project");
    expect(classifyChatToolScope("read_file", { path: "../outside.txt" }, ctx)).toBe(
      "outside_project",
    );
    expect(classifyChatToolScope("read_file", { path: "/etc/hosts" }, ctx)).toBe("outside_project");
    expect(
      classifyChatToolScope("read_file", { path: "notes.txt" }, { projectRoot: null, homeDir }),
    ).toBe("outside_project");
    expect(
      classifyChatToolScope(
        "run_command",
        { command: "echo ok", cwd: join(projectRoot, "sub") },
        ctx,
      ),
    ).toBe("inside_project");
    expect(classifyChatToolScope("run_command", { command: "echo ok" }, ctx)).toBe(
      "inside_project",
    );
    expect(classifyChatToolScope("run_command", { command: "echo ok", cwd: "~" }, ctx)).toBe(
      "outside_project",
    );
  });

  it("uses real paths so symlinks cannot widen the project scope", () => {
    const root = tempDir();
    const outside = tempDir();
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(outside, join(root, "escape-dir"));
    symlinkSync(join(root, "missing.txt"), join(root, "dangling.txt"));
    const ctx = { projectRoot: root, homeDir: root };
    expect(classifyChatToolScope("read_file", { path: "escape-dir/secret.txt" }, ctx)).toBe(
      "outside_project",
    );
    expect(classifyChatToolScope("read_file", { path: "dangling.txt" }, ctx)).toBe(
      "outside_project",
    );
  });
});

describe("prepareChatToolCall", () => {
  it("allows normal commands and denies hard-policy commands including compound commands", () => {
    const root = tempDir();
    const ctx = baseContext(root);
    const allowed = prepareChatToolCall("run_command", { command: "echo ok" }, ctx);
    expect(allowed.policyDecision).toBe("allow");
    expect(allowed.riskWarning).toBeNull();
    expect(allowed.scope).toBe("inside_project");

    const denied = prepareChatToolCall("run_command", { command: "sudo ls" }, ctx);
    expect(denied.policyDecision).toBe("deny");
    expect(denied.policyReason).toMatch(/sudo/);

    const compound = prepareChatToolCall("run_command", { command: "echo ok && sudo ls" }, ctx);
    expect(compound.policyDecision).toBe("deny");
  });

  it("flags confirmation-pattern commands as ask with a risk warning", () => {
    const root = tempDir();
    const ctx = baseContext(root);
    const rm = prepareChatToolCall("run_command", { command: "rm -rf node_modules" }, ctx);
    expect(rm.policyDecision).toBe("ask");
    expect(rm.riskWarning).toBeTruthy();
    const reset = prepareChatToolCall("run_command", { command: "git reset --hard" }, ctx);
    expect(reset.policyDecision).toBe("ask");
    expect(reset.riskWarning).toBeTruthy();
  });

  it("rejects invalid arguments, missing fields, oversized writes, and excessive timeouts", () => {
    const root = tempDir();
    const ctx = baseContext(root);
    expect(() => prepareChatToolCall("read_file", {}, ctx)).toThrow(/Invalid input/);
    expect(() => validateChatToolInput("read_file", { path: 123 })).toThrow(/Invalid input/);
    expect(() =>
      prepareChatToolCall("run_command", { command: "echo hi", timeout: 301 }, ctx),
    ).toThrow(/Invalid input/);
    expect(() =>
      prepareChatToolCall(
        "write_file",
        { path: "big.txt", content: "x".repeat(CHAT_WRITE_MAX_BYTES + 1) },
        ctx,
      ),
    ).toThrow(/Invalid input/);
    expect(() => validateChatToolInput("unknown_tool" as never, {})).toThrow(/Invalid input/);
  });
});

describe("executeChatToolCall file tools", () => {
  it("reads numbered lines with offset/limit, lists, searches, writes, and edits files", async () => {
    const root = tempDir();
    const ctx = baseContext(root);
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "alpha.ts"), "line one\nneedle alpha\nline three\n");
    writeFileSync(join(root, "src", "beta.js"), "needle beta\n");

    const read = await executeChatToolCall(
      prepareChatToolCall("read_file", { path: "src/alpha.ts", offset: 2, limit: 1 }, ctx),
      ctx,
    );
    expect(read.ok).toBe(true);
    expect(read.output).toBe("2: needle alpha");

    const list = await executeChatToolCall(
      prepareChatToolCall("list_dir", { path: "." }, ctx),
      ctx,
    );
    expect(list.ok).toBe(true);
    expect(list.output).toContain("src/");
    expect(list.output).toContain("src/alpha.ts");

    const search = await executeChatToolCall(
      prepareChatToolCall("search_files", { path: ".", query: "needle", glob: "**/*.ts" }, ctx),
      ctx,
    );
    expect(search.ok).toBe(true);
    expect(search.output).toContain("src/alpha.ts:2");
    expect(search.output).not.toContain("beta.js");

    const write = await executeChatToolCall(
      prepareChatToolCall("write_file", { path: "nested/new.txt", content: "hello\n" }, ctx),
      ctx,
    );
    expect(write.ok).toBe(true);
    const written = await executeChatToolCall(
      prepareChatToolCall("read_file", { path: "nested/new.txt" }, ctx),
      ctx,
    );
    expect(written.output).toContain("1: hello");

    const edit = await executeChatToolCall(
      prepareChatToolCall(
        "edit_file",
        { path: "nested/new.txt", oldText: "hello", newText: "goodbye" },
        ctx,
      ),
      ctx,
    );
    expect(edit.ok).toBe(true);
    const edited = await executeChatToolCall(
      prepareChatToolCall("read_file", { path: "nested/new.txt" }, ctx),
      ctx,
    );
    expect(edited.output).toContain("1: goodbye");
  });

  it("rejects ambiguous edits unless replaceAll is true", async () => {
    const root = tempDir();
    const ctx = baseContext(root);
    writeFileSync(join(root, "repeat.txt"), "a a a\n");

    const ambiguous = await executeChatToolCall(
      prepareChatToolCall("edit_file", { path: "repeat.txt", oldText: "a", newText: "b" }, ctx),
      ctx,
    );
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.error).toMatch(/matched 3 times/);

    const all = await executeChatToolCall(
      prepareChatToolCall(
        "edit_file",
        { path: "repeat.txt", oldText: "a", newText: "b", replaceAll: true },
        ctx,
      ),
      ctx,
    );
    expect(all.ok).toBe(true);
    expect(all.output).toMatch(/3 replacements/);
    const read = await executeChatToolCall(
      prepareChatToolCall("read_file", { path: "repeat.txt" }, ctx),
      ctx,
    );
    expect(read.output).toContain("1: b b b");
  });

  it("redacts known secrets and rejects binary files", async () => {
    const root = tempDir();
    const secret = "SUPER_SECRET_VALUE";
    const ctx = baseContext(root, { knownSecrets: [secret] });
    writeFileSync(join(root, "secret.txt"), `token=${secret}\n`);
    writeFileSync(join(root, "binary.dat"), Buffer.from([1, 0, 2, 3]));

    const read = await executeChatToolCall(
      prepareChatToolCall("read_file", { path: "secret.txt" }, ctx),
      ctx,
    );
    expect(read.ok).toBe(true);
    expect(read.output).not.toContain(secret);

    const binary = await executeChatToolCall(
      prepareChatToolCall("read_file", { path: "binary.dat" }, ctx),
      ctx,
    );
    expect(binary.ok).toBe(false);
    expect(binary.error).toMatch(/binary/i);
  });
});

describe("executeChatToolCall run_command", () => {
  it("runs shell commands and reports failures with exit codes", async () => {
    const root = tempDir();
    const ctx = baseContext(root);
    const ok = await executeChatToolCall(
      prepareChatToolCall("run_command", { command: "echo hello" }, ctx),
      ctx,
    );
    expect(ok.ok).toBe(true);
    expect(ok.output).toContain("hello");
    expect(ok.exitCode).toBe(0);

    const failed = await executeChatToolCall(
      prepareChatToolCall("run_command", { command: "exit 3" }, ctx),
      ctx,
    );
    expect(failed.ok).toBe(false);
    expect(failed.exitCode).toBe(3);
    expect(failed.error).toContain("code 3");
  });

  it("truncates output and redacts known secrets", async () => {
    const root = tempDir();
    const secret = "CMD_SECRET_TOKEN";
    const ctx = baseContext(root, { knownSecrets: [secret] });
    const big = await executeChatToolCall(
      prepareChatToolCall("run_command", { command: "yes x | head -c 40000" }, ctx),
      ctx,
    );
    expect(big.ok).toBe(true);
    expect(big.output.length).toBeLessThan(CHAT_OUTPUT_MAX_BYTES + 100);
    expect(big.output).toContain("[truncated]");

    const secretOut = await executeChatToolCall(
      prepareChatToolCall("run_command", { command: `printf '%s' '${secret}'` }, ctx),
      ctx,
    );
    expect(secretOut.ok).toBe(true);
    expect(secretOut.output).not.toContain(secret);
  });

  it("enforces timeouts and kills running commands on abort", async () => {
    const root = tempDir();
    const ctx = baseContext(root);
    const startedTimeout = Date.now();
    const timedOut = await executeChatToolCall(
      prepareChatToolCall("run_command", { command: "sleep 5", timeout: 1 }, ctx),
      ctx,
    );
    expect(timedOut.ok).toBe(false);
    expect(timedOut.error).toMatch(/timed out/i);
    expect(Date.now() - startedTimeout).toBeLessThan(4000);

    const controller = new AbortController();
    const startedAbort = Date.now();
    const pending = executeChatToolCall(
      prepareChatToolCall("run_command", { command: "sleep 5" }, ctx),
      { ...ctx, signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 150);
    const aborted = await pending;
    expect(aborted.ok).toBe(false);
    expect(aborted.error).toMatch(/cancelled/i);
    expect(Date.now() - startedAbort).toBeLessThan(3000);
  });

  it("throws POLICY_DENIED instead of executing hard-denied commands", async () => {
    const root = tempDir();
    const ctx = baseContext(root);
    const prepared = prepareChatToolCall("run_command", { command: "sudo ls" }, ctx);
    await expect(executeChatToolCall(prepared, ctx)).rejects.toThrow(/sudo is not allowed/);
  });
});
