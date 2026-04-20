# Phase 1: Foundation - Context

**Gathered:** 2026-04-19
**Status:** Ready for planning

<domain>
## Phase Boundary

A Node.js + TypeScript CLI that:
1. Connects to a configured Rovo MCP server and enumerates repositories in a Bitbucket Cloud workspace.
2. Enriches each repo with metadata (language, owner, last-commit, manifest presence, active flag).
3. Writes a crash-safe, SHA-cached SQLite database with versioned schema and a scan session model.
4. Runs a `doctor` subcommand that validates MCP capability assumptions (transport, `max_depth` parameter).

**Out of scope for Phase 1:** dependency graph edges (Phase 2), API/duplicate-code edges (Phase 3), health scoring (Phase 2), HTML report generation (Phase 2), LLM pass (v2), shared-infrastructure edges (v2). Phase 1 ships a queryable SQLite inventory and nothing more.

</domain>

<decisions>
## Implementation Decisions

### CLI Ergonomics
- **D-01:** Subcommand layout — `bitbucket-review scan` (primary) and `bitbucket-review doctor` (MCP capability probe). No `query` subcommand in Phase 1; INV-05 says SQLite is queryable directly and `sqlite3` CLI is sufficient.
- **D-02:** Required `scan` flags (from FOUND-09): `--workspace <slug>`, `--active-days <N>` (default 90), `--force` (bypass SHA cache).
- **D-03:** Additional `scan` flags: `-v`/`--verbose` (per-file detail), `-q`/`--quiet` (scan-id + summary only), `--data-dir <path>` (override storage location), `--mcp-url <url>` (MCP endpoint override).
- **D-04:** Progress output is plain line-per-repo, one line per repo state transition. Examples: `→ fetched 23 files (5.2 MB)`, `✓ cached (sha a3f9c2 match)`, `✗ fetch_failed: 3 retries exhausted`. No TUI progress bar — keeps output copy-paste-friendly and scriptable.
- **D-05:** End-of-scan summary prints total repos, cache hits, cache misses, 429 responses encountered, `fetch_failed` repos (with names), per-stage timing. Satisfies OPS-02 and OPS-03.
- **D-06:** Partial-scan failure policy — continue scanning on individual fetch failures, mark the affected repos `fetch_failed` in the DB, and exit with non-zero status if any repo failed. Summary enumerates failed repos with last-attempt reason. FOUND-03 mandates never silently skipping; non-zero exit is the right contract if the tool is ever scripted.
- **D-07:** Exit codes: `0` = complete scan, no fetch failures; `1` = scan completed but one or more repos `fetch_failed`; `2` = scan aborted before completion (MCP handshake failure, doctor precondition failure, disk full, etc.); `64` = usage error (invalid flags).

