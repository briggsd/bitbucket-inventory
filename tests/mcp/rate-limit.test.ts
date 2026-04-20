import { describe, expect, it, vi } from "vitest";
import { AuthExpiredError, RateLimitError } from "../../src/mcp/errors.js";
import { callToolWithRetry, isRetryable, parseRetryAfterMs } from "../../src/mcp/rate-limit.js";

// Helpers to build SDK-shaped errors.
function http429(
  retryAfter?: string,
): Error & { status: number; headers?: Record<string, string> } {
  const err = new Error("Too Many Requests") as Error & {
    status: number;
    headers?: Record<string, string>;
  };
  err.status = 429;
  if (retryAfter !== undefined) err.headers = { "retry-after": retryAfter };
  return err;
}

function http401(): Error & { status: number } {
  const err = new Error("Unauthorized") as Error & { status: number };
  err.status = 401;
  return err;
}

function http503(): Error & { status: number } {
  const err = new Error("Service Unavailable") as Error & { status: number };
  err.status = 503;
  return err;
}

describe("callToolWithRetry", () => {
  it("T1: returns value on first try with zero retries", async () => {
    const fn = vi.fn(async () => "ok");
    const result = await callToolWithRetry(fn, { maxAttempts: 3, baseDelayMs: 10 });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("T2: 429 with Retry-After=1 → retries once and succeeds", async () => {
    let call = 0;
    const fn = vi.fn(async () => {
      call++;
      if (call === 1) throw http429("1");
      return "ok";
    });
    // Use a short baseDelayMs; Retry-After=1s * jitter (max ~2s) should still be fast enough.
    // Since we don't wait for the full 1s, override with a mock test by patching setTimeout? The
    // implementation caps the delay via MAX_DELAY_MS but not the Retry-After floor. We accept the
    // small delay — total ~1-2s — and keep the test timeout generous.
    const result = await callToolWithRetry(fn, { maxAttempts: 3, baseDelayMs: 10 });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  }, 10_000);

  it("T3: 429 without Retry-After → falls back to exponential + jitter and succeeds", async () => {
    let call = 0;
    const fn = vi.fn(async () => {
      call++;
      if (call === 1) throw http429();
      return "ok";
    });
    const result = await callToolWithRetry(fn, { maxAttempts: 3, baseDelayMs: 10 });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("T4: 401 throws AuthExpiredError immediately with zero retries (Pitfall H7 boundary)", async () => {
    // Plan 01-02: the rate-limit wrapper translates 401 into AuthExpiredError so the scan
    // orchestrator can recognise auth expiry mid-scan and abort (exit 2).
    const err = http401();
    const fn = vi.fn(async () => {
      throw err;
    });
    await expect(callToolWithRetry(fn, { maxAttempts: 3, baseDelayMs: 10 })).rejects.toBeInstanceOf(
      AuthExpiredError,
    );
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("T5: three consecutive 429 → throws RateLimitError after maxAttempts", async () => {
    const fn = vi.fn(async () => {
      throw http429("0");
    });
    await expect(callToolWithRetry(fn, { maxAttempts: 3, baseDelayMs: 10 })).rejects.toBeInstanceOf(
      RateLimitError,
    );
    expect(fn).toHaveBeenCalledTimes(3);
  }, 10_000);

  it("T6: 503 then success on attempt 2 → passes with one retry", async () => {
    let call = 0;
    const fn = vi.fn(async () => {
      call++;
      if (call === 1) throw http503();
      return "ok";
    });
    const result = await callToolWithRetry(fn, { maxAttempts: 3, baseDelayMs: 10 });
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("T7: concurrent callers are serialized through the shared p-queue", async () => {
    // With concurrency=5, all 5 can run in parallel. We prove the queue IS used by observing
    // a 10th-call serialization artifact: 10 parallel callers see concurrent execution <= 5.
    let inFlight = 0;
    let maxInFlight = 0;
    const fn = async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return "ok";
    };
    const callers = Array.from({ length: 10 }, () =>
      callToolWithRetry(fn, { maxAttempts: 1, baseDelayMs: 10 }),
    );
    const results = await Promise.all(callers);
    expect(results).toHaveLength(10);
    expect(maxInFlight).toBeLessThanOrEqual(5);
  });
});

describe("parseRetryAfterMs", () => {
  it("parses numeric seconds from retry-after header", () => {
    const err = http429("5");
    expect(parseRetryAfterMs(err)).toBe(5_000);
  });

  it("parses HTTP-date from retry-after header", () => {
    const future = new Date(Date.now() + 3_000).toUTCString();
    const err = http429(future);
    const ms = parseRetryAfterMs(err);
    expect(ms).not.toBeNull();
    expect(ms ?? -1).toBeGreaterThan(0);
    expect(ms ?? Number.POSITIVE_INFINITY).toBeLessThan(5_000);
  });

  it("returns null when retry-after is absent", () => {
    expect(parseRetryAfterMs(http429())).toBeNull();
    expect(parseRetryAfterMs(new Error("generic"))).toBeNull();
  });
});

describe("isRetryable", () => {
  it("true for 429 and 503", () => {
    expect(isRetryable(http429())).toBe(true);
    expect(isRetryable(http503())).toBe(true);
  });

  it("false for 401/403/404/400", () => {
    for (const status of [401, 403, 404, 400]) {
      const err = new Error("x") as Error & { status: number };
      err.status = status;
      expect(isRetryable(err)).toBe(false);
    }
  });

  it("true for REQUEST_TIMEOUT and CONNECTION_CLOSED SDK error codes", () => {
    const t = new Error("t") as Error & { code: string };
    t.code = "REQUEST_TIMEOUT";
    expect(isRetryable(t)).toBe(true);
    const c = new Error("c") as Error & { code: string };
    c.code = "CONNECTION_CLOSED";
    expect(isRetryable(c)).toBe(true);
  });

  it("true for AbortError", () => {
    const a = new Error("aborted");
    a.name = "AbortError";
    expect(isRetryable(a)).toBe(true);
  });
});
