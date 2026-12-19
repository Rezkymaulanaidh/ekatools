import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function unescapeDoubleQuoted(value: string): string {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? "";
    if (char === "\\") {
      const next = value[index + 1] ?? "";
      if (next === "n") {
        result += "\n";
        index += 1;
        continue;
      }
      if (next === "r") {
        result += "\r";
        index += 1;
        continue;
      }
      if (next === "t") {
        result += "\t";
        index += 1;
        continue;
      }
      if (next === '"') {
        result += '"';
        index += 1;
        continue;
      }
      if (next === "\\") {
        result += "\\";
        index += 1;
        continue;
      }
    }
    result += char;
  }
  return result;
}

function parseValue(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"')) {
    const end = value.lastIndexOf('"');
    if (end > 0) {
      return unescapeDoubleQuoted(value.slice(1, end));
    }
  }
  if (value.startsWith("'")) {
    const end = value.lastIndexOf("'");
    if (end > 0) {
      return value.slice(1, end);
    }
  }
  return value;
}

function escapeDoubleQuoted(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
}

export function parseDotenv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    if (line.startsWith("export ")) {
      line = line.slice("export ".length).trimStart();
    }
    const equalsIndex = line.indexOf("=");
    if (equalsIndex <= 0) continue;
    const key = line.slice(0, equalsIndex).trim();
    if (!KEY_PATTERN.test(key)) continue;
    result[key] = parseValue(line.slice(equalsIndex + 1));
  }
  return result;
}

export function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  return parseDotenv(readFileSync(path, "utf8"));
}

export function writeEnvVars(path: string, updates: Record<string, string | null>): void {
  mkdirSync(dirname(path), { recursive: true });
  const merged = readEnvFile(path);
  for (const [key, value] of Object.entries(updates)) {
    if (value === null) {
      delete merged[key];
    } else {
      merged[key] = value;
    }
  }

  const keys = Object.keys(merged).sort();
  const lines = keys.map((key) => `${key}="${escapeDoubleQuoted(merged[key] ?? "")}"`);
  const content = lines.length > 0 ? `${lines.join("\n")}\n` : "";

  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tempPath, content, { mode: 0o600 });
  chmodSync(tempPath, 0o600);
  renameSync(tempPath, path);
  chmodSync(path, 0o600);
}
