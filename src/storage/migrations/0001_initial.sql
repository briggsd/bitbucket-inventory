-- Migration 0001 — initial schema for Phase 1 (FOUND-06, FOUND-07, D-16/D-17)
-- Tables: scans, repos, scan_files (file cache manifest), mcp_capabilities
-- Design notes:
--   - INTEGER PRIMARY KEY (not AUTOINCREMENT) — lighter-weight; rowid suffices (research anti-pattern note)
--   - CHECK constraint on scans.status enforces the state machine transitions
--   - `latest_complete_scan` view backs the SHA-cache gate lookup (Pattern 5) — in_progress rows never shadow

CREATE TABLE scans (
  id                    INTEGER PRIMARY KEY,
  workspace             TEXT NOT NULL,
  started_at            TEXT NOT NULL,
  finished_at           TEXT,
  status                TEXT NOT NULL DEFAULT 'in_progress',
  active_days           INTEGER NOT NULL,
  mcp_url               TEXT NOT NULL,
  transport_kind        TEXT,
  force_flag            INTEGER NOT NULL DEFAULT 0,
  repo_count_expected   INTEGER,
  repo_count_ok         INTEGER NOT NULL DEFAULT 0,
  repo_count_failed     INTEGER NOT NULL DEFAULT 0,
  repo_count_cached     INTEGER NOT NULL DEFAULT 0,
  rate_limit_429s       INTEGER NOT NULL DEFAULT 0,
  error_summary         TEXT,
  CHECK (status IN ('in_progress','complete','fetch_failed_partial'))
);
CREATE INDEX idx_scans_workspace_status_started ON scans(workspace, status, started_at DESC);

CREATE VIEW latest_complete_scan AS
  SELECT * FROM scans WHERE status = 'complete'
  ORDER BY started_at DESC LIMIT 1;

CREATE TABLE repos (
  id                    INTEGER PRIMARY KEY,
  scan_id               INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  workspace             TEXT NOT NULL,
  slug                  TEXT NOT NULL,
  full_name             TEXT NOT NULL,
  url                   TEXT NOT NULL,
  description           TEXT,
  primary_language      TEXT,
  size_bytes            INTEGER,
  default_branch        TEXT,
  head_sha              TEXT,
  last_commit_at        TEXT,
  created_at_remote     TEXT,
  is_active             INTEGER NOT NULL DEFAULT 0,
  owner                 TEXT,
  owner_source          TEXT,           -- 'codeowners' | 'most_frequent_committer' | 'none'
  has_package_json      INTEGER NOT NULL DEFAULT 0,
  has_pyproject_toml    INTEGER NOT NULL DEFAULT 0,
  has_requirements_txt  INTEGER NOT NULL DEFAULT 0,
  has_pipfile           INTEGER NOT NULL DEFAULT 0,
  has_pom_xml           INTEGER NOT NULL DEFAULT 0,
  has_go_mod            INTEGER NOT NULL DEFAULT 0,
  has_csproj            INTEGER NOT NULL DEFAULT 0,
  file_count            INTEGER,
  fetch_status          TEXT NOT NULL DEFAULT 'pending',
  fetch_error           TEXT,
  cache_key             TEXT,
  UNIQUE(scan_id, slug),
  CHECK (fetch_status IN ('pending','cache_hit','ok','fetch_failed'))
);
CREATE INDEX idx_repos_scan_slug ON repos(scan_id, slug);
CREATE INDEX idx_repos_workspace_slug ON repos(workspace, slug);

CREATE TABLE scan_files (
  id                    INTEGER PRIMARY KEY,
  scan_id               INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  repo_id               INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  path                  TEXT NOT NULL,
  ref_sha               TEXT NOT NULL,
  size_bytes            INTEGER,
  cached_at             TEXT NOT NULL,
  UNIQUE(repo_id, path, ref_sha)
);
CREATE INDEX idx_scan_files_repo ON scan_files(repo_id);

CREATE TABLE mcp_capabilities (
  mcp_url                         TEXT PRIMARY KEY,
  probed_at                       TEXT NOT NULL,
  handshake                       TEXT NOT NULL,
  transport_kind                  TEXT NOT NULL,
  sse_deprecation_warning_emitted INTEGER NOT NULL DEFAULT 0,
  tool_bitbucket_repository       TEXT NOT NULL,
  tool_bitbucket_repo_content     TEXT NOT NULL,
  all_tools_json                  TEXT NOT NULL,
  max_depth_supported             TEXT NOT NULL,
  head_sha_location               TEXT NOT NULL,
  files_get_directory_listing     TEXT NOT NULL,
  commit_enumeration              TEXT NOT NULL,
  probe_repo_used                 TEXT,
  errors_json                     TEXT NOT NULL
);
