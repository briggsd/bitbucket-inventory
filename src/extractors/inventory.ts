// Per-repo enrichment orchestrator. Sequentially calls the extractors, writes the outcome in
// a single db.transaction per repo (research anti-pattern note: per-repo, NOT per-scan), and
// translates typed MCP errors into the counter/status columns the summary reads from.
//
// AuthExpiredError is re-thrown after marking the current repo fetch_failed — the outer
// orchestrator uses that signal to abort the scan (Pitfall H7 — fail loudly).

import type { Logger } from "../cli/log.js";
import type { CapabilityMatrix } from "../mcp/capabilities.js";
import { getFileOrDirectory } from "../mcp/client.js";
import { AuthExpiredError, RateLimitError } from "../mcp/errors.js";
import type { McpSession, RepoRecord } from "../mcp/types.js";
import { writeFileAtomic } from "../storage/cache.js";
import type { Db } from "../storage/db.js";
import {
  copyRepoForward,
  insertRepoSkeleton,
  markFetchFailed,
  updateRepoEnrichment,
} from "../storage/repos.js";
import { incrementCounter, latestCompleteScanId } from "../storage/scans.js";
import { isActive } from "./active.js";
import { resolveOwner } from "./codeowners.js";
import { derivePrimaryLanguage } from "./languages.js";
import { detectManifests, MANIFEST_FILENAMES } from "./manifests.js";
import { shaCacheGate } from "./sha-cache.js";

export interface EnrichOutcome {
  status: "ok" | "cache_hit" | "fetch_failed";
  repoId: number;
  rate429sObserved: number;
  error?: string;
}

export async function enrichRepo(args: {
  session: McpSession;
  db: Db;
  scanId: number;
  repo: RepoRecord;
  activeDays: number;
  dataDirOverride: string | null;
  force: boolean;
  capabilities: CapabilityMatrix;
  log: Logger;
}): Promise<EnrichOutcome> {
  const { repo, db, scanId, log } = args;
  let rate429s = 0;

  // 1. SHA-cache gate. On a hit, find the prior row in the latest complete scan and clone it.
  const gate = shaCacheGate({
    db,
    workspace: repo.workspace,
    slug: repo.slug,
    newHeadSha: repo.head_sha,
    force: args.force,
  });
  if (gate.hit) {
    const priorScanId = latestCompleteScanId(db, repo.workspace);
    if (priorScanId !== null) {
      const priorRow = db
        .prepare(`SELECT id FROM repos WHERE scan_id=? AND slug=?`)
        .get(priorScanId, repo.slug) as { id: number } | undefined;
      if (priorRow) {
        const newRepoId = copyRepoForward(db, priorRow.id, scanId);
        incrementCounter(db, scanId, "repo_count_cached");
        log.repoLine("✓", repo.slug, `cached (sha ${repo.head_sha.slice(0, 6)} match)`);
        return { status: "cache_hit", repoId: newRepoId, rate429sObserved: 0 };
      }
    }
    // Defensive: prior row missing despite the SHA match — fall through and re-fetch.
  }

  // 2. Insert skeleton row (fetch_status='pending').
  const repoId = insertRepoSkeleton(db, scanId, repo);

  // Called once per retryable attempt (429/503/timeout) inside the rate-limit wrapper. Counts
  // successful-retry 429s too — T5 (SC3b): two 429s followed by a 200 should still increment
  // the per-scan rate_limit_429s counter by 2.
  const onRetryAttempt = () => {
    rate429s++;
    incrementCounter(db, scanId, "rate_limit_429s");
  };

  try {
    // 3. Manifest detection (single files.get at `/` with max_depth when supported).
    const { flags, entries } = await detectManifests({
      session: args.session,
      workspace: repo.workspace,
      repoSlug: repo.slug,
      ref: repo.head_sha,
      capabilities: args.capabilities,
      onRetryAttempt,
    });

    // 4. Owner resolution (CODEOWNERS probes + commit fallback).
    const owner = await resolveOwner({
      session: args.session,
      workspace: repo.workspace,
      repoSlug: repo.slug,
      ref: repo.head_sha,
      capabilities: args.capabilities,
      onRetryAttempt,
    });

    // 5. Fetch + cache manifest file contents only. Warms the FOUND-05 cache for Phase 2.
    let fetchedCount = 0;
    let fetchedBytes = 0;
    for (const entry of entries) {
      if (entry.kind !== "file") continue;
      const basename = entry.path.split("/").pop() ?? "";
      const isManifest =
        (MANIFEST_FILENAMES as readonly string[]).includes(basename) ||
        basename.endsWith(".csproj");
      if (!isManifest) continue;
      const tree = await getFileOrDirectory(args.session, {
        workspace: repo.workspace,
        repoSlug: repo.slug,
        ref: repo.head_sha,
        path: entry.path,
        onRetryAttempt,
      });
      if (tree.kind === "file") {
        await writeFileAtomic({
          workspace: repo.workspace,
          dataDirOverride: args.dataDirOverride,
          sha: repo.head_sha,
          relPath: entry.path,
          content: tree.bytes,
        });
        fetchedCount++;
        fetchedBytes += tree.size;
      }
    }

    // 6. Active flag + primary language.
    const active = isActive(repo.last_commit_at, args.activeDays);
    const primaryLanguage = derivePrimaryLanguage(repo, flags);

    // 7. Commit enrichment + counter in a single per-repo transaction.
    db.transaction(() => {
      updateRepoEnrichment(db, repoId, {
        isActive: active,
        owner: owner.owner,
        ownerSource: owner.source,
        primaryLanguage,
        flags,
        fileCount: entries.filter((e) => e.kind === "file").length,
        headSha: repo.head_sha,
      });
      incrementCounter(db, scanId, "repo_count_ok");
    })();

    log.repoLine("→", repo.slug, `fetched ${fetchedCount} files (${formatSize(fetchedBytes)})`);
    return { status: "ok", repoId, rate429sObserved: rate429s };
  } catch (err) {
    // Pitfall H7: AuthExpired → mark, then re-throw so the orchestrator aborts the whole scan.
    if (err instanceof AuthExpiredError) {
      db.transaction(() => {
        markFetchFailed(db, repoId, "auth expired");
        incrementCounter(db, scanId, "repo_count_failed");
      })();
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    db.transaction(() => {
      markFetchFailed(db, repoId, msg);
      incrementCounter(db, scanId, "repo_count_failed");
      if (err instanceof RateLimitError) {
        incrementCounter(db, scanId, "rate_limit_429s", err.attempts);
      }
    })();
    if (err instanceof RateLimitError) rate429s += err.attempts;
    log.repoLine("✗", repo.slug, `fetch_failed: ${msg}`);
    return { status: "fetch_failed", repoId, rate429sObserved: rate429s, error: msg };
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
