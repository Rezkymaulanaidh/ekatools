import { spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

const SERVICE = "ekatools";

export interface KeychainBackend {
  id: string;
  isAvailable(): boolean;
  get(account: string): string | null;
  set(account: string, value: string): boolean;
  delete(account: string): boolean;
}

interface CommandResult {
  ok: boolean;
  stdout: string;
}

function runCommand(command: string, args: string[], input?: string): CommandResult {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    input,
    timeout: 5000,
    windowsHide: true,
  });
  return {
    ok: result.status === 0 && !result.error,
    stdout: result.stdout ?? "",
  };
}

function binaryExists(binary: string): boolean {
  const paths = (process.env.PATH ?? "").split(delimiter).filter((entry) => entry.length > 0);
  for (const dir of paths) {
    try {
      accessSync(join(dir, binary), constants.X_OK);
      return true;
    } catch {
      // Try the next PATH entry.
    }
  }
  return false;
}

function trimTrailingNewline(value: string): string {
  return value.replace(/\r?\n$/, "");
}

function unavailableBackend(id: string): KeychainBackend {
  return {
    id,
    isAvailable: () => false,
    get: () => null,
    set: () => false,
    delete: () => false,
  };
}

function createMacosBackend(): KeychainBackend {
  const id = "macos-keychain";
  const isAvailable = (): boolean => binaryExists("security");
  return {
    id,
    isAvailable,
    get(account) {
      if (!isAvailable()) return null;
      const result = runCommand("security", [
        "find-generic-password",
        "-s",
        SERVICE,
        "-a",
        account,
        "-w",
      ]);
      if (!result.ok) return null;
      const secret = trimTrailingNewline(result.stdout);
      return secret.length > 0 ? secret : null;
    },
    set(account, value) {
      if (!isAvailable()) return false;
      return runCommand("security", [
        "add-generic-password",
        "-U",
        "-s",
        SERVICE,
        "-a",
        account,
        "-w",
        value,
      ]).ok;
    },
    delete(account) {
      if (!isAvailable()) return false;
      return runCommand("security", ["delete-generic-password", "-s", SERVICE, "-a", account]).ok;
    },
  };
}

function createLinuxBackend(): KeychainBackend {
  const id = "linux-secret-service";
  const isAvailable = (): boolean => binaryExists("secret-tool");
  return {
    id,
    isAvailable,
    get(account) {
      if (!isAvailable()) return null;
      const result = runCommand("secret-tool", ["lookup", "service", SERVICE, "account", account]);
      if (!result.ok) return null;
      const secret = trimTrailingNewline(result.stdout);
      return secret.length > 0 ? secret : null;
    },
    set(account, value) {
      if (!isAvailable()) return false;
      return runCommand(
        "secret-tool",
        ["store", `--label=ekatools:${account}`, "service", SERVICE, "account", account],
        value,
      ).ok;
    },
    delete(account) {
      if (!isAvailable()) return false;
      return runCommand("secret-tool", ["clear", "service", SERVICE, "account", account]).ok;
    },
  };
}

export function createSystemKeychainBackend(): KeychainBackend {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return unavailableBackend("os-keychain");
  }
  if (process.platform === "darwin") return createMacosBackend();
  if (process.platform === "linux") return createLinuxBackend();
  return unavailableBackend("unsupported-keychain");
}
