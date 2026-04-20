// Scan session state machine (FOUND-07). Every scan is a row in `scans`; status transitions are
// 'in_progress' (initial) -> 'complete' | 'fetch_failed_partial' (terminal). Orphaned
// 'in_progress' rows (from crashed scans) are NOT auto-cleaned — they are forensic breadcrumbs.
// latest_complete_scan view guarantees reads never see in_progress data (Pitfall C4).

import type { Db } from "./db.js";

export interface ScanStartInput {
  workspace: string;
  activeDays: number;
  mcpUrl: string;
  transportKind: "streamable-http" | "sse";
  forceFlag: boolean;
}

export interface ScanOutcomeCounters {
  okCount: number;
  failedCount: number;
  cachedCount: number;
  rate429s: number;
}

export function startScan(db: Db, input: ScanStartInput): number {
  const stmt = db.prepare(`
    INSERT INTO scans (workspace, started_at, status, active_days, mcp_url, transport_kind, force_flag)
    VALUES (?, ?, 'in_progress', ?, ?, ?, ?)
  `);
  const res = stmt.run(
    input.workspace,
    new Date().toISOString(),
    input.activeDays,
    input.mcpUrl,
    input.transportKind,
    input.forceFlag ? 1 : 0,
  );
  return Number(res.lastInsertRowid);
}

export function completeScan(
  db: Db,
  scanId: number,
  c: ScanOutcomeCounters,
): "complete" | "fetch_failed_partial" {
  const status = c.failedCount > 0 ? "fetch_failed_partial" : "complete";
  db.prepare(`
    UPDATE scans SET status = ?, finished_at = ?,
      repo_count_ok = ?, repo_count_failed = ?, repo_count_cached = ?, rate_limit_429s = ?
    WHERE id = ?
  `).run(
    status,
    new Date().toISOString(),
    c.okCount,
    c.failedCount,
    c.cachedCount,
    c.rate429s,
    scanId,
  );
  return status;
}

export function latestCompleteScanId(db: Db, workspace: string): number | null {
  const row = db
    .prepare(`
      SELECT id FROM scans WHERE workspace = ? AND status = 'complete'
      ORDER BY started_at DESC LIMIT 1
    `)
    .get(workspace) as { id: number } | undefined;
  return row?.id ?? null;
}

export function listInProgressScans(
  db: Db,
  workspace: string,
): Array<{ id: number; started_at: string }> {
  return db
    .prepare(`
      SELECT id, started_at FROM scans WHERE workspace = ? AND status = 'in_progress'
      ORDER BY started_at DESC
    `)
    .all(workspace) as Array<{ id: number; started_at: string }>;
}

// Streaming counter update used by the orchestrator during the per-repo loop. Updates are
// incremental so a crash leaves partial counters on the in_progress row — which is fine
// because the row never participates in `latest_complete_scan` reads.
//
// SQLi note (T-02-07): `counter` is typed as a string-literal union. TypeScript forbids
// arbitrary strings at every call site, so the `${counter}` interpolation cannot smuggle user
// input — the value is constrained to four known column identifiers at the type boundary.
export type ScanCounter =
  | "repo_count_ok"
  | "repo_count_failed"
  | "repo_count_cached"
  | "rate_limit_429s";

export function incrementCounter(db: Db, scanId: number, counter: ScanCounter, n = 1): void {
  db.prepare(`UPDATE scans SET ${counter} = ${counter} + ? WHERE id = ?`).run(n, scanId);
}
