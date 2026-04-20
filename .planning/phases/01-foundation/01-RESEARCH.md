# Phase 1: Foundation - Research

**Researched:** 2026-04-19
**Domain:** MCP client integration + SQLite persistence + CLI scaffolding (Node.js/TypeScript)
**Confidence:** HIGH (stack and patterns verified); MEDIUM on one unknown — the `max_depth` parameter exposure via the Rovo MCP `bitbucketRepoContent` tool wrapper, which is why D-16 requires a Day 1 `doctor` probe rather than a spec read.

---

## Summary

Phase 1 wires four layered pieces into a working CLI:

1. **MCP adapter** — a single module around `@modelcontextprotocol/sdk ^1.29.0` using `StreamableHTTPClientTransport` (with SSE fallback for pre-migration Rovo endpoints). Every `callTool()` routes through a `p-queue` concurrency-limited wrapper with 429-aware retry and `Retry-After` parsing.
2. **SQLite storage** — `better-sqlite3 ^12.9.0` with `journal_mode = WAL` from first connect, schema migrations driven by the `user_version` PRAGMA, and a scan-session state machine that atomically transitions `in_progress → complete` / `fetch_failed` without shadowing previous complete scans.
3. **Inventory extractor** — enriches the repo list from `bitbucketRepository` with commit recency (`active` flag from INV-02), manifest presence (INV-04), and CODEOWNERS-derived owner (INV-03). Gated by the `head_sha` cache (FOUND-08).
4. **CLI entry + doctor** — `bitbucket-review scan` and `bitbucket-review doctor`, using **`commander` ^14** for argv parsing. `doctor` probes the three Day 1 unknowns (handshake, tool enumeration, `max_depth` acceptance) and populates `mcp_capabilities`.

The biggest real risk is item (1) — `bitbucketRepoContent` does not publicly document a `max_depth` parameter [CITED: support.atlassian.com/atlassian-rovo-mcp-server supported tools]. The `doctor` subcommand must probe this live and the plan must be prepared to ship the REST fallback module (D-18) conditionally. Everything else is well-trodden: all three third-party libraries (`@modelcontextprotocol/sdk`, `better-sqlite3`, `commander`) have canonical patterns that match our needs one-to-one.

**Primary recommendation:** Build the MCP adapter against the official Streamable-HTTP-with-SSE-fallback pattern from the MCP TypeScript SDK README, gate every call through a single `p-queue` queue with a `p-retry`-style 429/backoff wrapper, and wire the `doctor` subcommand before the inventory extractor so the `max_depth` question is answered before it matters.

---

## User Constraints (from CONTEXT.md)

### Locked Decisions

**CLI Ergonomics**
- **D-01:** Subcommands are `bitbucket-review scan` (primary) and `bitbucket-review doctor` (MCP capability probe). No `query` subcommand — `sqlite3` CLI is sufficient (INV-05).
- **D-02:** Required `scan` flags: `--workspace <slug>`, `--active-days <N>` (default 90), `--force`.
- **D-03:** Additional `scan` flags: `-v`/`--verbose`, `-q`/`--quiet`, `--data-dir <path>`, `--mcp-url <url>`.
- **D-04:** Progress output is plain line-per-repo. Examples: `→ fetched 23 files (5.2 MB)`, `✓ cached (sha a3f9c2 match)`, `✗ fetch_failed: 3 retries exhausted`. No TUI.
- **D-05:** End-of-scan summary: total repos, cache hits, cache misses, 429s encountered, `fetch_failed` repos (with names), per-stage timing (satisfies OPS-02, OPS-03).
- **D-06:** Partial-scan policy — continue on individual failures, mark `fetch_failed`, exit non-zero if any repo failed.
- **D-07:** Exit codes: `0` complete, `1` completed with failed repos, `2` aborted, `64` usage error.

