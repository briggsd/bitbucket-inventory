---
phase: 01-foundation
verified: 2026-04-20T03:10:00Z
status: human_needed
score: 10/10 must-haves verified (programmatic); 1 human verification pending
overrides_applied: 0
human_verification:
  - test: "Run `bitbucket-review doctor --mcp-url <live-rovo-url> --workspace <real-slug> --json` against a credentialed Rovo MCP endpoint"
    expected: "Valid JSON matrix emitted with keys handshake, transport_kind, tools, max_depth_supported, head_sha_location, files_get_directory_listing, commit_enumeration; exit 0; mcp_capabilities row written to SQLite"
    why_human: "Day 1 VALIDATE EARLY gate from STATE.md — no credentialed Rovo MCP server was available to the executor during Plan 01-01 or 01-02. Verifies the real max_depth capability assumption before Plan 01-02 relies on it; confirms Streamable HTTP transport is used against the live endpoint and no unexpected SSE deprecation is triggered."
  - test: "Run `bitbucket-review scan --workspace <real-slug> --mcp-url <live-url>` twice back-to-back against a real workspace"
    expected: "First run exits 0 with repo_count_ok > 0; second run exits 0 with cache_hits == total_repos and cache_misses == 0; sqlite3 CLI query `SELECT COUNT(*) FROM repos WHERE is_active=1` returns a non-zero count"
    why_human: "End-to-end validation of SC1+SC2+SC4 against a real Bitbucket Cloud workspace — integration tests cover the logic with an in-memory transport, but only a live run can confirm the MCP response shapes (`mainbranch.target.hash`, `mainbranch.target.date`, directory-listing polymorphism) match the adapter's defensive parsers. If `max_depth_supported=FAIL`, preflight will abort with exit 2 and the user must implement src/mcp/rest-fallback.ts per D-18."
  - test: "Decide whether to adopt the 7 warnings from 01-REVIEW.md or accept them as known issues for Phase 2"
    expected: "User confirms whether WR-01 (retry jitter doubles Retry-After) / WR-02+WR-03 (hard-coded Windows user path + CJS require in ESM in migrations test) / WR-04+WR-05 (empty last_commit_at / head_sha fallback) / WR-06 (no upper bound on active-days) / WR-07 (migration tx race) should be fixed now or deferred"
    why_human: "None of these block the Phase 1 goal — tests pass, the goal is achieved, layering holds. But WR-02+WR-03 will cause test failures on any other machine (no `C:\\Users\\jedan\\...` path), which is a portability concern worth a decision before Phase 2 starts."
---

# Phase 1: Foundation — Verification Report

**Phase Goal:** Produce a queryable SQLite database of the workspace's repos with metadata, a crash-safe scan session model, and a fully validated MCP adapter — so everything downstream is testable without a live Bitbucket connection.

**Verified:** 2026-04-20T03:10:00Z
**Status:** human_needed
**Re-verification:** No — initial verification

## Goal Achievement

### Observable Truths (ROADMAP Success Criteria + PLAN must_haves)

