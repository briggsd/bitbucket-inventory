// FOUND-08 SHA-cache gate. Fresh repo.head_sha compared against the most recent complete
// scan's stored head_sha for the same slug. The gate DOES NOT write anything — the orchestrator
// decides what to do on a hit (copyRepoForward) or a miss (full enrichment).

import type { Db } from "../storage/db.js";
import { findPreviousRepoSha } from "../storage/repos.js";

export interface ShaCacheResult {
  hit: boolean;
  priorHeadSha: string | null;
}

export function shaCacheGate(args: {
  db: Db;
  workspace: string;
  slug: string;
  newHeadSha: string;
  force: boolean;
}): ShaCacheResult {
  if (args.force) return { hit: false, priorHeadSha: null };
  // WR-05: an empty newHeadSha (parse boundary fallback when mainbranch.target.hash is missing —
  // e.g., empty or archived repo) would otherwise match ANY prior row with an empty head_sha
  // and copy forward stale enrichment across unrelated repos. Treat empty SHA as cache miss so
  // enrichment proceeds normally and the downstream fetch either succeeds or fails loudly.
  if (!args.newHeadSha) return { hit: false, priorHeadSha: null };
  const prior = findPreviousRepoSha(args.db, args.workspace, args.slug);
  return { hit: prior !== null && prior === args.newHeadSha, priorHeadSha: prior };
}
