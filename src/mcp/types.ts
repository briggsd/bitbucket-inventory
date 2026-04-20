// Public MCP adapter types. Extractors and the storage layer MUST import only from here
// (or from ./client, ./errors) — never from @modelcontextprotocol/sdk. Enforces FOUND-04.

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

export interface RepoRecord {
  slug: string;
  full_name: string;
  workspace: string;
  url: string;
  description: string | null;
  primary_language: string | null;
  size_bytes: number | null;
  default_branch: string;
  head_sha: string;
  // WR-04: may be null for newly-created repos with no commits (no mainbranch.target.date).
  // isActive() treats null as inactive rather than throwing, so the repo is not classified as
  // fetch_failed for benign upstream data-quality gaps.
  last_commit_at: string | null;
  created_at: string;
}

export interface FileContent {
  path: string;
  ref: string;
  bytes: Buffer;
  size: number;
  kind: "file";
}

export interface DirectoryEntry {
  path: string;
  kind: "file" | "directory";
  size: number | null;
  commit_sha: string | null;
}

export interface DirectoryListing {
  path: string;
  ref: string;
  entries: DirectoryEntry[];
  kind: "directory";
}

export type TreeResult = FileContent | DirectoryListing;

export interface BranchRecord {
  name: string;
  target_sha: string;
  target_date: string;
}

export interface CommitRecord {
  sha: string;
  author_email: string | null;
  author_name: string | null;
  date: string;
}

export interface McpSession {
  client: Client;
  transportKind: "streamable-http" | "sse";
  mcpUrl: string;
  close(): Promise<void>;
}