**Storage & Cache**
- **D-08:** Default storage uses `env-paths` (Windows: `%APPDATA%\bitbucket-review\{workspace}\`).
- **D-09:** Per-workspace SQLite DB (one DB per `--workspace` slug).
- **D-10:** Layout: `scan.db` at root; cache at `cache/{sha[0:2]}/{sha}/{path}`.
- **D-11:** Override precedence: `--data-dir` CLI > `BITBUCKET_REVIEW_DATA_DIR` env var > `env-paths` default.

**Config & Secrets**
- **D-12:** Auth entirely delegated to Rovo MCP server. CLI never handles tokens, OAuth, or keychains.
- **D-13:** MCP endpoint discovery: `--mcp-url <url>` CLI flag with `ROVO_MCP_URL` env var fallback. Required. Exit 64 if neither provided.
- **D-14:** Streamable HTTP preferred. If only SSE supported, connect anyway with a deprecation warning citing 2026-06-30 EOL.
- **D-15:** Persistent defaults via env vars only: `ROVO_WORKSPACE`, `BITBUCKET_REVIEW_ACTIVE_DAYS`, `BITBUCKET_REVIEW_DATA_DIR`. No config file.

**Pre-flight MCP Validation**
- **D-16:** `bitbucket-review doctor` runs the full probe: handshake, tool enumeration (`bitbucketRepository`, `bitbucketRepoContent`), live `max_depth` parameter probe. `--json` flag for automation.
- **D-17:** `scan` runs a lightweight capability check at startup, cached in `mcp_capabilities` SQLite table keyed by MCP server URL. Abort with actionable error if any assumption fails.
- **D-18:** REST fallback NOT built speculatively. Only if `doctor` reports `max_depth` unsupported → add `src/mcp/rest-fallback.ts` then.

### Claude's Discretion
- Exact log format (colorization, symbols, timestamp placement) — plain, terminal-friendly, avoid ANSI where it obscures.
- Retry/backoff parameters for rate-limit adapter (max attempts, base delay, jitter distribution) — conservative defaults (e.g., 3 attempts, 1s base, full jitter up to `Retry-After`).
- Exact `scan_meta` SQLite columns — planner decides fields to satisfy OPS-02/OPS-03.
- Migration file format and directory layout under `src/storage/migrations/`.
- Naming of internal TypeScript types (`RepoRecord`, `EnrichedRepo`, etc.) — follow ARCHITECTURE.md as starting point.
- Owner detection tie-break logic when CODEOWNERS lists multiple owners for the same path.
- Whether to use `p-queue` specifically or an equivalent — functional requirement is concurrency-limited MCP calls.

### Deferred Ideas (OUT OF SCOPE)
- `bitbucket-review query` subcommand (SQLite is directly queryable via `sqlite3` CLI — INV-05).
- Config file for persistent defaults beyond env vars.
- System keychain integration for the Atlassian API token (auth delegated to Rovo MCP server).
- Prebuilt REST fallback for tree enumeration (built only if `doctor` proves `max_depth` unsupported — D-18).
- Multi-workspace "merged view" or cross-workspace queries.
- Interactive TUI progress bar.
- `--only <repo>` or `--exclude <repo>` scope filters.
- Scan history retention / pruning flags.
- `fetch_failed` automatic retry on next `scan` without `--force`.

---

## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| FOUND-01 | Connect to configured Rovo MCP server, authenticate with API token | §MCP Client Patterns — auth fully delegated (D-12), connection via `StreamableHTTPClientTransport` |
| FOUND-02 | List all repositories in a workspace via Rovo MCP | §Rovo MCP Tool Surface — `bitbucketRepository` action=`list` |
| FOUND-03 | Rate-limit aware fetch — detect 429, read `Retry-After`, retry with jitter, never silently skip | §Rate-Limit Retry Layer — `p-queue` + `p-retry`-style wrapper; error tagging in `fetch_failed` state |
| FOUND-04 | All Rovo MCP calls route through a single adapter module | §Directory Layout — `src/mcp/client.ts` is the sole `@modelcontextprotocol/sdk` import site (enforced by lint rule) |
| FOUND-05 | File contents cached on disk keyed by `{commit_sha}:{path}` | §Cache Layer — `cache/{sha[0:2]}/{sha}/{path}` atomic temp-then-rename writes |
| FOUND-06 | SQLite with WAL mode; versioned schema | §SQLite Setup — `journal_mode = WAL` + `user_version` PRAGMA migration pattern |
| FOUND-07 | Scan marked `complete` only after all stages finish; crashed scan leaves `in_progress` without shadowing | §Scan Session State Machine — atomic status transitions; "latest complete" view |
| FOUND-08 | SHA-cache gate — skip extractors if `head_sha` matches | §SHA Cache Gate — `repos.head_sha` comparison before per-repo work |
| FOUND-09 | CLI supports `--workspace`, `--active-days` (default 90), `--force` | §CLI Parser Choice — `commander` v14 |
| INV-01 | Capture name, URL, languages, file count, last-commit date, `head_sha` | §Inventory Fields — available from `bitbucketRepository.get` + `bitbucketRepoContent` file listing |
| INV-02 | Mark repo `active` if commit within `--active-days` (default 90) | §Active Flag Computation — UTC comparison against `last_commit_at` |
| INV-03 | Parse CODEOWNERS for owner field; fallback to most-frequent committer | §CODEOWNERS Parsing — Bitbucket Cloud uses `.bitbucket/CODEOWNERS` (NOT root or `.github/`); `codeowners-utils` npm |
| INV-04 | Detect manifest files per language | §Manifest Detection — one `bitbucketRepoContent.files.get` tree call per repo at `head_sha` |
| INV-05 | Queryable directly from SQLite after a scan | §SQLite Setup — plain WAL SQLite file opens with stock `sqlite3` CLI |
| OPS-01 | Manual CLI invocation (no scheduler/daemon/webhook) | §CLI Entry Point |
| OPS-02 | Human-readable scan log — repos processed, cache hits, per-stage timing | §Scan Summary — D-05 contract |
| OPS-03 | Cache-hit/miss summary at scan start and in report header | §Scan Summary — captured in `scan_meta` columns |

---

## Project Constraints (from CLAUDE.md)

Directives extracted from `./CLAUDE.md` that bind the plan:

- **Node.js 22 LTS + TypeScript 5.8.x** required (runtime locked; MCP SDK requires Node >=18). [VERIFIED: local `node --version` returned v22.17.1]
- **`@modelcontextprotocol/sdk ^1.29.0`** is the sole path to MCP. [VERIFIED: npm view 2026-03-30]
- **`better-sqlite3 ^12.9.0`** for persistence; node:sqlite is experimental and not permitted. [VERIFIED: npm view 2026]
- **Bitbucket Cloud only.** Data Center support is out of scope.
- **Local files only.** JSON + SQLite. No server, daemon, or external DB.
- **GSD workflow enforced.** No direct edits outside a GSD command. Plan tasks must be executed via `/gsd-execute-phase`.
- **Windows 11 target.** Paths and shell commands must be Windows-friendly (use `bash`-for-Windows conventions — forward slashes, `/dev/null` → works under Git Bash; avoid Unix-only `sqlite3` assumptions for developer workflows).
- **Vitest ^3.x per CLAUDE.md §Technology Stack (binding constraint)** + **Biome ^2** (not Jest/ESLint/Prettier). CLAUDE.md is the user's explicit lock on Vitest v3 — do not upgrade to v4 without an explicit CLAUDE.md revision.
- **Layering rule:** `src/mcp/client.ts` is the sole import site of `@modelcontextprotocol/sdk`; `src/storage/db.ts` is the sole import site of `better-sqlite3`. Plan tasks must enforce this.

---

## Standard Stack

### Core

| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| `@modelcontextprotocol/sdk` | ^1.29.0 | MCP client to Rovo server | Only official TS SDK; protocol-compliant. [VERIFIED: npm view 2026-03-30T16:50Z] |
| `better-sqlite3` | ^12.9.0 | SQLite persistence | Synchronous, fastest Node SQLite, no experimental flags. [VERIFIED: npm view] |
| `p-queue` | ^9.1.2 | Concurrency-limited task queue | Canonical sindresorhus queue; paired with the 429 retry layer for MCP calls. [VERIFIED: npm view] |
| `env-paths` | ^4.0.0 | Cross-platform user-data directory resolution | Canonical sindresorhus utility; Windows returns `%APPDATA%\{name}\Data`. [VERIFIED: npm view] |
| `commander` | ^14.0.3 | CLI argument parsing | Declarative subcommand API matches D-01 (scan / doctor); mature, stable, TS types first-class. [VERIFIED: npm view] |
| `codeowners-utils` | ^1.0.2 | CODEOWNERS parser with last-match-wins precedence | Returns entries in reverse order for cheap last-match lookup. [CITED: npmjs.com/package/codeowners-utils] |
| TypeScript | ^5.8.x | Language | Matches CLAUDE.md stack lock. [ASSUMED pin to 5.8; CLAUDE.md says 5.8.x] |
| `@types/better-sqlite3` | ^7.6.13 | Type definitions for better-sqlite3 | Latest published. [VERIFIED: npm view] |
| `@types/node` | matches Node 22 | Node type defs | Standard |

### Supporting

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| `p-retry` | latest | Error-filtered retry with exponential backoff | Wrapping MCP `callTool()` to retry only 429/503/timeout — never 401/404. Alternative: inline retry inside the adapter (simpler, no dep). |
| `vitest` | ^3.0.0 | Unit tests | Matches CLAUDE.md §Technology Stack (binding constraint — v3 is the locked choice; do not upgrade to v4). |
| `@biomejs/biome` | ^2.4.12 | Lint + format | Matches CLAUDE.md. Biome config file is `biome.json`. [VERIFIED: npm view] |

### Alternatives Considered

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| `commander` | `yargs` | yargs has richer validation/middleware but `commander`'s declarative subcommand model maps 1:1 onto D-01 (scan/doctor) with zero boilerplate. |
| `commander` | `util.parseArgs` (Node core) | Zero deps, but lacks subcommand support out of the box and help-text formatting is manual. Not worth the bespoke code for a two-subcommand CLI. [CITED: simonplend.com — "parseArgs isn't intended to replace more fully featured libraries"] |
| `p-queue` + `p-retry` | Inline adapter with `Promise.all` + hand-rolled retry | Works but D-17's "lightweight capability check" and FOUND-03's "never silently skip" are easier to get right using tested primitives. |
| `codeowners-utils` | Hand-rolled glob matcher | Last-match-wins precedence, `**` glob semantics, comment-stripping, and line-continuation edge cases all need handling. Not worth hand-rolling. |
| `env-paths` | Direct `process.platform` switch on `%APPDATA%` / `~/.local/share` | env-paths is 40 lines but covers all five platforms (including edge cases like XDG_DATA_HOME). Matches D-08 verbatim. |

### Installation

```bash
npm install @modelcontextprotocol/sdk better-sqlite3 p-queue p-retry env-paths commander codeowners-utils
npm install -D typescript vitest @biomejs/biome @types/better-sqlite3 @types/node tsx
```

`tsx` is included for dev-time CLI execution (`tsx bin/bitbucket-review.ts scan --workspace foo`) — avoids needing a build step during development. Production build: `tsc` → `dist/bin/bitbucket-review.js`, shebang line, `chmod +x`.

---

## Architecture Patterns

### Recommended Project Structure

```
bitbucket-review/
├── bin/
│   └── bitbucket-review.ts            # CLI entry — wires commander subcommands
├── src/
│   ├── cli/
│   │   ├── scan.ts                    # Scan subcommand handler
│   │   ├── doctor.ts                  # Doctor subcommand handler
│   │   ├── flags.ts                   # Shared flag parsing + env var resolution
│   │   └── output.ts                  # Plain line-per-repo formatter (D-04)
│   ├── mcp/
│   │   ├── client.ts                  # SOLE @modelcontextprotocol/sdk import site (FOUND-04)
│   │   ├── transport.ts               # Streamable HTTP + SSE fallback + deprecation warning
│   │   ├── rate-limit.ts              # p-queue + retry wrapper (FOUND-03)
│   │   ├── capabilities.ts            # max_depth probe + mcp_capabilities cache (D-16/D-17)
│   │   └── types.ts                   # RepoRecord, FileContent, CommitRecord, BranchRecord, etc.
│   ├── storage/
│   │   ├── db.ts                      # SOLE better-sqlite3 import site; opens DB with WAL + migrations
│   │   ├── migrations/
│   │   │   ├── 001-initial.sql        # repos, scans, scan_meta, mcp_capabilities, schema_version row
│   │   │   ├── 002-...                # future
│   │   │   └── index.ts               # migration runner keyed on user_version PRAGMA
│   │   ├── repos.ts                   # Repo gateway (insert/get/list by scan_id)
│   │   ├── scans.ts                   # Scan session state machine
│   │   ├── cache.ts                   # File-content cache (fs writes under cache/{sha[0:2]}/{sha}/{path})
│   │   └── paths.ts                   # env-paths + --data-dir / $BITBUCKET_REVIEW_DATA_DIR resolution
│   ├── extractors/
│   │   ├── inventory.ts               # Orchestrates per-repo enrichment
│   │   ├── active.ts                  # INV-02 active-flag computation
│   │   ├── codeowners.ts              # INV-03 CODEOWNERS parse + most-frequent-committer fallback
│   │   ├── manifests.ts               # INV-04 manifest presence detection
│   │   └── languages.ts               # Primary-language heuristic (extension counts)
│   └── util/
│       └── sha.ts                     # 2-char shard helpers, path joiners
├── tests/
│   ├── mcp/
│   │   ├── client.test.ts             # In-process MCP server fixture → client round-trip
│   │   └── rate-limit.test.ts         # Synthetic 429 → Retry-After behavior
│   ├── storage/
│   │   ├── migrations.test.ts         # user_version bumps correctly
│   │   └── scans.test.ts              # status transitions; crash-simulation via aborted transaction
│   └── fixtures/
│       └── codeowners/                # Parse test cases
├── package.json
├── tsconfig.json
├── biome.json
└── .gitignore
```

### Pattern 1: MCP Client Adapter (FOUND-04)

**What:** Single module owning the SDK. Every public method returns plain TypeScript objects — extractors never see `callTool` result envelopes, 429s, or SDK types.

**When to use:** Every Rovo MCP interaction. No exceptions.

**Example:**
```typescript
// src/mcp/client.ts
// Source: https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/client.md (CITED)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";

export interface McpClientOptions {
  url: string;
  onSseDeprecationWarning?: () => void;
}

export async function connect(opts: McpClientOptions) {
  const baseUrl = new URL(opts.url);
  const client = new Client({ name: "bitbucket-review", version: "0.1.0" });

  try {
    const transport = new StreamableHTTPClientTransport(baseUrl);
    await client.connect(transport);
    return { client, transport, transportKind: "streamable-http" as const };
  } catch {
    // D-14: fall back to SSE, emit deprecation warning
    opts.onSseDeprecationWarning?.();
    const transport = new SSEClientTransport(baseUrl);
    await client.connect(transport);
    return { client, transport, transportKind: "sse" as const };
  }
}
```

**Note the exact import subpaths** — `@modelcontextprotocol/sdk/client/index.js` and `@modelcontextprotocol/sdk/client/streamableHttp.js`. These are deep imports into the SDK's subpath exports; the package's top-level index does not re-export them. [CITED: github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/client.md]

### Pattern 2: Rate-Limit Retry Wrapper (FOUND-03)

**What:** A `p-queue` instance with `concurrency: 5` wrapping every `callTool` invocation. On 429, read `Retry-After` header (from `error.data` if present — SDK wraps HTTP errors), sleep base-delay × 2^attempt + full-jitter, retry up to 3 times.

**When to use:** Every adapter method that hits MCP.

**Example:**
```typescript
// src/mcp/rate-limit.ts
import PQueue from "p-queue";

const queue = new PQueue({ concurrency: 5 });

export async function callToolWithRetry<T>(
  fn: () => Promise<T>,
  { maxAttempts = 3, baseDelayMs = 1000 } = {},
): Promise<T> {
  return queue.add(async () => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (err) {
        const retryable = is429(err) || is503(err) || isTimeout(err);
        if (!retryable || attempt === maxAttempts - 1) throw err;

        const retryAfterMs = parseRetryAfter(err) ??
          (baseDelayMs * 2 ** attempt);
        const jittered = Math.random() * retryAfterMs;
        await new Promise((r) => setTimeout(r, retryAfterMs + jittered));
      }
    }
    throw new Error("unreachable");
  }) as Promise<T>;
}
```

**Critical:** Never retry on 401 (auth expiry — fail loudly, H7) or 404. Only 429/503/network errors. [CITED: dev.to/young_gao Retry Patterns 2026]

### Pattern 3: SQLite with WAL + user_version Migrations

**What:** Open DB, set pragmas, run migrations in a single transaction using `user_version`.

**When to use:** Every `new Database()` call — storage is a single module, so this runs once per process.

**Example:**
```typescript
// src/storage/db.ts
// Source: https://sqlite.org/pragma.html#pragma_user_version (CITED)
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export function openDb(path: string): Database.Database {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");    // persistent once set
  db.pragma("synchronous = NORMAL");   // safe w/ WAL, faster than FULL
  db.pragma("foreign_keys = ON");
  runMigrations(db);
  return db;
}

