// Typed errors for MCP adapter boundary.
// AuthExpiredError: 401 from MCP — Pitfall H7 (fail loudly, never retry).
// McpToolError: isError=true response from callTool — tool-specific failure.
// RateLimitError: 429/503 retry exhausted after maxAttempts.
// TransportError: Streamable HTTP or SSE transport failed to connect (not auth-related).

export class AuthExpiredError extends Error {
  readonly code = "AUTH_EXPIRED" as const;
  constructor(message = "MCP auth session expired — re-authenticate and retry") {
    super(message);
    this.name = "AuthExpiredError";
  }
}

export class McpToolError extends Error {
  constructor(
    public readonly toolName: string,
    public readonly detail: string,
  ) {
    super(`MCP tool '${toolName}' returned error: ${detail}`);
    this.name = "McpToolError";
  }
}

export class RateLimitError extends Error {
  constructor(
    public readonly attempts: number,
    public readonly lastRetryAfterMs: number | null,
  ) {
    super(
      `Rate limit exhausted after ${attempts} attempts (last Retry-After: ${lastRetryAfterMs}ms)`,
    );
    this.name = "RateLimitError";
  }
}

export class TransportError extends Error {
  readonly transportKind: "streamable-http" | "sse";
  readonly reason: unknown;
  constructor(transportKind: "streamable-http" | "sse", reason: unknown) {
    super(
      `MCP transport (${transportKind}) failed: ${reason instanceof Error ? reason.message : String(reason)}`,
    );
    this.name = "TransportError";
    this.transportKind = transportKind;
    this.reason = reason;
  }
}
