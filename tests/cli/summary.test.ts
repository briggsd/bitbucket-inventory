// T12-T14 — summary printer: grep-friendly labels, failed_repos block, no ANSI.

import { describe, expect, it } from "vitest";
import type { Logger } from "../../src/cli/log.js";
import { printSummary, type SummaryInput } from "../../src/cli/summary.js";

function captureLogger(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  const log: Logger = {
    level: "normal",
    info: (m) => lines.push(m),
    verbose: () => undefined,
    warn: (m) => lines.push(`warn: ${m}`),
    error: (m) => lines.push(`error: ${m}`),
    repoLine: (s, slug, detail) => lines.push(`${s} ${slug} ${detail}`),
  };
  return { log, lines };
}

function input(overrides: Partial<SummaryInput> = {}): SummaryInput {
  return {
    workspace: "acme",
    scanId: 7,
    finalStatus: "complete",
    totalRepos: 3,
    okCount: 3,
    cachedCount: 0,
    failedCount: 0,
    rate429s: 0,
    failedRepos: [],
    timing: { wallClockMs: 1234, fetchMs: 100, enrichMs: 1000 },
    ...overrides,
  };
}

describe("printSummary", () => {
  it("T12: emits labelled lines that satisfy grep regexes per D-05", () => {
    const { log, lines } = captureLogger();
    printSummary(log, input());
    const joined = lines.join("\n");
    expect(joined).toMatch(/^scan summary$/m);
    expect(joined).toMatch(/^workspace:\s+acme$/m);
    expect(joined).toMatch(/^scan_id:\s+7$/m);
    expect(joined).toMatch(/^status:\s+complete$/m);
    expect(joined).toMatch(/^total_repos:\s+3$/m);
    expect(joined).toMatch(/^cache_hits:\s+0$/m);
    expect(joined).toMatch(/^cache_misses:\s+3$/m);
    expect(joined).toMatch(/^fetch_failed:\s+0$/m);
    expect(joined).toMatch(/^rate_limit_429s:\s+0$/m);
    expect(joined).toMatch(/^wall_clock_ms:\s+1234$/m);
    expect(joined).toMatch(/^fetch_stage_ms:\s+100$/m);
    expect(joined).toMatch(/^enrich_stage_ms:\s+1000$/m);
  });

  it("T13: failed_repos block appears only when failedCount > 0", () => {
    const ok = captureLogger();
    printSummary(ok.log, input());
    expect(ok.lines.some((l) => l.startsWith("failed_repos"))).toBe(false);

    const fail = captureLogger();
    printSummary(
      fail.log,
      input({
        finalStatus: "fetch_failed_partial",
        okCount: 1,
        failedCount: 2,
        failedRepos: [
          { slug: "alpha", reason: "429 retries exhausted" },
          { slug: "beta", reason: "timeout" },
        ],
      }),
    );
    const joined = fail.lines.join("\n");
    expect(joined).toMatch(/^failed_repos:$/m);
    expect(joined).toMatch(/^\s+alpha: 429 retries exhausted$/m);
    expect(joined).toMatch(/^\s+beta: timeout$/m);
  });

  it("T14: no ANSI escape sequences appear in any output line", () => {
    const { log, lines } = captureLogger();
    printSummary(log, input({ failedCount: 1, failedRepos: [{ slug: "x", reason: "err" }] }));
    for (const l of lines) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: scanning for ANSI escape.
      expect(l).not.toMatch(/\x1b\[/);
    }
  });
});