| #   | Truth                                                                                                       | Status     | Evidence                                                                                                                                                                                                   |
| --- | ----------------------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | SC1: `bitbucket-review scan --workspace <slug>` connects to Rovo MCP, fetches all repos, writes `status='complete'` | VERIFIED   | `tests/cli/scan.test.ts` T1 asserts scan.status='complete' + repo_count_ok=3 + exit 0 under mock MCP; `src/cli/commands/scan.ts` orchestrates connect → listRepos → enrichRepo loop → completeScan         |
| 2   | SC2: Re-running skips repos whose `head_sha` matches cache; only new/changed fetched                        | VERIFIED   | T2 (second scan → repo_count_cached=3, repo_count_ok=0); T3 (--force flips back to repo_count_ok=3); `src/extractors/sha-cache.ts::shaCacheGate` + `src/storage/repos.ts::findPreviousRepoSha`             |
| 3   | SC3: On 429, retries with backoff+jitter; unrecoverable failures marked `fetch_failed`                      | VERIFIED   | T4 (3× 429 → fetch_status='fetch_failed', scan='fetch_failed_partial', exit 1); T5 (2× 429 + success → rate_limit_429s≥2, fetch_status='ok'); `src/mcp/rate-limit.ts::callToolWithRetry` with 429/503 + Retry-After parsing |
| 4   | SC4: SQLite queryable directly via `sqlite3 scan.db "SELECT ..."`                                           | VERIFIED   | T11 opens scan.db with raw `new Database(path, {readonly: true})` (NOT through openDb()) and runs `SELECT COUNT(*) FROM repos WHERE is_active=1` returning >0; schema at `src/storage/migrations/0001_initial.sql` exposes `repos`, `scans`, `scan_files`, `mcp_capabilities` tables |
| 5   | SC5: Crashed scan leaves `status='in_progress'` and does NOT shadow previous complete scan                  | VERIFIED   | T9 proves `latestCompleteScanId` returns the earlier complete row when a newer in_progress row exists; `src/storage/scans.ts::latestCompleteScanId` filters on `status='complete'`; CHECK constraint at schema line 24 prevents invalid statuses |
| 6   | `doctor --mcp-url <url>` prints capability matrix (handshake, tools, max_depth, head_sha_location, ...) with --json support | VERIFIED   | `src/cli/commands/doctor.ts` + `src/mcp/capabilities.ts::runCapabilityProbe` exercises 4-probe checklist; unit tests + manual CLI help output confirm --json flag and all 4 capability fields exist         |
| 7   | Bare invocations exit 64 with usage error referencing missing inputs                                        | VERIFIED   | Live CLI test: `npx tsx bin/bitbucket-review.ts` → exit 64; `scan` / `doctor` without --mcp-url → exit 64 with message "--mcp-url <url> or ROVO_MCP_URL env var is required"                                |
| 8   | SSE deprecation warning emitted once when server only supports SSE                                          | VERIFIED   | `tests/mcp/client-fallback.test.ts` T14 asserts deprecation callback invoked exactly once citing 2026-06-30 (actual log text: "SSE transport is deprecated; EOL 2026-06-30" in `src/cli/commands/scan.ts:140`) |
| 9   | All tests pass via `npx vitest run`; `npx biome check .` exits 0; `npx tsc --noEmit` exits 0                | VERIFIED   | Live runs: vitest 86/86 passing in 3.36s (14 files), biome "Checked 45 files in 59ms. No fixes applied." exit 0, tsc exit 0                                                                                |
| 10  | Layering: `@modelcontextprotocol/sdk` import confined to src/mcp/; `better-sqlite3` confined to src/storage/ | VERIFIED   | Grep against bin/, src/cli/, src/extractors/, src/storage/ for `@modelcontextprotocol/sdk` → 0 hits; grep against bin/, src/cli/, src/extractors/, src/mcp/ for `better-sqlite3` → 0 hits; SDK lives only in src/mcp/{client,types,transport}.ts; better-sqlite3 lives only in src/storage/db.ts + src/storage/migrations/index.ts |

**Score:** 10/10 truths verified (programmatic gates)

### Required Artifacts

