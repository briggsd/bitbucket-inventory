// T14/T15 — transport fallback and auth gating at connect() time.
// We inject a `transportFactory` via ConnectOpts to control exactly which error surface we
// simulate, without mocking SDK network code. The fake transport only needs to throw at start().

import { describe, expect, it, vi } from "vitest";
import { connect } from "../../src/mcp/client.js";
import { AuthExpiredError } from "../../src/mcp/errors.js";
import type { AnyClientTransport } from "../../src/mcp/transport.js";

// Build a minimal fake transport whose only operation is to throw at start().
function fakeStartError(err: Error): AnyClientTransport {
  return {
    // biome-ignore lint/suspicious/useAwait: test stub matches transport surface
    async start() {
      throw err;
    },
    // biome-ignore lint/suspicious/useAwait: test stub
    async close() {
      /* noop */
    },
    // biome-ignore lint/suspicious/useAwait: test stub
    async send() {
      /* noop */
    },
    set onmessage(_v: unknown) {
      /* noop */
    },
    set onclose(_v: unknown) {
      /* noop */
    },
    set onerror(_v: unknown) {
      /* noop */
    },
  } as unknown as AnyClientTransport;
}

function withCode(e: Error, code: number): Error & { code: number } {
  const out = e as Error & { code: number };
  out.code = code;
  return out;
}

function withStatus(e: Error, status: number): Error & { status: number } {
  const out = e as Error & { status: number };
  out.status = status;
  return out;
}

describe("connect transport fallback", () => {
  it("T14: StreamableHTTP -32601 falls back to SSE with deprecation warning", async () => {
    const warn = vi.fn();
    const sseStartCalled = vi.fn();

    // The SSE-phase fake transport needs to ALSO fail at start(), since we don't have a real
    // MCP server wired in this unit test. We expect connect() to rethrow that failure as a
    // TransportError for the SSE phase. The assertion we care about is that the fallback path
    // was TAKEN (sseStartCalled + deprecation warning emitted), and that kind is "sse" at the
    // TransportError level — not that the SSE connect succeeded.
    await expect(
      connect({
        url: "inmem://fallback",
        onSseDeprecationWarning: warn,
        transportFactory: (_url, kind) => {
          if (kind === "streamable-http") {
            return {
              transport: fakeStartError(withCode(new Error("Method not found"), -32601)),
              kind: "streamable-http",
            };
          }
          sseStartCalled();
          // Simulate SSE also failing — but with a NON-auth, NON-fallback error so we get
          // a clear TransportError("sse") back (not AuthExpiredError, not another fallback).
          return {
            transport: fakeStartError(
              Object.assign(new Error("simulated sse failure"), { code: "ECONNRESET" }),
            ),
            kind: "sse",
          };
        },
      }),
    ).rejects.toThrow(/transport \(sse\)/i);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(sseStartCalled).toHaveBeenCalledTimes(1);
  });

  it("T15: 401 during connect throws AuthExpiredError (no SSE fallback)", async () => {
    const warn = vi.fn();
    const sseCalled = vi.fn();

    await expect(
      connect({
        url: "inmem://auth",
        onSseDeprecationWarning: warn,
        transportFactory: (_url, kind) => {
          if (kind === "streamable-http") {
            return {
              transport: fakeStartError(withStatus(new Error("Unauthorized"), 401)),
              kind: "streamable-http",
            };
          }
          sseCalled();
          throw new Error("SSE should not be attempted on 401");
        },
      }),
    ).rejects.toBeInstanceOf(AuthExpiredError);

    expect(warn).not.toHaveBeenCalled();
    expect(sseCalled).not.toHaveBeenCalled();
  });
});
