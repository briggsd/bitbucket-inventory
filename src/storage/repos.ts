// Minimal repo gateway for Plan 01-01. Plan 01-02 extends with enrichment writes.
// All SQL uses prepared statements (T-01-03 SQL-injection mitigation).

import type { RepoRecord } from "../mcp/types.js";
import type { Db } from "./db.js";

export function insertRepoSkeleton(db: Db, scanId: number, repo: RepoRecord): number {
  const stmt = db.prepare(`
    INSERT INTO repos (scan_id, workspace, slug, full_name, url, description,
      primary_language, size_bytes, default_branch, head_sha, last_commit_at, created_at_remote, fetch_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
  `);
  const res = stmt.run(
    scanId,
    repo.workspace,
    repo.slug,
    repo.full_name,
    repo.url,
    repo.description,
    repo.primary_language,
    repo.size_bytes,
    repo.default_branch,
    repo.head_sha,
    repo.last_commit_at,
    repo.created_at,
  );
  return Number(res.lastInsertRowid);
}

// SHA-cache gate (Pattern 5): look up the same slug's head_sha from the latest complete scan.
export function findPreviousRepoSha(db: Db, workspace: string, slug: string): string | null {
  const row = db
    .prepare(`
      SELECT head_sha FROM repos
      WHERE workspace = ? AND slug = ? AND fetch_status IN ('ok','cache_hit')
        AND scan_id = (SELECT id FROM scans WHERE workspace = ? AND status = 'complete'
                       ORDER BY started_at DESC LIMIT 1)
    `)
    .get(workspace, slug, workspace) as { head_sha: string | null } | undefined;
  return row?.head_sha ?? null;
}
