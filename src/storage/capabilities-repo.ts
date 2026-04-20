// Capability matrix persistence (D-17). Upserts a single row per MCP URL so later scans can skip
// the probe unless capabilities changed. JSON columns are stored as TEXT with explicit encode/decode.

import type { CapabilityMatrix } from "../mcp/capabilities.js";
import type { Db } from "./db.js";

interface CapabilityRow {
  mcp_url: string;
  probed_at: string;
  handshake: string;
  transport_kind: string;
  sse_deprecation_warning_emitted: number;
  tool_bitbucket_repository: string;
  tool_bitbucket_repo_content: string;
  all_tools_json: string;
  max_depth_supported: string;
  head_sha_location: string;
  files_get_directory_listing: string;
  commit_enumeration: string;
  probe_repo_used: string | null;
  errors_json: string;
}

export function saveCapabilities(db: Db, mcpUrl: string, matrix: CapabilityMatrix): void {
  db.prepare(`
    INSERT INTO mcp_capabilities (
      mcp_url, probed_at, handshake, transport_kind, sse_deprecation_warning_emitted,
      tool_bitbucket_repository, tool_bitbucket_repo_content, all_tools_json,
      max_depth_supported, head_sha_location, files_get_directory_listing,
      commit_enumeration, probe_repo_used, errors_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(mcp_url) DO UPDATE SET
      probed_at = excluded.probed_at,
      handshake = excluded.handshake,
      transport_kind = excluded.transport_kind,
      sse_deprecation_warning_emitted = excluded.sse_deprecation_warning_emitted,
      tool_bitbucket_repository = excluded.tool_bitbucket_repository,
      tool_bitbucket_repo_content = excluded.tool_bitbucket_repo_content,
      all_tools_json = excluded.all_tools_json,
      max_depth_supported = excluded.max_depth_supported,
      head_sha_location = excluded.head_sha_location,
      files_get_directory_listing = excluded.files_get_directory_listing,
      commit_enumeration = excluded.commit_enumeration,
      probe_repo_used = excluded.probe_repo_used,
      errors_json = excluded.errors_json
  `).run(
    mcpUrl,
    new Date().toISOString(),
    matrix.handshake,
    matrix.transport_kind,
    matrix.sse_deprecation_warning_emitted ? 1 : 0,
    matrix.tools.bitbucketRepository,
    matrix.tools.bitbucketRepoContent,
    JSON.stringify(matrix.tools.all_tools),
    matrix.max_depth_supported,
    matrix.head_sha_location,
    matrix.files_get_directory_listing,
    matrix.commit_enumeration,
    matrix.probe_repo_used,
    JSON.stringify(matrix.errors),
  );
}

export function getCapabilities(db: Db, mcpUrl: string): CapabilityMatrix | null {
  const row = db.prepare(`SELECT * FROM mcp_capabilities WHERE mcp_url = ?`).get(mcpUrl) as
    | CapabilityRow
    | undefined;
  if (!row) return null;
  return {
    handshake: row.handshake as "OK" | "FAIL",
    transport_kind: row.transport_kind as "streamable-http" | "sse",
    sse_deprecation_warning_emitted: row.sse_deprecation_warning_emitted === 1,
    tools: {
      bitbucketRepository: row.tool_bitbucket_repository as "OK" | "MISSING",
      bitbucketRepoContent: row.tool_bitbucket_repo_content as "OK" | "MISSING",
      all_tools: parseJsonArray(row.all_tools_json),
    },
    max_depth_supported: row.max_depth_supported as "OK" | "FAIL" | "UNKNOWN",
    head_sha_location: row.head_sha_location as
      | "mainbranch.target.hash"
      | "branches_get_required"
      | "UNKNOWN",
    files_get_directory_listing: row.files_get_directory_listing as "OK" | "FAIL" | "UNKNOWN",
    commit_enumeration: row.commit_enumeration as "OK" | "SINGLE_ONLY" | "UNKNOWN",
    probe_repo_used: row.probe_repo_used,
    errors: parseJsonArray(row.errors_json),
  };
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
