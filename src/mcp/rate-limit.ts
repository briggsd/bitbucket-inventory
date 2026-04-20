// Concurrency-limited task queue with 429/503 retry + Retry-After + full jitter.
// Implements FOUND-03 (never silently skip) and Pitfall C2 (rate-limit silent partial data).
// Never retries 401/403/404/400 — Pitfall H7.

import PQueue from "p-queue";
import { RateLimitError } from "./errors.js";

const queue = new PQueue({ concurrency: 5 });
const MAX_DELAY_MS = 60_000;

export interface RetryOpts {
  maxAttempts?: number;
  baseDelayMs?: number;
}

export async function callToolWithRetry<T>(fn: () => Promise<T>, opts: RetryOpts = {}): Promise<T> {
  const max = opts.maxAttempts ?? 3;
  const base = opts.baseDelayMs ?? 1000;

  const task = async (): Promise<T> => {
    let lastRetryAfter: number | null = null;
    for (let attempt = 0; attempt < max; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (!isRetryable(err)) throw err;
        if (attempt === max - 1) throw new RateLimitError(max, lastRetryAfter);

        const hint = parseRetryAfterMs(err);
        lastRetryAfter = hint;
        const backoff = hint ?? base * 2 ** attempt;
        const jitter = Math.random() * backoff;
        const delay = Math.min(backoff + jitter, MAX_DELAY_MS);
        await sleep(delay);
      }
    }
    throw new RateLimitError(max, lastRetryAfter);
  };

  // Cast: PQueue.add returns undefined on timeout, but we never set a timeout.
  return queue.add(task) as Promise<T>;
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
