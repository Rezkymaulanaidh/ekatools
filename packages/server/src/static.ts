import { existsSync, statSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { EkaError } from "@ekatools/shared";
import type { Context } from "hono";

const NOT_BUILT_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>ekatools</title></head>
<body><main><h1>ekatools</h1><p>Web UI not built. Run bun run build:web or use the CLI.</p></main></body>
</html>`;

function htmlResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export function createStaticHandler(
  webDistPath?: string,
): (c: Context) => Response | Promise<Response> {
  return (c) => {
    if (!webDistPath) return htmlResponse(NOT_BUILT_HTML);
    const root = resolve(webDistPath);
    const indexPath = resolve(root, "index.html");
    if (!existsSync(indexPath)) return htmlResponse(NOT_BUILT_HTML);

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(c.req.path);
    } catch {
      throw new EkaError("VALIDATION_ERROR", "Invalid URL encoding in path");
    }

    const relativeRequest = decodedPath.replace(/^\/+/, "");
    const candidate = resolve(root, relativeRequest);
    const rel = relative(root, candidate);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new EkaError("VALIDATION_ERROR", "Path traversal is not allowed", {
        details: { path: decodedPath },
        remediation: "Request files within the web root.",
      });
    }

    if (relativeRequest.length > 0 && existsSync(candidate) && statSync(candidate).isFile()) {
      const file = Bun.file(candidate);
      return new Response(file, { headers: { "Content-Type": file.type } });
    }

    if (extname(relativeRequest).length === 0) {
      const indexFile = Bun.file(indexPath);
      return new Response(indexFile, { headers: { "Content-Type": indexFile.type } });
    }

    throw new EkaError("NOT_FOUND", `Asset not found: ${decodedPath}`, {
      remediation: "Rebuild the web UI with bun run build:web.",
    });
  };
}
