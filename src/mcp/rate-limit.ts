// Concurrency-limited task queue with 429/503 retry + Retry-After + full jitter.
// Implements FOUND-03 (never silently skip) and Pitfall C2 (rate-limit silent partial data).
// Never retries 401/403/404/400 — Pitfall H7.
//
// Pitfall H7 extension (Plan 01-02): the MCP adapter's connect() already translates 401 at
// handshake time. Rovo MCP tokens can also expire mid-scan, so we ALSO translate 401 at
// call-time here. The scan orchestrator maps AuthExpiredError to exit 2 (aborted, not partial).
//
// Backoff policy (WR-01): when the server returns a Retry-After hint we treat it as a FLOOR
// (sleep exactly that long, capped at MAX_DELAY_MS) rather than adding jitter on top — adding
// jitter doubles the server-requested wait and contradicts the header's semantics. When no hint
// is provided we use "full jitter" (range [0, exp]) against an exponential backoff, which is the
// standard thundering-herd avoidance pattern.

import PQueue from "p-queue";
import { AuthExpiredError, RateLimitError } from "./errors.js";

const queue = new PQueue({ concurrency: 5 });
const MAX_DELAY_MS = 60_000;

export interface RetryOpts {
  maxAttempts?: number;
  baseDelayMs?: number;
  // Called once per retry attempt that was retryable (429/503/timeout). Lets callers count
  // 429s even when the operation ultimately succeeds — T5 (SC3b): 2x 429 then success should
  // still increment rate_limit_429s by 2.
  onRetryAttempt?: () => void;
}

export async function callToolWithRetry<T>(fn: () => Promise<T>, opts: RetryOpts = {}): Promise<T> {
  const max = opts.maxAttempts ?? 3;
  const base = opts.baseDelayMs ?? 1000;
  const onRetry = opts.onRetryAttempt;

  const task = async (): Promise<T> => {
    let lastRetryAfter: number | null = null;
    for (let attempt = 0; attempt < max; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (is401(err)) throw new AuthExpiredError();
        if (!isRetryable(err)) throw err;
        if (attempt === max - 1) throw new RateLimitError(max, lastRetryAfter);

        onRetry?.();
        const hint = parseRetryAfterMs(err);
        lastRetryAfter = hint;
        // WR-01: Retry-After is a floor (exact wait); without a hint, full jitter on exp backoff.
        const exp = Math.min(base * 2 ** attempt, MAX_DELAY_MS);
        const delay = hint ?? Math.random() * exp;
        await sleep(Math.min(delay, MAX_DELAY_MS));
      }
    }
    throw new RateLimitError(max, lastRetryAfter);
  };

  // Cast: PQueue.add returns undefined on timeout, but we never set a timeout.
  return queue.add(task) as Promise<T>;
}

export function is401(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as Record<string, unknown>;
  if (rec.status === 401 || rec.status === 403) return true;
  const respStatus = asRecord(rec.response)?.status;
  if (respStatus === 401 || respStatus === 403) return true;
  const code = rec.code;
  if (typeof code === "string" && (code === "UNAUTHORIZED" || code === "FORBIDDEN")) return true;
  return false;
}

export function parseRetryAfterMs(err: unknown): number | null {
  const header = extractRetryAfter(err);
  if (header === undefined || header === null) return null;
  const str = String(header).trim();
  if (/^\d+$/.test(str)) return Number(str) * 1000;
  const asDate = Date.parse(str);
  if (Number.isFinite(asDate)) return Math.max(0, asDate - Date.now());
  return null;
}

export function isRetryable(err: unknown): boolean {
  const status = extractHttpStatus(err);
  if (status === 429 || status === 503) return true;

  const anyErr = err as { code?: unknown; name?: unknown } | null;
  if (anyErr && typeof anyErr === "object") {
    if (anyErr.code === "REQUEST_TIMEOUT" || anyErr.code === "CONNECTION_CLOSED") return true;
    if (anyErr.name === "AbortError") return true;
  }
  return false;
}

function extractRetryAfter(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const rec = err as Record<string, unknown>;
  // Try common shapes: err.headers, err.response.headers, err.data.headers
  const headerSources: Array<Record<string, unknown> | undefined> = [
    asRecord(rec.headers),
    asRecord(asRecord(rec.response)?.headers),
    asRecord(asRecord(rec.data)?.headers),
  ];
  for (const src of headerSources) {
    if (!src) continue;
    const v = src["retry-after"] ?? src["Retry-After"];
    if (typeof v === "string") return v;
    if (typeof v === "number") return String(v);
  }
  return undefined;
}

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const rec = err as Record<string, unknown>;
  if (typeof rec.status === "number") return rec.status;
  const respStatus = asRecord(rec.response)?.status;
  if (typeof respStatus === "number") return respStatus;
  // Last resort: parse a leading HTTP status from the message (e.g., "429 Too Many Requests")
  if (typeof rec.message === "string") {
    const m = rec.message.match(/^(\d{3})\b/);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
