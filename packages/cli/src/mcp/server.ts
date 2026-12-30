import type { LlmClientFactory } from "@ekatools/core";
import { APP_VERSION, EkaError } from "@ekatools/shared";
import type { RunStarter } from "../context";
import { createMcpTools } from "./tools";

export interface McpStdioOptions {
  workspaceRoot: string;
  project?: string;
  readOnly?: boolean;
  env: Record<string, string | undefined>;
  homeDir: string;
  stdin?: NodeJS.ReadableStream;
  stdout: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  llmFactory?: LlmClientFactory;
  fetchImpl?: typeof fetch;
  runStarter?: RunStarter;
}

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

interface JsonRpcId {
  id: string | number | null;
  hasId: boolean;
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function rpcResult(id: string | number | null, result: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

function errorPayload(error: unknown): { code: string; message: string; details?: unknown } {
  if (error instanceof EkaError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {}),
    };
  }
  return {
    code: "INTERNAL_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}

export function createMcpDispatcher(opts: McpStdioOptions) {
  const tools = createMcpTools({
    workspaceRoot: opts.workspaceRoot,
    ...(opts.project !== undefined ? { project: opts.project } : {}),
    readOnly: opts.readOnly === true,
    env: opts.env,
    homeDir: opts.homeDir,
    ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.runStarter ? { runStarter: opts.runStarter } : {}),
  });

  async function handleMessage(message: unknown): Promise<Record<string, unknown> | undefined> {
    if (typeof message !== "object" || message === null || Array.isArray(message)) {
      return rpcError(null, -32600, "Invalid Request");
    }
    const record = message as Record<string, unknown>;
    const idPart: JsonRpcId = {
      hasId: Object.hasOwn(record, "id"),
      id:
        typeof record.id === "string" || typeof record.id === "number" || record.id === null
          ? record.id
          : null,
    };
    if (record.jsonrpc !== "2.0" || typeof record.method !== "string") {
      return idPart.hasId ? rpcError(idPart.id, -32600, "Invalid Request") : undefined;
    }
    const method = record.method;
    const params =
      typeof record.params === "object" && record.params !== null && !Array.isArray(record.params)
        ? (record.params as Record<string, unknown>)
        : {};

    if (!idPart.hasId) {
      return undefined;
    }

    if (method === "initialize") {
      const requested =
        typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
      const protocolVersion =
        requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : (SUPPORTED_PROTOCOL_VERSIONS[0] ?? "2025-11-25");
      return rpcResult(idPart.id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "ekatools", version: APP_VERSION },
        instructions:
          "Inspect ekatools projects, PRDs, tasks, and runs. Action tools are available unless the server was started with --read-only.",
      });
    }

    if (method === "ping") {
      return rpcResult(idPart.id, {});
    }

    if (method === "tools/list") {
      return rpcResult(idPart.id, { tools: tools.listTools() });
    }

    if (method === "tools/call") {
      const name = params.name;
      if (typeof name !== "string" || name.length === 0) {
        return rpcError(idPart.id, -32602, "tools/call requires a tool name");
      }
      const args =
        typeof params.arguments === "object" &&
        params.arguments !== null &&
        !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      try {
        const result = await tools.callTool(name, args);
        return rpcResult(idPart.id, {
          content: [{ type: "text", text: JSON.stringify(result) }],
          isError: false,
        });
      } catch (error) {
        return rpcResult(idPart.id, {
          content: [{ type: "text", text: JSON.stringify({ error: errorPayload(error) }) }],
          isError: true,
        });
      }
    }

    return rpcError(idPart.id, -32601, `Method not found: ${method}`);
  }

  return { handleMessage, listTools: tools.listTools };
}

export async function runMcpStdio(opts: McpStdioOptions): Promise<void> {
  const dispatcher = createMcpDispatcher(opts);
  const stdin = opts.stdin ?? process.stdin;
  let buffer = "";

  const handleLine = async (rawLine: string): Promise<void> => {
    const line = rawLine.replace(/\r$/, "");
    if (line.trim().length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      opts.stdout(`${JSON.stringify(rpcError(null, -32700, "Parse error"))}\n`);
      return;
    }
    try {
      const response = await dispatcher.handleMessage(parsed);
      if (response !== undefined) {
        opts.stdout(`${JSON.stringify(response)}\n`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      opts.stderr?.(`mcp internal error: ${message}\n`);
      opts.stdout(`${JSON.stringify(rpcError(null, -32603, "Internal error"))}\n`);
    }
  };

  for await (const chunk of stdin as AsyncIterable<Buffer | string>) {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      await handleLine(line);
      newlineIndex = buffer.indexOf("\n");
    }
  }
  if (buffer.length > 0) {
    await handleLine(buffer);
  }
}
