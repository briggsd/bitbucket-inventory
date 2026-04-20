// D-05 / OPS-02 / OPS-03 end-of-scan summary. Fixed labels, one value per line, grep-friendly.
// No ANSI, no box-drawing characters — the output must be greppable from scripts (rsync-style).

import type { Logger } from "./log.js";

export interface SummaryInput {
  workspace: string;
  scanId: number;
  finalStatus: "complete" | "fetch_failed_partial";
  totalRepos: number;
  okCount: number;
  cachedCount: number;
  failedCount: number;
  rate429s: number;
  failedRepos: Array<{ slug: string; reason: string }>;
  timing: { wallClockMs: number; fetchMs: number; enrichMs: number };
}

export function printSummary(log: Logger, s: SummaryInput): void {
  log.info("scan summary");
  log.info(`workspace:          ${s.workspace}`);
  log.info(`scan_id:            ${s.scanId}`);
  log.info(`status:             ${s.finalStatus}`);
  log.info(`total_repos:        ${s.totalRepos}`);
  log.info(`cache_hits:         ${s.cachedCount}`);
  log.info(`cache_misses:       ${s.okCount}`);
  log.info(`fetch_failed:       ${s.failedCount}`);
  log.info(`rate_limit_429s:    ${s.rate429s}`);
  log.info(`wall_clock_ms:      ${s.timing.wallClockMs}`);
  log.info(`fetch_stage_ms:     ${s.timing.fetchMs}`);
  log.info(`enrich_stage_ms:    ${s.timing.enrichMs}`);
  if (s.failedCount > 0 && s.failedRepos.length > 0) {
    log.info("failed_repos:");
    for (const f of s.failedRepos) {
      log.info(`  ${f.slug}: ${f.reason}`);
    }
  }
}
