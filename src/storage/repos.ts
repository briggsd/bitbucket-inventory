// Repo gateway. Plan 01-01 introduced insertRepoSkeleton + findPreviousRepoSha; Plan 01-02
// extends with enrichment writes (updateRepoEnrichment), SHA-cache row copy (copyRepoForward),
// failure marking (markFetchFailed), and the per-scan listing (listReposForScan) used by the
// summary printer and tests.
//
// All SQL uses prepared statements (T-01-03 / T-02-08 SQL-injection mitigation).

import type { ManifestFlags } from "../extractors/manifests.js";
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

export interface RepoEnrichment {
  isActive: boolean;
  owner: string | null;
  ownerSource: "codeowners" | "most_frequent_committer" | "none";
  primaryLanguage: string | null;
  flags: ManifestFlags;
  fileCount: number | null;
  headSha: string;
}

// Success path: UPSERTs the enrichment fields and flips fetch_status to 'ok'. Caller wraps in
// a db.transaction if multiple writes need atomicity (orchestrator does this for the counter +
// enrichment pair). `cache_key` is set to the head_sha used for this enrichment — future scans
// compare against it via the SHA-cache gate.
export function updateRepoEnrichment(db: Db, repoId: number, e: RepoEnrichment): void {
  db.prepare(`
    UPDATE repos SET
      is_active = ?, owner = ?, owner_source = ?, primary_language = ?,
      has_package_json = ?, has_pyproject_toml = ?, has_requirements_txt = ?, has_pipfile = ?,
      has_pom_xml = ?, has_go_mod = ?, has_csproj = ?, file_count = ?,
      fetch_status = 'ok', cache_key = ?
    WHERE id = ?
  `).run(
    e.isActive ? 1 : 0,
    e.owner,
    e.ownerSource,
    e.primaryLanguage,
    e.flags.has_package_json ? 1 : 0,
    e.flags.has_pyproject_toml ? 1 : 0,
    e.flags.has_requirements_txt ? 1 : 0,
    e.flags.has_pipfile ? 1 : 0,
    e.flags.has_pom_xml ? 1 : 0,
    e.flags.has_go_mod ? 1 : 0,
    e.flags.has_csproj ? 1 : 0,
    e.fileCount,
    e.headSha,
    repoId,
  );
}

// Failure path. Stores `err.message` only (T-02-06 — never the response body).
export function markFetchFailed(db: Db, repoId: number, error: string): void {
  db.prepare(`UPDATE repos SET fetch_status = 'fetch_failed', fetch_error = ? WHERE id = ?`).run(
    error,
    repoId,
  );
}

// SHA-cache hit (FOUND-08): clone the prior scan's row into the new scan with fetch_status
// flipped to 'cache_hit'. Single prepared INSERT with positional parameters — no dynamic SQL
// (T-02-08). Returns the newly inserted row id.
interface RepoRow {
  workspace: string;
  slug: string;
  full_name: string;
  url: string;
  description: string | null;
  primary_language: string | null;
  size_bytes: number | null;
  default_branch: string | null;
  head_sha: string | null;
  last_commit_at: string | null;
  created_at_remote: string | null;
  is_active: number;
  owner: string | null;
  owner_source: string | null;
  has_package_json: number;
  has_pyproject_toml: number;
  has_requirements_txt: number;
  has_pipfile: number;
  has_pom_xml: number;
  has_go_mod: number;
  has_csproj: number;
  file_count: number | null;
  cache_key: string | null;
}

export function copyRepoForward(db: Db, priorRepoId: number, newScanId: number): number {
  const row = db.prepare(`SELECT * FROM repos WHERE id = ?`).get(priorRepoId) as
    | RepoRow
    | undefined;
  if (!row) throw new Error(`copyRepoForward: prior repo row ${priorRepoId} not found`);
  const res = db
    .prepare(`
      INSERT INTO repos (
        scan_id, workspace, slug, full_name, url, description, primary_language,
        size_bytes, default_branch, head_sha, last_commit_at, created_at_remote,
        is_active, owner, owner_source,
        has_package_json, has_pyproject_toml, has_requirements_txt, has_pipfile,
        has_pom_xml, has_go_mod, has_csproj, file_count,
        fetch_status, cache_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'cache_hit', ?)
    `)
    .run(
      newScanId,
      row.workspace,
      row.slug,
      row.full_name,
      row.url,
      row.description,
      row.primary_language,
      row.size_bytes,
      row.default_branch,
      row.head_sha,
      row.last_commit_at,
      row.created_at_remote,
      row.is_active,
      row.owner,
      row.owner_source,
      row.has_package_json,
      row.has_pyproject_toml,
      row.has_requirements_txt,
      row.has_pipfile,
      row.has_pom_xml,
      row.has_go_mod,
      row.has_csproj,
      row.file_count,
      row.cache_key,
    );
  return Number(res.lastInsertRowid);
}

// Used by the summary printer and tests. Returns untyped rows — callers pick the columns they
// need; this gateway does not constrain schema shape since `repos.*` is the whole table.
export interface RepoListRow {
  id: number;
  scan_id: number;
  workspace: string;
  slug: string;
  full_name: string;
  url: string;
  primary_language: string | null;
  head_sha: string | null;
  last_commit_at: string | null;
  is_active: number;
  owner: string | null;
  owner_source: string | null;
  fetch_status: string;
  fetch_error: string | null;
  cache_key: string | null;
}

export function listReposForScan(db: Db, scanId: number): RepoListRow[] {
  return db
    .prepare(`
      SELECT id, scan_id, workspace, slug, full_name, url, primary_language,
             head_sha, last_commit_at, is_active, owner, owner_source,
             fetch_status, fetch_error, cache_key
      FROM repos WHERE scan_id = ? ORDER BY slug
    `)
    .all(scanId) as RepoListRow[];
}