| Artifact                                         | Expected                                                              | Status      | Details                                                                                          |
| ------------------------------------------------ | --------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------ |
| `package.json`                                   | Deps pinned per research; npm scripts                                 | VERIFIED    | @modelcontextprotocol/sdk^1.29.0, better-sqlite3^12.9.0, codeowners-utils^1.0.2 present         |
| `tsconfig.json`                                  | strict + NodeNext + exactOptionalPropertyTypes                        | VERIFIED    | `tsc --noEmit` passes                                                                            |
| `biome.json`                                     | Biome 2.x config; no lint errors                                      | VERIFIED    | `biome check .` exits 0                                                                          |
| `bin/bitbucket-review.ts`                        | commander CLI wiring scan + doctor                                    | VERIFIED    | Help output shows both subcommands; bare invocation exits 64                                     |
| `src/mcp/client.ts`                              | Sole SDK import; connect, listRepos, getFileOrDirectory, getBranches, getCommits | VERIFIED | 5 exports confirmed; sole SDK import site                                                         |
| `src/mcp/transport.ts`                           | Streamable HTTP preferred, SSE fallback with deprecation warning      | VERIFIED    | `createTransport` + `isAuthError`/`isStreamableUnsupported` classifiers; T14 test confirms       |
| `src/mcp/rate-limit.ts`                          | p-queue concurrency=5, 429/503 retry with jitter, 401→AuthExpiredError | VERIFIED    | PQueue({concurrency:5}); is401 translation; isRetryable whitelist (429/503/timeout/abort only)  |
| `src/mcp/capabilities.ts`                        | runCapabilityProbe (D-16)                                             | VERIFIED    | Export present; 4-probe checklist implemented                                                    |
| `src/mcp/errors.ts`                              | AuthExpiredError, McpToolError, RateLimitError, TransportError        | VERIFIED    | All 4 typed classes exported                                                                     |
| `src/storage/db.ts`                              | Sole better-sqlite3 import; openDb with WAL + user_version            | VERIFIED    | PRAGMA journal_mode=wal + foreign_keys=ON + synchronous=NORMAL; runs migrations via index.ts     |
| `src/storage/migrations/0001_initial.sql`        | repos, scans, scan_files, mcp_capabilities + indexes + latest_complete_scan view | VERIFIED | All 4 tables + 4 indexes + view + CHECK constraints present                                       |
| `src/storage/scans.ts`                           | startScan, completeScan, latestCompleteScanId, listInProgressScans, incrementCounter | VERIFIED | All 5 exports; T9 proves crash-safe invariant                                                    |
| `src/storage/paths.ts`                           | env-paths + --data-dir + BITBUCKET_REVIEW_DATA_DIR precedence         | VERIFIED    | resolveWorkspaceDir/DbPath/CachePath; env-paths import + override precedence                     |
| `src/cli/flags.ts`                               | resolveMcpUrl, resolveWorkspace, resolveActiveDays, resolveDataDir    | VERIFIED    | 15 unit tests cover precedence, slug validation (T-01-01), defaults, error cases                 |
| `src/cli/commands/doctor.ts`                     | doctor subcommand (D-16)                                              | VERIFIED    | Help output confirms --mcp-url/--workspace/--data-dir/--json/-v/-q flags                         |
| `src/cli/commands/scan.ts`                       | scan subcommand with D-02/D-03 flags                                  | VERIFIED    | Help output confirms --workspace, --mcp-url, --active-days (default 90), --force, --data-dir, -v, -q |
| `src/cli/preflight.ts`                           | D-17 preflight using mcp_capabilities cache                           | VERIFIED    | runPreflight reads cap via getCapabilities; exits 2 with actionable `bitbucket-review doctor` message |
| `src/cli/summary.ts`                             | D-05 grep-friendly end-of-scan summary                                | VERIFIED    | printSummary emits `total_repos:`, `cache_hits:`, `cache_misses:`, `fetch_failed:`, `rate_limit_429s:`, `wall_clock_ms:` (no ANSI, no box chars) |
| `src/extractors/active.ts`                       | INV-02 UTC-aware isActive                                             | VERIFIED    | 5 unit tests (T1..T5) cover UTC edge cases                                                       |
| `src/extractors/codeowners.ts`                   | INV-03 CODEOWNERS probe + committer fallback                          | VERIFIED    | PROBE_PATHS in exact order [.bitbucket/, root, docs/, .github/] per Pitfall 4; commit fallback gated on capability.commit_enumeration |
| `src/extractors/manifests.ts`                    | INV-04 manifest detection via BFS at max_depth=3                      | VERIFIED    | 5 tests cover package.json/pyproject.toml/requirements.txt/Pipfile/pom.xml/go.mod/*.csproj      |
| `src/extractors/languages.ts`                    | INV-01 primary-language heuristic                                     | VERIFIED    | 3 tests cover listRepos primary_language + manifest override                                     |
| `src/extractors/sha-cache.ts`                    | FOUND-08 SHA-cache gate                                               | VERIFIED    | shaCacheGate compares new vs prior; --force short-circuits                                       |
| `src/extractors/inventory.ts`                    | enrichRepo orchestrator                                               | VERIFIED    | 182 LOC orchestrator wires active/owner/manifests/languages + SHA gate + atomic DB updates       |
| `src/storage/cache.ts`                           | FOUND-05 atomic writes with path-traversal guard                      | VERIFIED    | writeFileAtomic uses tmp-then-rename; rejects `..` + absolute paths (T-02-01); 4 tests          |
| `src/storage/repos.ts`                           | Repo gateway with 6 functions                                         | VERIFIED    | insertRepoSkeleton, updateRepoEnrichment, markFetchFailed, copyRepoForward, findPreviousRepoSha, listReposForScan |
| `src/storage/capabilities-repo.ts`               | saveCapabilities UPSERT + getCapabilities                             | VERIFIED    | D-17 cache read by preflight; D-16 cache write by doctor                                         |

### Key Link Verification

| From                           | To                                        | Via                                                 | Status | Details                                                                               |
| ------------------------------ | ----------------------------------------- | --------------------------------------------------- | ------ | ------------------------------------------------------------------------------------- |
| bin/bitbucket-review.ts        | src/cli/commands/doctor.ts                | `registerDoctorCommand(program)`                    | WIRED  | Doctor subcommand appears in `--help` output                                          |
| bin/bitbucket-review.ts        | src/cli/commands/scan.ts                  | `registerScanCommand(program)`                      | WIRED  | Scan subcommand appears in `--help` output                                            |
| src/cli/commands/doctor.ts     | src/mcp/client.ts                         | `connect()`                                         | WIRED  | Imported + invoked                                                                    |
| src/cli/commands/doctor.ts     | src/mcp/capabilities.ts                   | `runCapabilityProbe(session)`                       | WIRED  | Imported + invoked                                                                    |
| src/cli/commands/scan.ts       | src/cli/preflight.ts                      | `runPreflight(db, mcpUrl)` before listRepos         | WIRED  | `if (!pf.ok) return EXIT_ABORTED` at line 116                                         |
| src/cli/commands/scan.ts       | src/extractors/inventory.ts               | per-repo `enrichRepo(session, db, ...)` loop        | WIRED  | For-loop at line 182; outcome drives counter increments + fail-repo list              |
| src/extractors/inventory.ts    | src/extractors/sha-cache.ts               | `shaCacheGate()` short-circuits before fetch        | WIRED  | Verified in 01-02-SUMMARY; flagged for Phase 2 in IN-03 (scan_files not copied)       |
| src/extractors/inventory.ts    | src/storage/cache.ts                      | `writeFileAtomic()` for each fetched manifest file  | WIRED  | Called by orchestrator for manifest file bodies                                       |
| src/extractors/codeowners.ts   | src/mcp/client.ts                         | `getFileOrDirectory()` for 4 probe paths            | WIRED  | Loop over PROBE_PATHS at line 40                                                      |
| src/mcp/client.ts              | src/mcp/rate-limit.ts                     | `callToolWithRetry` wraps every client.callTool()   | WIRED  | listRepos + getFileOrDirectory + getBranches + getCommits all wrapped; listTools NOT wrapped (IN-01, acknowledged) |
| src/mcp/client.ts              | src/mcp/transport.ts                      | `createTransport` returns Streamable HTTP or SSE    | WIRED  | Fresh Client-per-attempt on fallback (Deviation 3 from 01-01)                         |
| src/storage/db.ts              | src/storage/migrations/0001_initial.sql   | `runMigrations` reads SQL and bumps user_version    | WIRED  | T1 (migrations.test.ts) proves user_version=1 after openDb                            |
| src/cli/commands/scan.ts       | src/cli/summary.ts                        | `printSummary(log, {...})` at end of scan            | WIRED  | Line 236; emits grep-friendly labels                                                  |

### Data-Flow Trace (Level 4)

| Artifact                        | Data Variable   | Source                                        | Produces Real Data | Status   |
| ------------------------------- | --------------- | --------------------------------------------- | ------------------ | -------- |
| src/cli/commands/scan.ts        | `repos`         | `listRepos(session, workspace)` over MCP tool call | Yes (integration test T1 returns 3 mock repos; real MCP proven structurally but NOT flowing — see human_verification #1) | FLOWING (under mock) / UNKNOWN (under live) |
| src/extractors/inventory.ts     | `outcome`       | `enrichRepo` → active + owner + manifests + languages + DB writes | Yes (outcome.status + outcome.error + rate429sObserved fields populated; T1–T11 integration verifies) | FLOWING |
| src/cli/summary.ts              | SummaryInput    | scan.ts computes okCount/cachedCount/failedCount/rate429s from enrichRepo outcomes | Yes (T12–T14 assert exact label format) | FLOWING |
| src/storage/scans.ts            | `ScanOutcomeCounters` | incrementCounter during loop + completeScan at end | Yes (T1 SQL query confirms status=complete+counters) | FLOWING |
| src/cli/preflight.ts            | `cap`           | `getCapabilities(db, mcpUrl)` reads mcp_capabilities table | Yes under mock; UNKNOWN in production until doctor probe run (human_verification #1) | FLOWING (mock) / UNKNOWN (live) |

### Behavioral Spot-Checks

| Behavior                                     | Command                                                                   | Result                                                             | Status |
| -------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------ |
| TypeScript strict compilation                | `npx tsc --noEmit`                                                        | exit 0                                                             | PASS   |
| Biome lint + format check                    | `npx biome check .`                                                       | "Checked 45 files in 59ms. No fixes applied." exit 0               | PASS   |
| Full test suite green                        | `npx vitest run`                                                          | 86 passed (14 files), 3.36s, exit 0                                | PASS   |
| CLI root help                                | `npx tsx bin/bitbucket-review.ts --help`                                  | lists `doctor` + `scan` subcommands, exit 0                        | PASS   |
| Scan subcommand D-02/D-03 flags              | `npx tsx bin/bitbucket-review.ts scan --help`                             | shows --workspace/--mcp-url/--active-days (default 90)/--force/--data-dir/-v/-q | PASS   |
| Doctor subcommand flags                      | `npx tsx bin/bitbucket-review.ts doctor --help`                           | shows --mcp-url/--workspace/--data-dir/--json/-v/-q                | PASS   |
| Bare invocation exits 64                     | `npx tsx bin/bitbucket-review.ts`                                         | exit 64 (prints root help)                                         | PASS   |
| scan with no flags → usage error             | `npx tsx bin/bitbucket-review.ts scan`                                    | "error: --mcp-url <url> or ROVO_MCP_URL env var is required" exit 64 | PASS   |
| doctor with no flags → usage error           | `npx tsx bin/bitbucket-review.ts doctor`                                  | "error: --mcp-url <url> or ROVO_MCP_URL env var is required" exit 64 | PASS   |
| SDK import layering                          | grep `@modelcontextprotocol/sdk` in {bin,src/cli,src/extractors,src/storage} | 0 matches                                                        | PASS   |
| better-sqlite3 layering                      | grep `better-sqlite3` in {bin,src/cli,src/extractors,src/mcp}             | 0 matches (only in src/storage/db.ts + src/storage/migrations/index.ts) | PASS   |

### Requirements Coverage

| Requirement | Source Plan | Description                                                                                                        | Status    | Evidence                                                                                               |
| ----------- | ----------- | ------------------------------------------------------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------ |
| FOUND-01    | 01-01       | Connects to Rovo MCP and authenticates via API token                                                               | SATISFIED | `src/mcp/client.ts::connect` + `createTransport`; auth delegated to transport (D-12)                   |
| FOUND-02    | 01-01       | Lists all repos in workspace                                                                                       | SATISFIED | `listRepos` with pagination loop; 6 tests in tests/mcp/client.test.ts                                  |
| FOUND-03    | 01-01       | Rate-limit aware: detects 429, reads Retry-After, retries with jitter; never silently skips                        | SATISFIED | `callToolWithRetry` with 429/503 + Retry-After + full-jitter backoff; 14 tests in rate-limit.test.ts  |
| FOUND-04    | 01-01       | Single MCP adapter module; no other module imports the SDK                                                         | SATISFIED | Layering grep confirms SDK imports only in src/mcp/{client,types,transport}.ts                         |
| FOUND-05    | 01-02       | File contents cached on disk by `{sha}:{path}`                                                                     | SATISFIED | `src/storage/cache.ts::writeFileAtomic` with tmp-then-rename + path-traversal guard; 4 tests          |
| FOUND-06    | 01-01       | SQLite WAL; schema versioned                                                                                       | SATISFIED | `PRAGMA journal_mode=wal`; user_version-driven migrations; 4 tests in migrations.test.ts              |
| FOUND-07    | 01-01       | Scan marked `complete` only after all stages; crashed scan leaves `in_progress` that does not shadow              | SATISFIED | `startScan`/`completeScan`/`latestCompleteScanId`; T9 proves crash-safe invariant (SC5)               |
| FOUND-08    | 01-02       | SHA-cache gate per repo                                                                                            | SATISFIED | `src/extractors/sha-cache.ts::shaCacheGate`; T2 confirms repo_count_cached=3 on rerun                 |
| FOUND-09    | 01-02       | CLI --workspace, --active-days (default 90), --force                                                               | SATISFIED | `scan --help` confirms all three flags + defaults                                                      |
| INV-01      | 01-02       | Per repo: name, URL, language, file count, last-commit, head_sha                                                   | SATISFIED | `RepoRecord` interface + schema columns (slug, url, primary_language, file_count, last_commit_at, head_sha) |
| INV-02      | 01-02       | Active flag based on --active-days window; default 90                                                              | SATISFIED | `src/extractors/active.ts::isActive` UTC-aware; 5 tests                                                |
| INV-03      | 01-02       | CODEOWNERS parsing + committer fallback                                                                            | SATISFIED | `src/extractors/codeowners.ts::resolveOwner` with 4-path probe (Pitfall 4) + commit fallback gated on capability |
| INV-04      | 01-02       | Manifest detection (package.json, pyproject.toml, requirements.txt, Pipfile, pom.xml, csproj, go.mod)              | SATISFIED | `src/extractors/manifests.ts::MANIFEST_FILENAMES` covers all 7 + *.csproj suffix; 5 tests             |
| INV-05      | 01-02       | SQLite directly queryable after scan                                                                               | SATISFIED | T11 opens scan.db via raw `new Database(...)` (not openDb) and runs `SELECT COUNT(*) FROM repos WHERE is_active=1` (SC4) |
| OPS-01      | 01-01       | Scan invoked manually from CLI; no scheduler                                                                       | SATISFIED | `commander` CLI-only entry; no daemon code paths                                                       |
| OPS-02      | 01-02       | Scan log shows processed repos, cache hits, per-stage timing                                                        | SATISFIED | `printSummary` includes total_repos, cache_hits, cache_misses, wall_clock_ms, fetch_stage_ms, enrich_stage_ms |
| OPS-03      | 01-02       | Cache-hit/miss summary at scan start/end                                                                           | SATISFIED | `printSummary` cache_hits/cache_misses labels at end of scan                                            |

**All 17 Phase 1 requirements SATISFIED.** No orphaned requirement IDs (every ID in ROADMAP § Phase 1 is claimed by either 01-01 or 01-02 plan frontmatter `requirements:`).

### Anti-Patterns Found

| File                                      | Line    | Pattern                                                                 | Severity | Impact                                                                                            |
| ----------------------------------------- | ------- | ----------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------- |
| src/mcp/rate-limit.ts                     | 42-44   | Retry jitter adds on TOP of Retry-After hint → waits 1–2× server-requested | Warning  | WR-01 from 01-REVIEW — inflates wall_clock_ms under load; does NOT block scan correctness         |
| tests/storage/migrations.test.ts          | 33, 70  | Hard-coded `C:\\Users\\jedan\\AppData\\Local\\Temp\\...` paths           | Warning  | WR-02 — tests only run on this specific machine; not portable to CI or other contributors        |
| tests/storage/migrations.test.ts          | 57, 79  | `require("node:fs")` inside ESM module; silent catch {} swallows ReferenceError | Warning  | WR-03 — wal/shm cleanup silently fails; test leaks temp DB files                                  |
| src/extractors/active.ts + src/mcp/client.ts | 11-13 + 256-260 | Empty-string fallback for missing last_commit_at throws later as "invalid ISO date:" | Warning  | WR-04 — misleading fetch_failed reason; edge case (new empty repos); no data loss                 |
| src/mcp/client.ts                         | 255     | Empty-string fallback for missing head_sha collides across repos in SHA-cache gate | Warning  | WR-05 — multiple empty-SHA repos would share `cache//` paths; bounded by slug match in copyRepoForward |
| src/cli/flags.ts                          | 35-42   | resolveActiveDays has no upper bound; Number.MAX_SAFE_INTEGER breaks active-flag math | Warning  | WR-06 — unrealistic in practice; cheap fix deferred                                               |
| src/storage/migrations/index.ts           | 18-27   | db.transaction() uses default DEFERRED; concurrent openDb calls can race | Warning  | WR-07 — WAL mitigates; solo-use CLI rare; confusing SQLITE_BUSY if doctor+scan run concurrently   |

All 7 warnings are **acknowledged in 01-REVIEW.md** (status: issues_found, 7 warnings / 9 info / 0 critical). None block the Phase 1 goal. The user should decide (human_verification #3) whether to fix before Phase 2 or defer.

**No blocker anti-patterns.** No TODO/FIXME/placeholder stubs found in production code. 0 critical findings in code review.

### Human Verification Required

1. **Live Rovo MCP doctor probe** — Day 1 VALIDATE EARLY gate NOT run (no credentialed endpoint).
   - Test: `ROVO_MCP_URL=<live> ROVO_WORKSPACE=<slug> npx tsx bin/bitbucket-review.ts doctor --json`
   - Expected: JSON matrix with concrete max_depth_supported / head_sha_location / commit_enumeration values; mcp_capabilities row persisted; exit 0
   - Why human: Requires a real Atlassian token + Rovo MCP endpoint. If max_depth_supported=FAIL, Plan 01-02's preflight will abort scan with exit 2 and a follow-up plan must implement `src/mcp/rest-fallback.ts` per D-18.

2. **End-to-end live scan (SC1+SC2+SC4)** — Integration tests use in-memory MCP transport, not the real Rovo MCP response shapes.
   - Test: Run scan twice back-to-back; verify repo_count_cached == total_repos on second run; verify `sqlite3 <path>/scan.db "SELECT COUNT(*) FROM repos WHERE is_active=1"` returns >0.
   - Expected: first run exit 0 + repo_count_ok > 0; second run exit 0 + cache_hits == total_repos.
   - Why human: Confirms defensive MCP-response parsers in `src/mcp/client.ts::parseRepoListResult` / `parseTreeResult` handle real `mainbranch.target.hash` / directory-listing shape drift.

3. **Code review gap triage (7 warnings)** — Decide whether to fix now or defer to Phase 2.
   - Notable portability risk: WR-02+WR-03 (hard-coded `C:\\Users\\jedan` in migrations.test.ts + CJS `require` in ESM) will fail test runs on any other machine; this is the most actionable finding.
   - WR-01 (retry jitter) is a mathematical/behavioral deviation but not a correctness bug.
   - WR-04+WR-05 (empty-string fallbacks for last_commit_at / head_sha) would only bite on brand-new or archived repos.

### Gaps Summary

No blocking gaps. The phase goal is achieved under the integration-test harness, and all success criteria map 1:1 to passing tests (SC1→T1, SC2→T2, SC3→T4+T5, SC4→T11, SC5→T9). All 17 requirements are covered. Layering holds. TSC, Biome, and Vitest all exit 0.

**The `human_needed` status reflects two intentional deferrals, both acknowledged in the plan summaries:**

1. The Day 1 MCP capability probe was explicitly deferred with a rationale ("no credentialed Rovo server available to the executor") and a clear follow-up path: the user runs `doctor --json` post-merge, and the scan preflight aborts with an actionable error if `max_depth_supported=FAIL`. D-18 REST fallback is NOT speculatively written.
2. The code review produced 7 warnings that don't block the Phase 1 goal but have varying levels of future-proofing value. The user should triage before Phase 2 begins.

Neither deferral reduces the programmatic verification score. If the user is comfortable accepting both deferrals, this phase can move to `passed` without further work.

---

_Verified: 2026-04-20T03:10:00Z_
_Verifier: Claude (gsd-verifier)_
