import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { EkaError } from "@ekatools/shared";

const KEY_PATH_SEGMENTS = [".config", "ekatools", "key"] as const;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const PAYLOAD_VERSION = "v1";
const REDACTED = "[redacted]";

function keyFilePath(homeDir?: string): string {
  return join(homeDir ?? homedir(), ...KEY_PATH_SEGMENTS);
}

/**
 * Machine-local secret at `~/.config/ekatools/key`: 32 random bytes as 64 hex
 * chars, mode 0600. A malformed key file fails loudly rather than being
 * silently replaced, so a corrupted key can never strand encrypted values.
 */
export function loadOrCreateMachineKey(opts?: { homeDir?: string }): string {
  const path = keyFilePath(opts?.homeDir);
  if (existsSync(path)) {
    const existing = readFileSync(path, "utf8").trim();
    if (!/^[0-9a-f]{64}$/.test(existing)) {
      throw new EkaError(
        "VALIDATION_ERROR",
        `Machine key at ${path} is malformed (expected 64 hex chars)`,
        {
          remediation: "Restore the key from a backup; deleting it would lose stored secrets.",
        },
      );
    }
    // §21.7: the key file must stay private even if it was copied in loosely.
    if ((statSync(path).mode & 0o777) !== 0o600) chmodSync(path, 0o600);
    return existing;
  }
  mkdirSync(dirname(path), { recursive: true });
  const key = randomBytes(KEY_BYTES).toString("hex");
  writeFileSync(path, `${key}\n`, { mode: 0o600 });
  return key;
}

function deriveKeyBytes(hexKey: string): Buffer {
  return createHash("sha256").update(hexKey, "utf8").digest();
}

function encrypt(plaintext: string, hexKey: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", deriveKeyBytes(hexKey), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    PAYLOAD_VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
}

function decrypt(payload: string, hexKey: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== PAYLOAD_VERSION) {
    throw new EkaError("VALIDATION_ERROR", "Malformed encrypted payload");
  }
  const ivPart = parts[1];
  const tagPart = parts[2];
  const dataPart = parts[3];
  if (ivPart === undefined || tagPart === undefined || dataPart === undefined) {
    throw new EkaError("VALIDATION_ERROR", "Malformed encrypted payload");
  }
  let iv: Buffer;
  let tag: Buffer;
  let ciphertext: Buffer;
  try {
    iv = Buffer.from(ivPart, "base64url");
    tag = Buffer.from(tagPart, "base64url");
    ciphertext = Buffer.from(dataPart, "base64url");
  } catch (error) {
    throw new EkaError("VALIDATION_ERROR", "Malformed encrypted payload", { cause: error });
  }
  const decipher = createDecipheriv("aes-256-gcm", deriveKeyBytes(hexKey), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch (error) {
    throw new EkaError("VALIDATION_ERROR", "Encrypted payload failed authentication", {
      cause: error,
    });
  }
}

/** §21.4: values are encrypted at rest; never write plaintext to disk. */
export function encryptSecret(plaintext: string, key: string): string {
  return encrypt(plaintext, key);
}

/** Decrypt a payload produced by `encryptSecret` with the same machine key. */
export function decryptSecret(payload: string, key: string): string {
  return decrypt(payload, key);
}

/** Mask an env var value for display: short values fully starred, long first4…last4. */
export function maskValue(value: string): string {
  if (value.length <= 8) return "*".repeat(value.length);
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

function sortedSecrets(secrets: readonly string[]): string[] {
  return [...new Set(secrets)]
    .filter((secret) => secret.length > 0)
    .sort((left, right) => right.length - left.length);
}

/** §21.4/§21.7: replace every known secret in a log line before it is stored. */
export function redactDeployLog(text: string, secrets: readonly string[]): string {
  let redacted = text;
  for (const secret of sortedSecrets(secrets)) {
    redacted = redacted.split(secret).join(REDACTED);
  }
  return redacted;
}

export interface StreamRedactor {
  push(chunk: string): string;
  flush(): string;
}

/**
 * Incrementally redact known secrets across chunk boundaries. A suffix that
 * could be the start of a secret is retained until the next chunk or flush.
 */
export function createStreamRedactor(secrets: readonly string[]): StreamRedactor {
  const values = sortedSecrets(secrets);
  let pending = "";

  const consume = (final: boolean): string => {
    let output = "";
    for (;;) {
      let match: { index: number; secret: string } | null = null;
      for (const secret of values) {
        const index = pending.indexOf(secret);
        if (index === -1) continue;
        if (
          match === null ||
          index < match.index ||
          (index === match.index && secret.length > match.secret.length)
        ) {
          match = { index, secret };
        }
      }
      if (match !== null) {
        output += `${pending.slice(0, match.index)}${REDACTED}`;
        pending = pending.slice(match.index + match.secret.length);
        continue;
      }
      if (final) {
        output += pending;
        pending = "";
        return output;
      }
      let keep = 0;
      for (const secret of values) {
        const max = Math.min(pending.length, secret.length - 1);
        for (let length = max; length > keep; length -= 1) {
          if (pending.endsWith(secret.slice(0, length))) {
            keep = length;
            break;
          }
        }
      }
      if (keep < pending.length) {
        output += pending.slice(0, pending.length - keep);
        pending = pending.slice(pending.length - keep);
      }
      return output;
    }
  };

  return {
    push(chunk: string): string {
      pending += chunk;
      return consume(false);
    },
    flush(): string {
      return consume(true);
    },
  };
}

/** True when any non-empty secret appears in the text. */
export function containsSecret(text: string, secrets: readonly string[]): boolean {
  for (const secret of sortedSecrets(secrets)) {
    if (text.includes(secret)) return true;
  }
  return false;
}
