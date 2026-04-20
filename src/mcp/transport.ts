// Transport factory: Streamable HTTP preferred, SSE fallback with deprecation warning (D-14).
// Note: the MCP SDK transports only perform actual network I/O on `client.connect(transport)`.
// Constructor-time throws are rare; the fallback logic lives in client.ts where the connect()
// happens. This module keeps responsibility tight: one URL → one { transport, kind } pair.

import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type TransportKind = "streamable-http" | "sse";
export type AnyClientTransport = StreamableHTTPClientTransport | SSEClientTransport;

export interface CreateTransportOpts {
  url: string;
  kind?: TransportKind;
}

export function createTransport(opts: CreateTransportOpts): {
  transport: AnyClientTransport;
  kind: TransportKind;
} {
  const url = new URL(opts.url);
  const kind: TransportKind = opts.kind ?? "streamable-http";
  if (kind === "sse") {
    return { transport: new SSEClientTransport(url), kind: "sse" };
  }
  return { transport: new StreamableHTTPClientTransport(url), kind: "streamable-http" };
}

// Narrow classifiers used by client.ts to decide whether to fall back from Streamable HTTP → SSE
// (Pitfall 5: narrow catch — never mask auth/TLS/network errors by falling back).

export function isAuthError(err: unknown): boolean {
  const status = extractStatus(err);
  if (status === 401 || status === 403) return true;
  const msg = err instanceof Error ? err.message : "";
  return /401|unauthori[sz]ed|403|forbidden/i.test(msg);
}

export function isStreamableUnsupported(err: unknown): boolean {
  // JSON-RPC method-not-found, HTTP 404 on /mcp endpoint, or a transport-level message saying so.
  const anyErr = err as {
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    message?: unknown;
  } | null;
  if (!anyErr || typeof anyErr !== "object") return false;
  if (typeof anyErr.code === "number" && anyErr.code === -32601) return true;
  const status = extractStatus(err);
  if (status === 404 || status === 405 || status === 501) return true;
  const msg = typeof anyErr.message === "string" ? anyErr.message : "";
  return /method not found|\b404\b|\b405\b|not supported|stream(?:able)?.+unsupported/i.test(msg);
}

function extractStatus(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const rec = err as Record<string, unknown>;
  if (typeof rec.status === "number") return rec.status;
  if (typeof rec.statusCode === "number") return rec.statusCode;
  const resp = rec.response as Record<string, unknown> | undefined;
  if (resp && typeof resp.status === "number") return resp.status;
  return null;
}
