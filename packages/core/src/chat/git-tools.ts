import { execFile } from "node:child_process";
import { EkaError, isSafeRelativePath } from "@ekatools/shared";
import { resolveInsideWorktree } from "../agent/tools";

export interface GitReadOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface GitReadResult {
  stdout: string;
  stderr: string;
}

/** Validate a model-supplied path before it is passed to git after `--`. */
export function validateGitPath(projectRoot: string, rawPath: string): string {
  if (!isSafeRelativePath(rawPath)) {
    throw new EkaError(
      "VALIDATION_ERROR",
      "Path must be a safe relative path inside the project root.",
    );
  }
  resolveInsideWorktree(projectRoot, rawPath);
  return rawPath;
}

export function runGitReadOnly(
  projectRoot: string,
  args: string[],
  opts: GitReadOptions = {},
): Promise<GitReadResult> {
  const separator = args.indexOf("--");
  if (separator !== -1) {
    for (const path of args.slice(separator + 1)) {
      validateGitPath(projectRoot, path);
    }
  }
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd: projectRoot,
        timeout: opts.timeoutMs ?? 10_000,
        maxBuffer: 8 * 1024 * 1024,
        encoding: "utf8",
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
      (error, stdout, stderr) => {
        if (error) {
          const errno = error as NodeJS.ErrnoException & { killed?: boolean };
          const rawStderr = typeof stderr === "string" ? stderr.trim() : "";
          const message =
            errno.code === "ABORT_ERR"
              ? "git command cancelled"
              : errno.killed
                ? "git command timed out"
                : rawStderr || error.message;
          reject(new Error(message));
          return;
        }
        resolve({
          stdout: String(stdout),
          stderr: String(stderr),
        });
      },
    );
  });
}
