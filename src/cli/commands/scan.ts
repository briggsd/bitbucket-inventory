// `bitbucket-review scan` — D-02/D-03 flags, D-17 preflight, D-05 summary, D-06 partial
// failure policy, D-07 exit codes. Exports both `registerScanCommand(program)` (commander
// wiring for bin/) and `runScan(opts)` (test entry point — bypasses commander so integration
// tests can inject a fake `connect()`).

import { mkdirSync } from "node:fs";
import type { Command } from "commander";
import { enrichRepo } from "../../extractors/inventory.js";
import { connect, listRepos } from "../../mcp/client.js";
import { AuthExpiredError } from "../../mcp/errors.js";
import type { McpSession } from "../../mcp/types.js";
import { openDb } from "../../storage/db.js";
import { resolveDbPath, resolveWorkspaceDir } from "../../storage/paths.js";
import { completeScan, listInProgressScans, startScan } from "../../storage/scans.js";
import { EXIT_ABORTED, EXIT_FETCH_FAILED, EXIT_OK, EXIT_USAGE } from "../exit.js";
import { resolveActiveDays, resolveDataDir, resolveMcpUrl, resolveWorkspace } from "../flags.js";
import { createLogger, type Logger, type LogLevel } from "../log.js";
import { runPreflight } from "../preflight.js";
import { printSummary } from "../summary.js";

// --- commander wiring -------------------------------------------------------

interface ScanFlags {
  workspace?: string;
  mcpUrl?: string;
  activeDays?: string;
  force?: boolean;
  dataDir?: string;
  verbose?: boolean;
  quiet?: boolean;
}

export function registerScanCommand(program: Command): void {
  program
    .command("scan")
    .description("Scan a Bitbucket Cloud workspace via Rovo MCP and write an inventory to SQLite")
    .option("--workspace <slug>", "workspace slug (or $ROVO_WORKSPACE)")
    .option("--mcp-url <url>", "Rovo MCP endpoint (or $ROVO_MCP_URL)")
    .option(
      "--active-days <N>",
      "active-flag threshold in days (or $BITBUCKET_REVIEW_ACTIVE_DAYS)",
      "90",
    )
    .option("--force", "bypass SHA cache and re-fetch every repo", false)
    .option("--data-dir <path>", "override storage root (or $BITBUCKET_REVIEW_DATA_DIR)")
    .option("-v, --verbose", "per-file log lines")
    .option("-q, --quiet", "summary + exit code only")
    .action(async (opts: ScanFlags) => {
      const level: LogLevel = opts.quiet ? "quiet" : opts.verbose ? "verbose" : "normal";
      const log = createLogger(level);

      const mcp = resolveMcpUrl(opts.mcpUrl);
      if ("error" in mcp) {
        log.error(mcp.error);
        process.exit(EXIT_USAGE);
      }
      const ws = resolveWorkspace(opts.workspace);
      if ("error" in ws) {
        log.error(ws.error);
        process.exit(EXIT_USAGE);
      }
      let activeDays: number;
      try {
        activeDays = resolveActiveDays(opts.activeDays);
      } catch (e) {
        log.error(e instanceof Error ? e.message : String(e));
        process.exit(EXIT_USAGE);
      }
      const dataDir = resolveDataDir(opts.dataDir);

      const code = await runScan({
        workspace: ws.workspace,
        mcpUrl: mcp.url,
        activeDays,
        force: !!opts.force,
        dataDirOverride: dataDir,
        log,
      });
      process.exit(code);
    });
}

// --- runScan — test-friendly entry point -----------------------------------

export interface RunScanOpts {
  workspace: string;
  mcpUrl: string;
  activeDays: number;
  force: boolean;
  dataDirOverride: string | null;
  log: Logger;
  // Test seam: the commander path supplies the production connect() via a default factory.
  connectFactory?: (url: string, onSseDeprecationWarning?: () => void) => Promise<McpSession>;
  // Test seam: set to true to revalidate the slug inside runScan (covers the --workspace
  // foo/../bar case when tests want to check exit-64 behaviour without going through commander).
  revalidateSlug?: boolean;
}