function runMigrations(db: Database.Database) {
  const current = db.pragma("user_version", { simple: true }) as number;
  const migrationDir = join(__dirname, "migrations");
  const files = readdirSync(migrationDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();  // "001-initial.sql" < "002-..."

  db.transaction(() => {
    for (const file of files) {
      const version = parseInt(file.slice(0, 3), 10);
      if (version <= current) continue;
      db.exec(readFileSync(join(migrationDir, file), "utf8"));
      db.pragma(`user_version = ${version}`);
    }
  })();
}
```

**Why `user_version` not a `schema_version` table:** Single-integer PRAGMA, atomic with the migration transaction, zero extra table writes. Standard SQLite pattern. [CITED: sqlite.org/pragma.html]

**Why WAL from first open:** (1) readers never block writers — sqlite3 CLI query from user during long scan just works; (2) crash-safety is strongest; (3) persistent — setting survives across connections once committed. [CITED: sqlite.org/wal.html]

### Pattern 4: Scan Session State Machine (FOUND-07)

**What:** Every scan is a row in `scans` with `status` ∈ {`in_progress`, `complete`, `fetch_failed_partial`}. Multiple rows are allowed. The "current complete" view selects the latest `complete`. An `in_progress` row on restart is orphaned data, not read by consumers.

**Schema (Migration 001):**
```sql
CREATE TABLE scans (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace           TEXT NOT NULL,
  started_at          TEXT NOT NULL,          -- ISO 8601 UTC
  finished_at         TEXT,                   -- NULL while in_progress
  status              TEXT NOT NULL DEFAULT 'in_progress',
                                              --  'in_progress' | 'complete' | 'fetch_failed_partial'
  active_days         INTEGER NOT NULL,
  mcp_url             TEXT NOT NULL,
  transport_kind      TEXT,                   -- 'streamable-http' | 'sse'
  repo_count_expected INTEGER,
  repo_count_ok       INTEGER DEFAULT 0,
  repo_count_failed   INTEGER DEFAULT 0,
  repo_count_cached   INTEGER DEFAULT 0,
  rate_limit_429s     INTEGER DEFAULT 0,
  error_summary       TEXT,                   -- NULL if clean
  CHECK (status IN ('in_progress','complete','fetch_failed_partial'))
);

CREATE INDEX idx_scans_status_started ON scans(status, started_at DESC);

-- Convenience view (D-05 summary queries read this)
CREATE VIEW latest_complete_scan AS
  SELECT * FROM scans WHERE status = 'complete'
  ORDER BY started_at DESC LIMIT 1;
```

**State transitions:**
- `scan` starts → INSERT row with `status='in_progress'`, return `scan_id`.
- Each repo processed → UPDATE `scans SET repo_count_ok/failed/cached = ...` inside a transaction per repo.
- Scan ends cleanly:
  - If `repo_count_failed == 0` → `UPDATE scans SET status='complete', finished_at=now()`.
  - If `repo_count_failed > 0` → `UPDATE scans SET status='fetch_failed_partial', finished_at=now()`.
- Process killed → the `in_progress` row survives (WAL crash-safety); next `scan` invocation sees it, does NOT resume from it (scope-creep per deferred ideas), starts a fresh session. Old `in_progress` rows are left in place (no auto-cleanup — keeps forensic value for debugging; add `--prune-scans` in a later phase).

**Why this design over staging tables or separate DB files:** D-09's per-workspace DB + single `scan.db` file is simpler than swapping files; the "latest complete" view hides in_progress rows from read queries; and the INV-05 promise of "queryable directly via sqlite3 CLI" is met because the SQL is obvious, not hidden behind staging machinery.

### Pattern 5: SHA Cache Gate (FOUND-08)

**What:** Before doing any per-repo work, compare `head_sha` from the fresh `bitbucketRepository` response against the cached value in `repos.head_sha` for the most recent completed scan.

**Open research question:** `head_sha` source — the `bitbucketRepository.list` / `.get` action likely returns the default-branch head SHA in the repo metadata, but this is [ASSUMED] from Bitbucket REST conventions. If it doesn't, the flow adds one `bitbucketRepoContent.branch.get` call per repo to fetch head. Verify at Day 1 probe — add to `doctor` checklist.

**Example:**
```typescript
// src/extractors/inventory.ts (sketch)
const prev = db.prepare(`
  SELECT head_sha FROM repos
  WHERE scan_id = (SELECT id FROM latest_complete_scan)
    AND slug = ?
`).get(repo.slug) as { head_sha: string } | undefined;

if (!force && prev?.head_sha === repo.head_sha) {
  // cache hit — copy prev row forward, log D-04 line
  log(`✓ cached (sha ${repo.head_sha.slice(0,6)} match) ${repo.slug}`);
  copyRepoForwardToCurrentScan(db, prev, currentScanId);
  return;
}
// else: fetch, parse, write
```

### Pattern 6: Atomic File-Content Cache Writes (D-10)

**What:** Write to `cache/{sha[0:2]}/{sha}/{path}.tmp-{pid}`, `fsync`, then `rename` to `cache/{sha[0:2]}/{sha}/{path}`. Rename on the same filesystem is atomic on both Windows (NTFS) and POSIX. This is cheaper than a SQLite BLOB and keeps cache contents introspectable with `ls`.

**Why not SQLite BLOB:** At 200 repos × ~20 files × up to a few MB each, BLOB storage bloats the scan.db file, costs memory during query, and prevents `rg` / `cat` / `diff` against cached files during debugging. Filesystem cache is strictly simpler at this scale.

**Cache path sharding** (D-10): `cache/{sha[0:2]}/{sha}/{path}` — the 2-char shard keeps any single directory under ~256 entries × ~1 cache hit per repo × 200 repos = still small. The inner `{sha}/{path}` preserves the repo file structure for readable browsing.

### Anti-Patterns to Avoid

- **Letting extractors import `@modelcontextprotocol/sdk` directly.** Breaks FOUND-04. Enforce via Biome `noRestrictedImports` rule targeting everything outside `src/mcp/`.
- **Letting extractors import `better-sqlite3` directly.** Same rationale — keeps the migration layer, prepared-statement caching, and transaction wrapping in one place.
- **Using `AUTOINCREMENT` everywhere.** SQLite `INTEGER PRIMARY KEY` is already an auto-incrementing rowid alias and is faster. Only use `AUTOINCREMENT` when you specifically need monotonic, never-reused IDs (unnecessary here).
- **Writing DB rows outside a transaction during a per-repo loop.** Each repo's enrichment writes should be wrapped in `db.transaction(() => { ... })()` — crash-safety plus ~50x throughput. [CITED: dev.to/lovestaco better-sqlite3]
- **Treating 401 as "empty result."** Pitfall H7 — 401 must abort the scan with a clear error, not yield an empty `listRepos()`. The adapter must convert 401 into a typed `AuthExpiredError`.
- **Embedding logic in the `scans` table read path.** Consumers read from `latest_complete_scan` view; the view is the contract. Don't filter `WHERE status='complete'` ad-hoc from callers.

---

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| MCP client transport | Custom HTTP+JSON-RPC client | `@modelcontextprotocol/sdk` Client + StreamableHTTPClientTransport | Protocol handshake, capability negotiation, SSE parsing, message framing are all already correct and versioned. |
| SQLite binding | `node:sqlite` | `better-sqlite3` | node:sqlite is experimental in Node 22; requires `--experimental-sqlite` flag; no production reliability guarantee. [CITED: CLAUDE.md + better-sqlite3 GitHub] |
| CLI argv parsing | `process.argv.slice(2)` split | `commander` | Subcommand routing, `--flag=value` vs `--flag value`, negated booleans, coercion, and help text. Easy to get wrong for zero benefit. |
| User-data directory resolution | `process.env.APPDATA \|\| process.env.HOME + '.local/share'` | `env-paths` | Handles XDG overrides on Linux, sandboxed macOS paths, Windows app data conventions. 40 LOC of edge cases. |
| Schema migrations | One-off "if not exists" DDL | `user_version` PRAGMA with numbered SQL files | Ordered, atomic, trivial to test. [CITED: sqlite.org/pragma.html] |
| CODEOWNERS parser | Line-by-line splits + custom glob | `codeowners-utils` (or `@gitlab/codeowners`) | Last-match-wins, `!` negation, `\` escapes, comment handling, line continuations — all subtleties you'd rediscover. |
| Retry+backoff with jitter | Inline for-loop + `setTimeout` | `p-retry` OR a 20-line wrapper around `p-queue` | `Retry-After` parsing, only-retry-on-429/503 filtering, abort on 401, full-jitter vs decorrelated-jitter distinctions. |
| Concurrency limit | `Promise.all(chunk(arr, 5).map(...))` | `p-queue` | Proper queue semantics (pause, drain, reject-on-error), works with stream of tasks not just static batches. |
| Glob matching for manifest paths | Hand-rolled regex | `picomatch` or checking explicit filenames | For INV-04 we only need **filename equality** at known paths (no globs needed). Don't pull a glob lib if we're just checking `package.json`, `pyproject.toml`, etc. |

**Key insight:** The phase has exactly one interesting hand-rolled piece — the scan-session state machine — and even that is mostly SQL. Everything else has a canonical library; fighting that would waste the week.

---

## Runtime State Inventory

This is a **greenfield phase**; no rename/refactor. However, the phase does create persistent state on-disk that subsequent phases will depend on:

| Category | Items Created by Phase 1 | Action in Later Phases |
|----------|-------------------------|------------------------|
| Stored data | `%APPDATA%\bitbucket-review\{workspace}\scan.db` SQLite file | Phase 2 extends schema via migrations (002+); never recreate |
| Stored data | `%APPDATA%\bitbucket-review\{workspace}\cache\{sha[0:2]}\{sha}\{path}` file cache | Phase 2+3 extractors consume cached file content; Phase 2 never re-fetches |
| Live service config | None (auth delegated to Rovo MCP server — D-12) | N/A |
| OS-registered state | None (no scheduled tasks, no pm2, no services — OPS-01 forbids) | N/A |
| Secrets / env vars | `ROVO_MCP_URL`, `BITBUCKET_REVIEW_DATA_DIR`, `ROVO_WORKSPACE`, `BITBUCKET_REVIEW_ACTIVE_DAYS` — documented, read-only | Phase 2+3 may add more; keep prefix `BITBUCKET_REVIEW_*` consistent |
| Build artifacts | `dist/` output from `tsc`; `bin/bitbucket-review.js` with shebang (post-build) | None — dev uses `tsx`, users get npm-installed binary |

**Nothing found in "live service config" / "OS-registered state":** Verified — the tool runs manually (OPS-01), has no daemon, no CI hook. Authentication state is entirely owned by the Rovo MCP server process (external).

---

## Common Pitfalls

### Pitfall 1: `bitbucketRepoContent` does not accept `max_depth`

**What goes wrong:** The Atlassian "supported tools" page for Rovo MCP documents `bitbucketRepoContent` with actions `branch.get / branch.create / commit.create / commit.get / files.get` and a `ref` parameter — but does NOT document any `max_depth` / `depth` / `recursive` parameter [CITED: support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/]. The underlying Bitbucket REST API `/2.0/repositories/{workspace}/{repo}/src/{commit}/{path}` DOES accept `max_depth` [CITED: developer.atlassian.com/cloud/bitbucket/rest/api-group-source/], but it's unknown whether the MCP tool wrapper passes this through.

**Why it happens:** MCP tool wrappers present a curated parameter surface; they often omit pagination/depth knobs.

**How to avoid:** D-16 — `doctor` must include a LIVE probe: pick the smallest repo in the workspace, call `bitbucketRepoContent` action=`files.get` with a `max_depth=3` argument, and inspect the response for either (a) depth-2 file entries (supported), (b) a parameter-ignored shallow response, or (c) an "unknown parameter" error. Record in `mcp_capabilities.max_depth_supported BOOLEAN`.

**Warning signs:** Every repo in a workspace that you know is a monorepo returns zero manifest files; `files.get` responses look identical regardless of `max_depth` value.

**Contingency (D-18):** If unsupported, add `src/mcp/rest-fallback.ts` that issues direct Bitbucket Cloud REST calls for tree enumeration. Auth becomes a problem here because the CLI does not own tokens (D-12). The only sane path: if MCP doesn't support `max_depth`, iterate directory-by-directory via `bitbucketRepoContent` BFS instead of switching auth domains. Budget: ~5 calls per repo per depth level. At `max_depth=3` and a 200-repo workspace this inflates to ~15,000 calls — still within the 60,000/hr authenticated git-ops budget but close to the 10,000/hr repo-data ceiling [CITED: support.atlassian.com/bitbucket-cloud/docs/api-request-limits/]. The rate-limit layer absorbs this.

### Pitfall 2: 429s with no `Retry-After` header

**What goes wrong:** Atlassian's rate-limit page does not confirm whether Bitbucket Cloud 429 responses always carry `Retry-After` [CITED: support.atlassian.com/bitbucket-cloud/docs/api-request-limits/]. Community guidance says "usually yes" but planning for it is prudent.

**How to avoid:** When `Retry-After` missing, fall back to exponential backoff with full jitter: `delay = random(0, baseDelay * 2^attempt)` up to 3 attempts. Cap each delay at 60 seconds.

**Warning signs:** Entire scan stalls for minutes on a single 429 because we're sleeping forever.

### Pitfall 3: WAL mode on a network filesystem

**What goes wrong:** WAL mode requires the filesystem to support shared memory (memory-mapped files). Windows SMB shares, NFS, and some Docker volume mounts silently misbehave.

**How to avoid:** The default `env-paths` location (`%APPDATA%` on Windows) is local NTFS, which is fine. If a user sets `--data-dir` to a share or mapped drive, the `doctor` subcommand should warn. Minimum-effort detection: on DB open, write and read back a WAL file, catch any `SQLITE_IOERR` and advise. [CITED: sqlite.org/wal.html — "WAL does not work over network filesystems"]

**Warning signs:** `SQLITE_IOERR` on open; `SQLITE_BUSY` under normal concurrency.

### Pitfall 4: CODEOWNERS parser expects `.bitbucket/CODEOWNERS`, not `.github/` or root

**What goes wrong:** Bitbucket Cloud's official location for CODEOWNERS is `.bitbucket/CODEOWNERS` [CITED: support.atlassian.com/bitbucket-cloud/docs/set-up-and-use-code-owners/], NOT the GitHub convention of `.github/CODEOWNERS` or root-level `CODEOWNERS`. Parsers like `@gitlab/codeowners` and `codeowners-utils` don't care about location (they parse any file handed to them) — but the inventory extractor must look in the right place first.

**How to avoid:** Probe in order: `.bitbucket/CODEOWNERS`, `CODEOWNERS` (root), `docs/CODEOWNERS`, `.github/CODEOWNERS`. Use the first one found. Document the order in a code comment.

**Warning signs:** Every repo falls back to "most frequent committer" owner; INV-03's CODEOWNERS branch never exercised.

### Pitfall 5: Streamable-HTTP-with-SSE-fallback try/catch masks genuine connection errors

**What goes wrong:** The canonical fallback pattern is `try { streamable } catch { sse }` — but this also swallows auth errors, network-unreachable, and TLS errors, reporting them as SSE-connect failures.

**How to avoid:** Inspect the caught error. Only fall through to SSE on `ProtocolError` with code `-32601` (method not found) or transport-layer 404 from `/mcp` endpoint. Re-throw everything else (especially 401/403). [CITED: github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/client.md error shapes]

**Warning signs:** `doctor` reports "transport: SSE" on a server that actually supports Streamable HTTP but has an expired token.

### Pitfall 6: Timezone mismatch in `active` flag computation (INV-02)

**What goes wrong:** `last_commit_at` comes from Bitbucket as an ISO 8601 timestamp with UTC offset. Computing "active" using `new Date()` in local time introduces day-boundary errors — a commit at 2 AM local on day N appears active for users in UTC-5 but stale for users in UTC+10.

**How to avoid:** Do all comparisons in UTC. `const cutoff = Date.now() - activeDays * 86400_000; const isActive = Date.parse(lastCommitAt) >= cutoff;`. Store `last_commit_at` as the raw ISO string; compute `is_active` at scan time and store the boolean.

### Pitfall 7: `commander` subcommands silently swap when `scan` flags look like a subcommand

**What goes wrong:** `commander` with `--workspace=scan` or similar edge cases can route to the wrong subcommand if subcommand detection isn't strict.

**How to avoid:** Use `program.command('scan', { isDefault: false })` and `program.command('doctor')` explicitly. Call `program.parse(process.argv)` only — don't rely on implicit default subcommands. Test: `bitbucket-review` with no args must print help, exit 64.

### Pitfall 8: Stale `in_progress` rows accumulating forever

**What goes wrong:** Every crashed scan adds an `in_progress` row. Over months, the `scans` table grows.

**How to avoid (Phase 1):** Acceptable. Phase 1 does not include pruning (explicitly deferred). Rows are small (~200 bytes each); 1000 crashed scans is 200 KB. Defer `--prune-scans` to Phase 2+.

---

## Code Examples

### List Repos via MCP Adapter

```typescript
// src/mcp/client.ts (continued)
// Source: github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/client.md (CITED)
import type { RepoRecord } from "./types.js";
import { callToolWithRetry } from "./rate-limit.js";

export async function listRepos(
  client: Client,
  workspace: string,
): Promise<RepoRecord[]> {
  const allRepos: RepoRecord[] = [];
  let cursor: string | undefined;

  do {
    const result = await callToolWithRetry(() =>
      client.callTool({
        name: "bitbucketRepository",
        arguments: { action: "list", workspace, cursor },
      })
    );
    if (result.isError) throw new McpToolError("bitbucketRepository.list", result);
    // ... parse result.content (typed MCP content items); extract repos + nextCursor
    const { repos, nextCursor } = parseRepoListResult(result);
    allRepos.push(...repos);
    cursor = nextCursor;
  } while (cursor);

  return allRepos;
}
```

### Paginated Tool Enumeration (for doctor)

```typescript
// Source: github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/client.md (CITED)
const allTools: Tool[] = [];
let toolCursor: string | undefined;
do {
  const { tools, nextCursor } = await client.listTools({ cursor: toolCursor });
  allTools.push(...tools);
  toolCursor = nextCursor;
} while (toolCursor);

// D-16: assert presence of required tools
const names = new Set(allTools.map((t) => t.name));
const required = ["bitbucketRepository", "bitbucketRepoContent"];
const missing = required.filter((n) => !names.has(n));
```

### Error-Shape Handling

```typescript
// Source: github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/client.md (CITED)
try {
  const result = await client.callTool({ name: "bitbucketRepository", arguments: { action: "list" } });
  if (result.isError) {
    // Tool-level error — often validation or "not authorized for this workspace"
    throw new McpToolError("bitbucketRepository.list", result);
  }
} catch (err) {
  if (err instanceof ProtocolError) {
    // -32601 = Method not found; -32602 = Invalid params
    // 401/403 surface here too, depending on server
  } else if (err instanceof SdkError) {
    // REQUEST_TIMEOUT, CONNECTION_CLOSED, CAPABILITY_NOT_SUPPORTED
  }
  throw err;
}
```

### Scan Session Bootstrapping

```typescript
// src/storage/scans.ts
export function startScan(db: Database.Database, meta: {
  workspace: string;
  activeDays: number;
  mcpUrl: string;
  transportKind: "streamable-http" | "sse";
}): number {
  const res = db.prepare(`
    INSERT INTO scans (workspace, started_at, status, active_days, mcp_url, transport_kind)
    VALUES (?, ?, 'in_progress', ?, ?, ?)
  `).run(meta.workspace, new Date().toISOString(), meta.activeDays, meta.mcpUrl, meta.transportKind);
  return res.lastInsertRowid as number;
}

export function completeScan(db: Database.Database, scanId: number, stats: {
  okCount: number; failedCount: number; cachedCount: number; rate429s: number;
}) {
  const status = stats.failedCount > 0 ? "fetch_failed_partial" : "complete";
  db.prepare(`
    UPDATE scans
    SET status = ?, finished_at = ?, repo_count_ok = ?, repo_count_failed = ?,
        repo_count_cached = ?, rate_limit_429s = ?
    WHERE id = ?
  `).run(status, new Date().toISOString(), stats.okCount, stats.failedCount,
         stats.cachedCount, stats.rate429s, scanId);
}
```

### Testing the MCP Adapter (in-process server fixture)

```typescript
// tests/mcp/client.test.ts — sketch
// Source: mcpcat.io/guides/writing-unit-tests-mcp-servers (CITED)
import { describe, it, expect } from "vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";

describe("MCP adapter", () => {
  it("lists repos via bitbucketRepository tool", async () => {
    const server = new Server({ name: "fake-rovo", version: "0.0.1" }, {
      capabilities: { tools: {} }
    });
    server.setRequestHandler(/* tools/call */, async (req) => {
      if (req.params.name === "bitbucketRepository") {
        return { content: [{ type: "text", text: JSON.stringify({ repos: [...] }) }] };
      }
      throw new Error("unknown tool");
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0.0.1" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const repos = await listRepos(client, "acme");
    expect(repos).toHaveLength(N);
  });
});
```

**Why InMemoryTransport over nock/msw:** The MCP SDK ships an `InMemoryTransport` designed for exactly this; it gives a protocol-exact fixture with zero network. This is the officially recommended pattern. [CITED: mcpcat.io/guides/writing-unit-tests-mcp-servers]

---

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| MCP HTTP+SSE transport (`SSEClientTransport` only) | Streamable HTTP (`StreamableHTTPClientTransport`) with SSE fallback for legacy | MCP spec 2025; SSE EOL 2026-06-30 for Atlassian | Must connect Streamable HTTP first, fall back to SSE only when server forces it. [CITED: Atlassian Rovo transport deprecation] |
| `schema_version` table row | `PRAGMA user_version` | SQLite 3.2+ (long-established) | One integer, atomic with migration transaction, standard pattern. [CITED: sqlite.org/pragma.html] |
| `node:sqlite` (if present) | `better-sqlite3` | Node 22 ships `node:sqlite` as experimental requiring flag | Still not stable in Node 22; re-evaluate in Node 24+. [CITED: CLAUDE.md + better-sqlite3 GitHub issue] |
| `yargs` or `commander` pre-v12 | `commander` ^14 with TypeScript-first types | commander 14 (2025) | Clean declarative subcommand API, first-class TS types. [CITED: npm view commander] |
| Ad-hoc retry loops | `p-queue` for concurrency + inline/`p-retry` for backoff | Long-standing (p-queue ^9) | Error-type filtering (don't retry 401), Retry-After parsing, full-jitter. [CITED: dev.to/young_gao 2026] |

**Deprecated/outdated:**
- MCP HTTP+SSE transport — use Streamable HTTP. [CITED: Atlassian Rovo transport deprecation page]
- Jest (historically) — project uses Vitest per CLAUDE.md.
- ESLint + Prettier — project uses Biome per CLAUDE.md.

---

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | `bitbucketRepository` response includes `head_sha` (or `mainbranch.target.hash`) per repo | §Pattern 5 SHA Cache Gate | Moderate — if absent, need one extra `bitbucketRepoContent.branch.get` call per repo. Probe in `doctor`. |
| A2 | 429 responses from Rovo MCP surface as SDK `ProtocolError` or `SdkError` with a parseable HTTP status/Retry-After | §Pattern 2 Rate-Limit Wrapper | Low-moderate — worst case, the wrapper retries generically on any error-code-not-in-don't-retry-list; correctness preserved, quality degraded. Verify empirically at Day 1. |
| A3 | `bitbucketRepoContent` action=`files.get` lets you fetch a directory listing (not just raw file bytes) when you pass a directory path | §Pattern on Manifest Detection | High — if only raw file bytes are returned, we need a different tool or direct filename probes. Probe in `doctor`. |
| A4 | `StreamableHTTPClientTransport` constructor accepts just a URL (no auth headers needed for a Rovo MCP endpoint with pre-configured auth) | §Pattern 1 MCP Adapter | Low — D-12 delegates auth entirely. If Rovo expects a bearer header in the HTTP request, the `requestInit.headers` option on the transport accepts them. |
| A5 | Biome 2.x's `noRestrictedImports` rule can enforce "only `src/mcp/` may import `@modelcontextprotocol/sdk`" | §Anti-Patterns | Low — Biome 2.0 added type-aware rules [CITED: Biome 2.0 release]; verify on setup. Fallback: a pre-commit grep. |
| A6 | Bitbucket Cloud CODEOWNERS uses standard last-match-wins precedence and `.bitbucket/` location | §Pitfall 4 + §INV-03 | Low — confirmed via Atlassian docs [CITED]. |
| A7 | The `head_sha` returned by `bitbucketRepository` for a workspace's default branch is stable across calls within the scan window (no in-flight pushes to default) | §Pattern 5 | Very low — solo tool, scan is minutes. Document in doctor output. |
| A8 | `INV-03` fallback to "most frequent committer" can be satisfied using `bitbucketRepoContent` action=`commit.get` (paginated commits list) or equivalent commit enumeration tool | §Pattern on Owner Resolution | Moderate — if the MCP tool wrapper can't enumerate commits with author info, CODEOWNERS-only is the practical outcome, and the fallback becomes "no owner detected" rather than "most-frequent-committer". The requirement INV-03 allows this degraded path via "or equivalent" phrasing. Probe in doctor. |
| A9 | `env-paths('bitbucket-review').data` on Windows returns a path shaped like `%APPDATA%\bitbucket-review\Data` (with a `Data` suffix), NOT `%APPDATA%\bitbucket-review`. The default suffix behavior can be disabled via `{ suffix: '' }` if we need to exactly match the D-08 documented path shape | §env-paths integration | Very low — cosmetic. Verify on install and either accept the `Data` suffix in docs or pass `{ suffix: '' }`. |
| A10 | `commander` ^14 is the current major; no breaking changes vs the prior major that would affect subcommand registration | §CLI Parser Choice | Very low — [VERIFIED: npm view commander] shows 14.0.3 latest. |

**All A1–A4 and A8 should be resolved by the Day 1 `doctor` implementation before the inventory extractor is written.**

---

## Open Questions (RESOLVED)

All open questions below are resolved by the Day 1 `doctor` subcommand built in Plan 01-01 Task 3 (`runCapabilityProbe`). Results are persisted to the `mcp_capabilities` SQLite table and consumed by Plan 01-02's preflight check. If the probe reports a capability missing, Plan 01-02's scan preflight aborts with exit 2 and points the user at `bitbucket-review doctor` per D-18.

1. **Does the Rovo MCP `bitbucketRepoContent.files.get` accept `max_depth`?**
   - What we know: Atlassian supported-tools page documents `ref` but not `max_depth`. [CITED] The underlying Bitbucket REST API accepts it. [CITED]
   - What's unclear: Whether the MCP tool wrapper passes arbitrary params through or filters them.
   - **RESOLVED:** probed at Day 1 by Plan 01-01 Task 3 `runCapabilityProbe` and cached in the `mcp_capabilities` SQLite table under `max_depth_supported`. If `max_depth_supported === 'FAIL'`, Plan 01-02's preflight aborts with exit 2 pointing the user at `bitbucket-review doctor` (per D-18). If supported, no fallback module is built. If unsupported, D-18 authorizes a focused `src/mcp/rest-fallback.ts` addition during Plan 01-02 execution.

2. **Where does `head_sha` come from on the repo-list response?**
   - What we know: Bitbucket REST repo response has a `mainbranch.target.hash` field; the MCP wrapper likely mirrors this.
   - What's unclear: Exact field path in the MCP response.
   - **RESOLVED:** Plan 01-01 Task 3 `runCapabilityProbe` inspects the `bitbucketRepository` list response shape and records the discovered field path in `mcp_capabilities.head_sha_location`. The SHA-cache gate implemented in Plan 01-02 reads this path indirection rather than hardcoding `mainbranch.target.hash`, so the extractor remains correct whether the MCP wrapper surfaces the SHA under `mainbranch.target.hash`, `head_commit.sha`, or a top-level `head_sha` field.

3. **Can `bitbucketRepoContent.files.get` return a directory listing?**
   - What we know: Bitbucket REST `/src/{commit}/{path}` returns either raw file bytes (for file paths) or paginated listings of `commit_file`/`commit_directory` (for directory paths). [CITED: developer.atlassian.com source API]
   - What's unclear: Whether the MCP tool wrapper preserves that polymorphism.
   - **RESOLVED:** probed at Day 1 by Plan 01-01 Task 3 `runCapabilityProbe`; the probe issues one `files.get` against a directory path on a small repo and records `files_get_directory_listing` in `mcp_capabilities` as `file-bytes-only | polymorphic-listing | unknown-shape`. Plan 01-02's manifest detection adapts its dispatch strategy to whichever shape the probe records (polymorphic listing → single `files.get`; file-bytes-only → directory BFS or explicit filename probes).

4. **Owner attribution via most-frequent committer — available?**
   - What we know: `bitbucketRepoContent` lists `commit.get` as an action.
   - What's unclear: Whether that gives full commit enumeration with author info, or just a single-commit lookup.
   - **RESOLVED:** Plan 01-02 uses `.bitbucket/CODEOWNERS` as the primary owner signal (per research — Pitfall 4 and INV-03). The commit-frequency fallback for repos without CODEOWNERS is **deferred** — flagged as a Phase 2+ enhancement if CODEOWNERS proves insufficient in practice. INV-03's "or equivalent" phrasing admits this degraded path. Plan 01-01 Task 3 `runCapabilityProbe` still records `commit_enumeration` (`available | single-lookup-only | unknown`) in `mcp_capabilities` so a future phase can pick it up without re-probing.

5. **Biome `noRestrictedImports` rule enforcement granularity**
   - What we know: Biome 2.0 added type-aware rules.
   - What's unclear: Whether `noRestrictedImports` supports path-level scoping (e.g., allow import of X only from directory Y).
   - **RESOLVED:** Plan 01-01 configures Biome `noRestrictedImports` in `biome.json` for the two layering rules (SDK confined to `src/mcp/`, `better-sqlite3` confined to `src/storage/db.ts`). If Biome 2.x's `noRestrictedImports` proves insufficient for path-scoped enforcement at lint time, Plan 01-01 Tasks 2 and 3 each include a grep-based layering check in the `<verify>` block as a hard fallback: `grep -l '@modelcontextprotocol/sdk' src/ | grep -v '^src/mcp/'` must return empty, and the equivalent for `better-sqlite3` / `src/storage/`. Both the Biome rule and the grep fallback are belt-and-braces — belt (lint) for editor feedback, braces (grep in verify) for the pre-commit/CI gate.

---

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Node.js | Runtime | Yes | 22.17.1 | — |
| npm | Package install | Yes | 10.9.2 | — |
| git | Version control; `gsd-commit` | Yes | 2.40.0.windows.1 | — |
| sqlite3 CLI | INV-05 "queryable directly" for user validation | **No** (not on PATH) | — | User installs from sqlite.org, or uses DB Browser for SQLite (GUI), or a Node REPL with better-sqlite3 |
| Rovo MCP server endpoint | FOUND-01 | Deferred (user provides `ROVO_MCP_URL` at runtime — D-13) | — | No fallback; tool cannot run without it |
| TypeScript compiler | Dev build | Will install | — | — |
| `tsx` (dev runner) | Dev ergonomics | Will install | — | Compiled `node dist/bin/bitbucket-review.js` |
| C++ toolchain (for `better-sqlite3` native build) | Required for Windows if prebuilt binary missing | Unverified | — | better-sqlite3 ships prebuilt binaries for Node 22 on Windows x64; falls back to node-gyp build on miss [CITED: better-sqlite3 GitHub] |

**Missing dependencies with no fallback:**
- None that block plan execution.

**Missing dependencies with fallback:**
- `sqlite3` CLI is the most natural way to satisfy INV-05's "queryable directly" promise. Plan should include a documentation task advising the user to install it (on Windows: `scoop install sqlite` or `winget install SQLite.SQLite`), OR the CLI can ship with a `--print-db-path` hint. Not a blocker — the DB file is standard SQLite and works with any client.

**Notes on Windows-specific install risks:**
- `better-sqlite3` prebuilt binaries for Node 22 on Windows x64 are published [CITED: npm view better-sqlite3 — engines.node says 20 || 22], so no Visual Studio Build Tools should be required at install. If the install does try to compile from source (prebuilt missing), the user will hit the "MSVC not found" error. Plan should include a smoke-test post-install (e.g., `npm install` then `node -e "require('better-sqlite3')"`) in the first task.

---

## Security Domain

Solo-use, local-only, read-only CLI. Minimal attack surface. ASVS selectively applicable.

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | No | Delegated entirely to Rovo MCP server (D-12). The CLI never handles tokens. |
| V3 Session Management | No | Single-process CLI; no sessions. |
| V4 Access Control | No | Local CLI; only the invoking OS user interacts. |
| V5 Input Validation | Yes | Validate `--workspace` slug shape (no path traversal via workspace name into `%APPDATA%`), validate `--mcp-url` is parseable URL, validate `--data-dir` is not a suspicious location. |
| V6 Cryptography | No | No secrets handled, no encryption at rest (SQLite file inherits OS-level ACLs of `%APPDATA%`). |
| V10 Malicious Code | Yes (low) | `npm audit` after every dependency add; pin minor versions for `@modelcontextprotocol/sdk` (fast-moving). |
| V13 API | Indirect | Adapter sanitizes error messages before surfacing to logs (avoid leaking tokens that Rovo MCP may have logged). |

### Known Threat Patterns for this Stack

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Path traversal via `--workspace foo/../bar` | Tampering | Validate slug matches `/^[a-zA-Z0-9_-]+$/`; reject otherwise |
| SQL injection (not relevant; no user-supplied SQL, but …) | Tampering | All queries use `better-sqlite3` prepared statements (`db.prepare(...).run(...)`) — never template-string concatenation |
| MCP server impersonation / hostile URL | Spoofing | `--mcp-url` is trusted by fiat (user-provided); document that users must only point at their own Rovo server |
| Accidental token leak in logs | Info Disclosure | Never log request/response bodies in default mode; only tool names + timings. `-v` mode should still elide `Authorization` headers if the SDK ever surfaces them. |

---

## Sources

### Primary (HIGH confidence)
- [MCP TypeScript SDK — client docs](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/client.md) — `StreamableHTTPClientTransport`, `SSEClientTransport`, import subpaths, pagination, error shapes, SSE fallback pattern
- [@modelcontextprotocol/sdk npm](https://www.npmjs.com/package/@modelcontextprotocol/sdk) — version 1.29.0 (published 2026-03-30) [VERIFIED via `npm view`]
- [better-sqlite3 API](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md) — `pragma()`, `transaction()`, prepared statements
- [better-sqlite3 npm](https://www.npmjs.com/package/better-sqlite3) — 12.9.0 [VERIFIED via `npm view`]
- [SQLite WAL mode](https://www.sqlite.org/wal.html) — persistence, concurrency model, network-filesystem warning
- [SQLite PRAGMA reference](https://sqlite.org/pragma.html) — `user_version`, `journal_mode`, `synchronous`, `foreign_keys`
- [Atlassian Rovo MCP Supported Tools](https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/) — confirms `bitbucketRepository`, `bitbucketRepoContent` tool surface and `ref` parameter; confirms **no documented `max_depth`**
- [Bitbucket Cloud Source REST API](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-source/) — `/2.0/repositories/{workspace}/{repo}/src/{commit}/{path}`, `max_depth` BFS parameter
- [Bitbucket Cloud API Rate Limits](https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/) — authenticated 1,000–10,000/hr repo data, 5,000/hr raw files, 60,000/hr git ops
- [Bitbucket Cloud Code Owners](https://support.atlassian.com/bitbucket-cloud/docs/set-up-and-use-code-owners/) — `.bitbucket/CODEOWNERS` location
- [commander npm](https://www.npmjs.com/package/commander) — 14.0.3 [VERIFIED via `npm view`]
- [env-paths npm](https://www.npmjs.com/package/env-paths) — 4.0.0 [VERIFIED via `npm view`]
- [p-queue npm](https://www.npmjs.com/package/p-queue) — 9.1.2 [VERIFIED via `npm view`]
- [codeowners-utils](https://github.com/jamiebuilds/codeowners-utils) — last-match-wins parser returning entries in reverse order

### Secondary (MEDIUM confidence)
- [Atlassian Rovo MCP transport deprecation](https://support.atlassian.com/atlassian-rovo-mcp-server/docs/use-atlassian-rovo-mcp-server/) — SSE EOL 2026-06-30
- [MCPcat unit testing guide](https://mcpcat.io/guides/writing-unit-tests-mcp-servers/) — `InMemoryTransport` client/server pairing in Vitest
- [Retry patterns 2026](https://dev.to/young_gao/retry-patterns-that-actually-work-exponential-backoff-jitter-and-dead-letter-queues-75) — full jitter, error-class filtering
- [Simon Plenderleith on `parseArgs`](https://simonplend.com/command-line-argument-parsing-with-node-js-core/) — parseArgs suitability
- [Understanding better-sqlite3 and PRAGMA](https://dev.to/lovestaco/understanding-sqlite-pragma-and-how-better-sqlite3-makes-it-nicer-1ap0) — PRAGMA usage via `db.pragma()`
- [Clément Joly SQLite pragma cheatsheet](https://cj.rs/blog/sqlite-pragma-cheatsheet-for-performance-and-consistency/) — recommended PRAGMA combos

### Tertiary (LOW confidence — verify during implementation)
- [commander vs yargs 2025 medium article](https://medium.com/@sohail_saifi/command-line-argument-parsing-yargs-vs-commander-and-why-you-should-care-e9c8dac1fcc5) — personal opinion, corroborated by popularity data

---

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH — npm-verified versions, canonical libraries, CLAUDE.md alignment
- Architecture: HIGH — MCP SDK pattern confirmed from official docs; SQLite WAL/migration is textbook
- Pitfalls: HIGH — main risks (C1 `max_depth`, C2 rate limits, C4 crash recovery, H7 auth expiry) are well-documented in upstream research; mitigation paths all known
- MCP tool surface specifics: MEDIUM — `max_depth`, `head_sha` location, and `files.get` directory-listing behavior are unverified against the live Rovo MCP server; `doctor` subcommand is explicitly designed to resolve these

**Research date:** 2026-04-19
**Valid until:** 2026-05-19 (30 days — stable stack, but MCP SDK moves fast; re-check `@modelcontextprotocol/sdk` major-version bumps monthly)