### Storage & Cache Location
- **D-08:** Default storage root uses the `env-paths` npm package convention — per-platform user data directory:
  - Linux: `~/.local/share/bitbucket-review/{workspace}/`
  - Windows: `%APPDATA%\bitbucket-review\{workspace}\` (user is on Windows 11)
  - macOS: `~/Library/Application Support/bitbucket-review/{workspace}/`
- **D-09:** Per-workspace isolation — one SQLite database per `--workspace` slug. Prevents cross-workspace `head_sha` collisions, simplifies `--force` semantics, makes backups natural.
- **D-10:** Layout inside the workspace directory: `scan.db` at the root; file-content cache at `cache/{sha[0:2]}/{sha}/{path}` (2-character shard prevents a single directory ballooning at 200 repos × ~20 files).
- **D-11:** Override precedence: `--data-dir <path>` CLI flag > `BITBUCKET_REVIEW_DATA_DIR` env var > `env-paths` default.

### Config & Secrets
- **D-12:** Auth is delegated entirely to the Rovo MCP server. The CLI does NOT load the Atlassian API token, does NOT handle OAuth, does NOT touch keychains. It speaks MCP to whatever server the user pointed it at. This matches the PROJECT.md constraint that Rovo MCP is already configured in the user's environment.
- **D-13:** MCP endpoint discovery — `--mcp-url <url>` CLI flag with `ROVO_MCP_URL` env var fallback. Required (no hardcoded default). Abort with usage error (exit 64) if neither is provided.
- **D-14:** Transport: Streamable HTTP preferred. If the configured endpoint only supports the deprecated HTTP+SSE transport, connect anyway and emit a deprecation warning citing the 2026-06-30 SSE EOL date.
- **D-15:** Persistent defaults via env vars only for v1: `ROVO_WORKSPACE`, `BITBUCKET_REVIEW_ACTIVE_DAYS`, `BITBUCKET_REVIEW_DATA_DIR`. No config file. If shell export friction becomes painful, revisit in a later phase.

### Pre-flight MCP Capability Validation
- **D-16:** `bitbucket-review doctor` subcommand runs the full probe:
  1. MCP handshake — report transport (Streamable HTTP vs SSE).
  2. Tool enumeration — verify `bitbucketRepository` and `bitbucketRepoContent` are exposed.
  3. Parameter probe — live call to `bitbucketRepoContent` on a small repo testing whether `max_depth` / `depth` / recursive parameter is accepted (mitigates Pitfall C1).
  4. Capability matrix printed; `--json` flag for automation.
- **D-17:** `scan` subcommand runs a lightweight capability check at startup: one MCP call, cached in a `mcp_capabilities` SQLite table keyed by MCP server URL. Abort with actionable error ("run `bitbucket-review doctor` to diagnose") if any assumption fails. Satisfies Pitfall H7's "fail loudly early."
- **D-18:** REST fallback is NOT built speculatively. If `doctor` reports `max_depth` unsupported, the Phase 1 plan adds one focused module (`src/mcp/rest-fallback.ts`) that uses direct Bitbucket Cloud REST for tree enumeration. If `max_depth` is supported, the fallback is not written at all. Reduces speculative code.

### Claude's Discretion
- Exact log format (colorization, symbol choice, timestamp placement) — keep terminal-friendly and plain; avoid ANSI where it obscures logs.
- Retry/backoff parameters for the rate-limit adapter (max attempts, base delay, jitter distribution) — use conservative defaults (e.g., 3 attempts, 1s base, full jitter up to `Retry-After`).
- Exact `scan_meta` SQLite columns — planner decides fields to satisfy OPS-02/OPS-03.
- Migration file format and directory layout under `src/storage/migrations/`.
- Naming of internal TypeScript types (`RepoRecord`, `EnrichedRepo`, etc.) — follow research ARCHITECTURE.md as a starting point.
- Owner detection tie-break logic when CODEOWNERS lists multiple owners for the same path.
- Whether to use `p-queue` specifically for concurrency (mentioned in research) or an equivalent — functional requirement is concurrency-limited MCP calls.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Project scope & requirements
- `.planning/PROJECT.md` — Core value, constraints (solo use, ~1 week evenings, Node/TS, SQLite, tight LLM budget), key decisions table, out-of-scope list.
- `.planning/REQUIREMENTS.md` — Phase 1 requirements: FOUND-01 through FOUND-09 (Rovo MCP + rate-limit + cache + WAL + scan session + SHA gate + CLI flags), INV-01 through INV-05 (inventory fields, active definition, CODEOWNERS, manifest detection, SQLite queryability), OPS-01 through OPS-03 (manual CLI invocation, scan log, cache-hit summary).
- `.planning/ROADMAP.md` §"Phase 1: Foundation" — Goal, depends-on nothing, 5 success criteria, 2 sub-plans (01-01 adapter+storage, 01-02 inventory extractor).

### Research outputs (Day 1 validation items + stack rationale)
- `.planning/research/SUMMARY.md` §"Phase 1: Foundation" — Rationale, research flags ("NEEDS EARLY VALIDATION" for `max_depth` and Streamable HTTP), stack confidence notes.
- `.planning/research/STACK.md` — Version pins (`@modelcontextprotocol/sdk ^1.29.0`, `better-sqlite3 ^12.9.0`, `env-paths` for data directories, `p-queue` for concurrency control), alternatives considered, Rovo MCP constraints.
- `.planning/research/ARCHITECTURE.md` §"MCP Client Adapter", §"Inventory Extractor", §"Storage Layer" — Component boundaries, interface signatures (`listRepos`, `getFileContents`, `getCommits`, `getBranches`), rate-limit math (200 repos × ~20 files = 4,000 calls).
- `.planning/research/PITFALLS.md` §C1 (shallow tree fetches → `max_depth=3`), §C2 (rate-limit silent partial data → 429 backoff + `scan_meta`), §C4 (crash recovery → scan session + WAL), §H7 (401 auth expiry → fail loudly), §M4 (SQLite schema indexes — informational for later phases), §L3 (schema versioning from day one).
- `.planning/research/FEATURES.md` — Feature priority tiers; confirms inventory + scan metadata are table-stakes.

### Developer / environment context
- `CLAUDE.md` §"Technology Stack" — Version-pin summary, install recipe, Rovo MCP stack-critical notes.
- `CLAUDE.md` §"Constraints" — Repeats PROJECT.md constraints; reinforces JSON/SQLite local-only persistence.

### External specs (consult at implementation time, not required to read before planning)
- Rovo MCP Supported Tools — Bitbucket Cloud tools list: https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/
- Bitbucket Cloud API rate limits: https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/
- Rovo MCP transport deprecation (SSE EOL 2026-06-30): https://support.atlassian.com/atlassian-rovo-mcp-server/docs/use-atlassian-rovo-mcp-server/
- `@modelcontextprotocol/sdk` npm: https://www.npmjs.com/package/@modelcontextprotocol/sdk
- `better-sqlite3` GitHub: https://github.com/WiseLibs/better-sqlite3
- `env-paths` npm: https://www.npmjs.com/package/env-paths
- SQLite WAL mode: https://www.sqlite.org/wal.html

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
None — greenfield project. Only `CLAUDE.md`, `idea.md`, and `.planning/` exist. Phase 1 creates the initial `package.json`, `tsconfig.json`, `src/`, and `bin/` layout.

### Established Patterns
No internal patterns yet. The research `ARCHITECTURE.md` lays out the layered structure (MCP adapter → orchestrator → extractors → storage → report) that Phase 1 bootstraps.

### Integration Points
- **`src/mcp/client.ts`** — Sole import site for `@modelcontextprotocol/sdk`. Every other module receives plain TypeScript objects (`RepoRecord[]`, `FileContent[]`, `CommitRecord[]`).
- **`src/storage/db.ts`** — Sole import site for `better-sqlite3`. Exposes repository/gateway functions the extractor and orchestrator call.
- **`bin/bitbucket-review.ts`** — CLI entry point, wires `commander`/`yargs`/`util.parseArgs` to subcommands (planner picks the parser library; parser choice is Claude's discretion).
- **`src/storage/migrations/`** — Schema version table + numbered migration files from Day 1 (FOUND-06, Pitfall L3).

### Creative Options the Architecture Enables
- `doctor` subcommand reusing the same `src/mcp/client.ts` module means capability-probe logic and scan logic share retry/transport behavior automatically.
- Per-workspace DB directories make a future `--compare <workspace-a> <workspace-b>` operation trivial (not in Phase 1, just noting no future-proofing burden).

</code_context>

<specifics>
## Specific Ideas

- Storage directory naming must use the workspace slug verbatim — no URL-encoding, no hashing. Users scanning workspace `acme-inc` should see `~/.local/share/bitbucket-review/acme-inc/` and recognize it immediately.
- `doctor` output should be scannable in under 10 seconds — a short capability matrix, one line per check, `OK` / `WARN` / `FAIL` prefixes.
- The `scan` summary should read like `pg_dump` or `rsync --stats` — dense, factual, grep-friendly. No box-drawing characters, no ASCII art.
- All logged paths and repo names should be relative and copy-paste-clickable (Windows paths normalized to forward slashes in log lines where reasonable).

</specifics>

<deferred>
## Deferred Ideas

- `bitbucket-review query` subcommand — the SQLite DB is directly queryable via the `sqlite3` CLI (INV-05). Revisit in a later phase if solo UX demands it.
- Config file for persistent defaults (beyond env vars) — add only if shell-export friction becomes painful.
- System keychain integration for the Atlassian API token — out of scope because auth is delegated to the Rovo MCP server.
- Prebuilt REST fallback for tree enumeration — built only if `doctor` proves `max_depth` is unsupported (Pitfall C1 mitigation is conditional).
- Multi-workspace "merged view" or cross-workspace queries — per-workspace DBs are a future enabler, not a Phase 1 feature.
- Interactive TUI progress bar — plain log lines are sufficient for a 10-minute scan.
- `--only <repo>` or `--exclude <repo>` scope filters — scope creep for Phase 1.
- Scan history retention / pruning flags — not needed until multiple scans accumulate (Phase 2+ or v2).
- `fetch_failed` automatic retry on next `scan` without `--force` — requires more nuanced cache semantics; defer.

</deferred>

---

*Phase: 01-foundation*
*Context gathered: 2026-04-19*