export async function runScan(opts: RunScanOpts): Promise<number> {
  const { log } = opts;

  if (opts.revalidateSlug) {
    const ws = resolveWorkspace(opts.workspace);
    if ("error" in ws) {
      log.error(ws.error);
      return EXIT_USAGE;
    }
  }

  mkdirSync(resolveWorkspaceDir(opts.workspace, opts.dataDirOverride), { recursive: true });
  const db = openDb(resolveDbPath(opts.workspace, opts.dataDirOverride));

  try {
    // D-17 preflight.
    const pf = runPreflight(db, opts.mcpUrl);
    if (!pf.ok) {
      log.error(pf.reason);
      return EXIT_ABORTED;
    }

    // Pitfall 8 — inform of stale in_progress rows. No auto-prune.
    const stale = listInProgressScans(db, opts.workspace);
    if (stale.length > 0) {
      log.warn(
        `found ${stale.length} previous in_progress scan(s) (ids: ${stale
          .map((s) => s.id)
          .join(", ")}) — not auto-pruned`,
      );
    }

    const wallStart = Date.now();
    const factory =
      opts.connectFactory ??
      (async (url, onSseDeprecationWarning) =>
        onSseDeprecationWarning ? connect({ url, onSseDeprecationWarning }) : connect({ url }));

    let session: McpSession;
    try {
      session = await factory(opts.mcpUrl, () => {
        log.warn("SSE transport is deprecated; EOL 2026-06-30");
      });
    } catch (e) {
      log.error(`connect failed: ${e instanceof Error ? e.message : String(e)}`);
      return EXIT_ABORTED;
    }

    const scanId = startScan(db, {
      workspace: opts.workspace,
      activeDays: opts.activeDays,
      mcpUrl: opts.mcpUrl,
      transportKind: session.transportKind,
      forceFlag: opts.force,
    });
    log.info(
      `scan ${scanId} started (workspace=${opts.workspace}, transport=${session.transportKind})`,
    );

    const fetchStart = Date.now();
    let repos: Awaited<ReturnType<typeof listRepos>>;
    try {
      repos = await listRepos(session, opts.workspace);
    } catch (e) {
      log.error(`listRepos failed: ${e instanceof Error ? e.message : String(e)}`);
      const msg = e instanceof Error ? e.message : String(e);
      db.prepare(
        `UPDATE scans SET status='fetch_failed_partial', finished_at=?, error_summary=? WHERE id=?`,
      ).run(new Date().toISOString(), msg, scanId);
      await session.close().catch(() => undefined);
      return EXIT_ABORTED;
    }
    const fetchMs = Date.now() - fetchStart;
    db.prepare(`UPDATE scans SET repo_count_expected=? WHERE id=?`).run(repos.length, scanId);

    const enrichStart = Date.now();
    const failedRepos: Array<{ slug: string; reason: string }> = [];
    let okCount = 0;
    let cachedCount = 0;
    let failedCount = 0;
    let rate429s = 0;
    let aborted = false;

    for (const repo of repos) {
      try {
        const outcome = await enrichRepo({
          session,
          db,
          scanId,
          repo,
          activeDays: opts.activeDays,
          dataDirOverride: opts.dataDirOverride,
          force: opts.force,
          capabilities: pf.capabilities,
          log,
        });
        rate429s += outcome.rate429sObserved;
        if (outcome.status === "ok") okCount++;
        else if (outcome.status === "cache_hit") cachedCount++;
        else {
          failedCount++;
          failedRepos.push({ slug: repo.slug, reason: outcome.error ?? "unknown" });
        }
      } catch (e) {
        if (e instanceof AuthExpiredError) {
          log.error("auth expired — aborting scan (Pitfall H7)");
          aborted = true;
          failedCount++;
          failedRepos.push({ slug: repo.slug, reason: "auth expired" });
          db.prepare(
            `UPDATE scans SET status='fetch_failed_partial', finished_at=?, error_summary='auth expired mid-scan' WHERE id=?`,
          ).run(new Date().toISOString(), scanId);
          break;
        }
        throw e;
      }
    }
    const enrichMs = Date.now() - enrichStart;

    let finalStatus: "complete" | "fetch_failed_partial";
    if (aborted) {
      finalStatus = "fetch_failed_partial";
      // Update the counters on the already-transitioned row so reports are accurate.
      db.prepare(
        `UPDATE scans SET repo_count_ok=?, repo_count_failed=?, repo_count_cached=?, rate_limit_429s=? WHERE id=?`,
      ).run(okCount, failedCount, cachedCount, rate429s, scanId);
    } else {
      finalStatus = completeScan(db, scanId, {
        okCount,
        failedCount,
        cachedCount,
        rate429s,
      });
    }

    await session.close().catch(() => undefined);

    printSummary(log, {
      workspace: opts.workspace,
      scanId,
      finalStatus,
      totalRepos: repos.length,
      okCount,
      cachedCount,
      failedCount,
      rate429s,
      failedRepos,
      timing: { wallClockMs: Date.now() - wallStart, fetchMs, enrichMs },
    });

    if (aborted) return EXIT_ABORTED;
    if (finalStatus === "fetch_failed_partial") return EXIT_FETCH_FAILED;
    return EXIT_OK;
  } finally {
    db.close();
  }
}
