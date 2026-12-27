import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  containsSecret,
  createStreamRedactor,
  decryptSecret,
  encryptSecret,
  loadOrCreateMachineKey,
  maskValue,
  redactDeployLog,
} from "../../src/deploy/secrets";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-deploy-secrets-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

const KEY = "a".repeat(64);

describe("loadOrCreateMachineKey", () => {
  it("creates a 64 hex char key with mode 0600 under ~/.config/ekatools/key", () => {
    const homeDir = tempDir();
    const key = loadOrCreateMachineKey({ homeDir });
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    const path = join(homeDir, ".config", "ekatools", "key");
    expect(existsSync(path)).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8").trim()).toBe(key);
  });

  it("returns the same key on a second call", () => {
    const homeDir = tempDir();
    const first = loadOrCreateMachineKey({ homeDir });
    const second = loadOrCreateMachineKey({ homeDir });
    expect(second).toBe(first);
  });

  it("creates a fresh random key per home directory", () => {
    const first = loadOrCreateMachineKey({ homeDir: tempDir() });
    const second = loadOrCreateMachineKey({ homeDir: tempDir() });
    expect(first).not.toBe(second);
  });

  it("re-tightens a key file that has loose permissions", () => {
    const homeDir = tempDir();
    const key = loadOrCreateMachineKey({ homeDir });
    const path = join(homeDir, ".config", "ekatools", "key");
    chmodSync(path, 0o644);
    expect(loadOrCreateMachineKey({ homeDir })).toBe(key);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("rejects a malformed key file instead of silently replacing it", () => {
    const homeDir = tempDir();
    const path = join(homeDir, ".config", "ekatools", "key");
    loadOrCreateMachineKey({ homeDir });
    writeFileSync(path, "not-a-key\n");
    expect(() => loadOrCreateMachineKey({ homeDir })).toThrow();
  });
});

describe("encryptSecret / decryptSecret", () => {
  it("round-trips a value", () => {
    const plaintext = "postgres://user:pass@localhost:5432/app";
    const payload = encryptSecret(plaintext, KEY);
    expect(payload).not.toContain(plaintext);
    expect(payload.startsWith("v1:")).toBe(true);
    expect(decryptSecret(payload, KEY)).toBe(plaintext);
  });

  it("round-trips unicode and empty values", () => {
    expect(decryptSecret(encryptSecret("kunci rahasia 🔐", KEY), KEY)).toBe("kunci rahasia 🔐");
    expect(decryptSecret(encryptSecret("", KEY), KEY)).toBe("");
  });

  it("produces different ciphertext for the same plaintext (random IV)", () => {
    const first = encryptSecret("same-value", KEY);
    const second = encryptSecret("same-value", KEY);
    expect(first).not.toBe(second);
    expect(decryptSecret(first, KEY)).toBe("same-value");
    expect(decryptSecret(second, KEY)).toBe("same-value");
  });

  it("throws on a tampered payload", () => {
    const payload = encryptSecret("tamper-me", KEY);
    const parts = payload.split(":");
    const ciphertext = parts[3] ?? "";
    const flipped = ciphertext.startsWith("a")
      ? `b${ciphertext.slice(1)}`
      : `a${ciphertext.slice(1)}`;
    const tampered = [...parts.slice(0, 3), flipped].join(":");
    expect(() => decryptSecret(tampered, KEY)).toThrow();
  });

  it("throws with a different key", () => {
    const payload = encryptSecret("wrong-key", KEY);
    expect(() => decryptSecret(payload, "b".repeat(64))).toThrow();
  });

  it("throws on an unknown payload version", () => {
    const payload = encryptSecret("versioned", KEY);
    expect(() => decryptSecret(payload.replace(/^v1:/, "v2:"), KEY)).toThrow();
  });
});

describe("maskValue", () => {
  it("fully stars short values", () => {
    expect(maskValue("short")).toBe("*****");
    expect(maskValue("12345678")).toBe("********");
  });

  it("keeps first4 and last4 of long values", () => {
    expect(maskValue("sk-abcdef123456")).toBe("sk-a…3456");
  });

  it("handles empty values", () => {
    expect(maskValue("")).toBe("");
  });
});

describe("redactDeployLog / containsSecret", () => {
  const secrets = ["sk-live-1234567890", "db-password-very-long", "super-secret"];

  it("replaces every occurrence of every secret", () => {
    const text =
      "token sk-live-1234567890 twice sk-live-1234567890 and db-password-very-long plus super-secret end";
    const redacted = redactDeployLog(text, secrets);
    expect(redacted).toBe("token [redacted] twice [redacted] and [redacted] plus [redacted] end");
    for (const secret of secrets) expect(redacted).not.toContain(secret);
  });

  it("redacts longest secrets first so overlapping secrets do not leak a suffix", () => {
    const redacted = redactDeployLog("value=abcdef123456", ["abcdef", "abcdef123456"]);
    expect(redacted).toBe("value=[redacted]");
  });

  it("ignores empty secrets", () => {
    expect(redactDeployLog("plain text", ["", ""])).toBe("plain text");
  });

  it("leaves text without secrets unchanged", () => {
    const text = "build finished in 3.2s\nuploading 12 files";
    expect(redactDeployLog(text, secrets)).toBe(text);
  });

  it("containsSecret reports presence", () => {
    expect(containsSecret("prefix sk-live-1234567890 suffix", secrets)).toBe(true);
    expect(containsSecret("nothing here", secrets)).toBe(false);
    expect(containsSecret("anything", [])).toBe(false);
    expect(containsSecret("anything", [""])).toBe(false);
  });
});

describe("createStreamRedactor", () => {
  it("redacts secrets split across arbitrary chunks without holding normal text", () => {
    const redactor = createStreamRedactor(["sk-live-1234567890"]);
    expect(redactor.push("prefix sk-live-123")).toBe("prefix ");
    expect(redactor.push("4567890 suffix")).toBe("[redacted] suffix");
    expect(redactor.flush()).toBe("");
  });

  it("flushes a trailing partial match that was not a full secret", () => {
    const redactor = createStreamRedactor(["sk-live-1234567890"]);
    expect(redactor.push("value sk-live-12")).toBe("value ");
    expect(redactor.flush()).toBe("sk-live-12");
  });

  it("prefers the longest overlapping secret", () => {
    const redactor = createStreamRedactor(["abcdef", "abcdef123456"]);
    expect(redactor.push("x abcdef123456 y")).toBe("x [redacted] y");
    expect(redactor.flush()).toBe("");
  });
});
