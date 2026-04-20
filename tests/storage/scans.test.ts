// T5-T10 — scan session state machine (FOUND-07). Crash invariant: in_progress rows NEVER
// shadow the latest complete scan. Pitfall C4 / Phase 1 Success Criterion 5.

import { describe, expect, it } from "vitest";
import { openDb } from "../../src/storage/db.js";
import {
  completeScan,
  latestCompleteScanId,
  listInProgressScans,
  startScan,
} from "../../src/storage/scans.js";

function makeInput(workspace = "acme") {
  return {
    workspace,
    activeDays: 90,
    mcpUrl: "https://mcp.example.com/mcp",
    transportKind: "streamable-http" as const,
    forceFlag: false,
  };
}

describe("scan state machine", () => {
  it("T5: startScan inserts row with status='in_progress' and returns scan_id > 0", () => {
    const db = openDb(":memory:");
    try {
      const id = startScan(db, makeInput());
      expect(id).toBeGreaterThan(0);
      const row = db.prepare(`SELECT status FROM scans WHERE id = ?`).get(id) as {
        status: string;
      };
      expect(row.status).toBe("in_progress");
    } finally {
      db.close();
    }
  });

  it("T6: completeScan with failedCount=0 sets status='complete' and finished_at NOT NULL", () => {
    const db = openDb(":memory:");
    try {
      const id = startScan(db, makeInput());
      const status = completeScan(db, id, {
        okCount: 5,
        failedCount: 0,
        cachedCount: 2,
        rate429s: 0,
      });
      expect(status).toBe("complete");
      const row = db
        .prepare(
          `SELECT status, finished_at, repo_count_ok, repo_count_cached FROM scans WHERE id = ?`,
        )
        .get(id) as {
        status: string;
        finished_at: string | null;
        repo_count_ok: number;
        repo_count_cached: number;
      };
      expect(row.status).toBe("complete");
      expect(row.finished_at).not.toBeNull();
      expect(row.repo_count_ok).toBe(5);
      expect(row.repo_count_cached).toBe(2);
    } finally {
      db.close();
    }
  });

  it("T7: completeScan with failedCount>0 sets status='fetch_failed_partial'", () => {
    const db = openDb(":memory:");
    try {
      const id = startScan(db, makeInput());
      const status = completeScan(db, id, {
        okCount: 3,
        failedCount: 2,
        cachedCount: 1,
        rate429s: 7,
      });
      expect(status).toBe("fetch_failed_partial");
      const row = db.prepare(`SELECT status, rate_limit_429s FROM scans WHERE id = ?`).get(id) as {
        status: string;
        rate_limit_429s: number;
      };
      expect(row.status).toBe("fetch_failed_partial");
      expect(row.rate_limit_429s).toBe(7);
    } finally {
      db.close();
    }
  });

  it("T8: latestCompleteScanId returns null when only in_progress exists (crash scenario)", () => {
    const db = openDb(":memory:");
    try {
      startScan(db, makeInput());
      expect(latestCompleteScanId(db, "acme")).toBeNull();
    } finally {
      db.close();
    }
  });

  it("T9: latestCompleteScanId returns previous complete scan when newer in_progress exists", async () => {
    // Phase 1 Success Criterion 5: in_progress must NOT shadow a prior complete.
    const db = openDb(":memory:");
    try {
      const first = startScan(db, makeInput());
      completeScan(db, first, { okCount: 1, failedCount: 0, cachedCount: 0, rate429s: 0 });
      // Small delay so started_at differs; SQLite sort order is by started_at DESC.
      await new Promise((r) => setTimeout(r, 10));
      const second = startScan(db, makeInput()); // stays in_progress (crashed scan)
      expect(second).toBeGreaterThan(first);
      expect(latestCompleteScanId(db, "acme")).toBe(first);
    } finally {
      db.close();
    }
  });

  it("T10: listInProgressScans returns exactly the in_progress rows", () => {
    const db = openDb(":memory:");
    try {
      const a = startScan(db, makeInput("ws1"));
      const b = startScan(db, makeInput("ws1"));
      const c = startScan(db, makeInput("ws2")); // different workspace
      completeScan(db, a, { okCount: 1, failedCount: 0, cachedCount: 0, rate429s: 0 });

      const ws1 = listInProgressScans(db, "ws1");
      expect(ws1.map((r) => r.id)).toEqual([b]);

      const ws2 = listInProgressScans(db, "ws2");
      expect(ws2.map((r) => r.id)).toEqual([c]);
    } finally {
      db.close();
    }
  });
});
