// `bitbucket-review doctor` — probe MCP capabilities and cache them (D-16, D-17).
// Exit codes per D-07:
//   0 = all-OK capability matrix
//   2 = connect/probe failure (matrix shows one or more FAIL/MISSING)
//   64 = usage error (missing/invalid --mcp-url or --workspace)

import { mkdirSync } from "node:fs";
import type { Command } from "commander";
import type { CapabilityMatrix } from "../../mcp/capabilities.js";
import { runCapabilityProbe } from "../../mcp/capabilities.js";
import { connect } from "../../mcp/client.js";
import { saveCapabilities } from "../../storage/capabilities-repo.js";
import { openDb } from "../../storage/db.js";
import { resolveDbPath, resolveWorkspaceDir } from "../../storage/paths.js";
import { EXIT_ABORTED, EXIT_OK, EXIT_USAGE } from "../exit.js";
import { resolveDataDir, resolveMcpUrl, resolveWorkspace } from "../flags.js";
import { createLogger, type Logger, type LogLevel } from "../log.js";

interface DoctorFlags {
  mcpUrl?: string;
  workspace?: string;
  dataDir?: string;
  json?: boolean;
  verbose?: boolean;
  quiet?: boolean;
}

export function registerDoctorCommand(program: Command): void {
  program
    .command("doctor")
    .description("Probe Rovo MCP capabilities (handshake, tools, max_depth) and cache results")
    .option("--mcp-url <url>", "Rovo MCP endpoint (falls back to $ROVO_MCP_URL)")
    .option("--workspace <slug>", "Bitbucket workspace slug (falls back to $ROVO_WORKSPACE)")
    .option(
      "--data-dir <path>",
      "override storage root (falls back to $BITBUCKET_REVIEW_DATA_DIR, then env-paths)",
    )
    .option("--json", "emit machine-readable JSON matrix instead of human table")
    .option("-v, --verbose", "verbose logging")
    .option("-q, --quiet", "only emit matrix / exit code")
    .action(async (opts: DoctorFlags) => {
      await runDoctor(opts);
    });
}

async function runDoctor(opts: DoctorFlags): Promise<never> {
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
  const dataDir = resolveDataDir(opts.dataDir);

  let sseWarned = false;
  let session: Awaited<ReturnType<typeof connect>>;
  try {
    session = await connect({
      url: mcp.url,
      onSseDeprecationWarning: () => {
        sseWarned = true;
        log.warn(
          "SSE transport is deprecated; EOL 2026-06-30. Ask the server admin to enable Streamable HTTP.",
        );
      },
    });
  } catch (e) {
    log.error(`connect failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(EXIT_ABORTED);
  }

  let matrix: CapabilityMatrix;
  try {
    matrix = await runCapabilityProbe(session, { workspace: ws.workspace });
  } finally {
    await session.close().catch(() => undefined);
  }
  matrix.sse_deprecation_warning_emitted = sseWarned || matrix.sse_deprecation_warning_emitted;

  // D-17: cache matrix in mcp_capabilities. Best-effort — a cache write failure doesn't change
  // the doctor's verdict, but surface the warning so operators see disk issues early.
  try {
    mkdirSync(resolveWorkspaceDir(ws.workspace, dataDir), { recursive: true });
    const db = openDb(resolveDbPath(ws.workspace, dataDir));
    try {
      saveCapabilities(db, mcp.url, matrix);
    } finally {
      db.close();
    }
  } catch (e) {
    log.warn(`could not cache capabilities: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(matrix, null, 2)}\n`);
  } else {
    printHumanMatrix(log, matrix);
  }

  const allOk =
    matrix.handshake === "OK" &&
    matrix.tools.bitbucketRepository === "OK" &&
    matrix.tools.bitbucketRepoContent === "OK" &&
    matrix.max_depth_supported === "OK" &&
    matrix.files_get_directory_listing === "OK";
  process.exit(allOk ? EXIT_OK : EXIT_ABORTED);
}

function printHumanMatrix(log: Logger, m: CapabilityMatrix): void {
  const status = (v: string): string => {
    if (v === "OK") return "OK  ";
    if (v === "MISSING" || v === "FAIL") return "FAIL";
    return "WARN";
  };

  log.info(`  ${status(m.handshake)}  handshake (transport: ${m.transport_kind})`);
  if (m.sse_deprecation_warning_emitted) {
    log.info("  WARN  SSE transport in use (deprecated; EOL 2026-06-30)");
  }
  log.info(`  ${status(m.tools.bitbucketRepository)}  tool bitbucketRepository`);
  log.info(`  ${status(m.tools.bitbucketRepoContent)}  tool bitbucketRepoContent`);
  log.info(`  ${status(m.max_depth_supported)}  max_depth parameter`);
  log.info(`  ${status(m.files_get_directory_listing)}  files.get directory listing`);
  log.info(`  ${status(m.commit_enumeration)}  commit enumeration`);
  log.info(
    `  ${status(m.head_sha_location === "UNKNOWN" ? "FAIL" : "OK")}  head_sha via ${m.head_sha_location}`,
  );

  if (m.probe_repo_used) {
    log.info(`  -- probe repo: ${m.probe_repo_used}`);
  }
  if (m.errors.length > 0) {
    log.info(`  -- probe errors:`);
    for (const e of m.errors) log.info(`     ${e}`);
  }
}
