---
phase: 01-foundation
plan: 02
subsystem: foundation
tags: [cli, scan, inventory, extractors, codeowners, manifests, sha-cache, preflight, integration-tests, sqlite, mcp]

# Dependency graph
requires:
  - phase: 01-foundation/01
    provides: "MCP adapter, WAL-SQLite storage, capability cache, doctor subcommand, CLI scaffolding"
provides:
  - "Working `bitbucket-review scan --workspace <slug> --mcp-url <url>` satisfying all 5 Phase 1 ROADMAP success criteria"
  - "Inventory extractors: active flag (INV-02), CODEOWNERS ownership + committer fallback (INV-03), manifest detection (INV-04), primary-language heuristic (INV-01), SHA-cache gate (FOUND-08)"
  - "Atomic file-content cache writer (FOUND-05) — cache/{sha[0:2]}/{sha}/{path} with tmp-then-rename and a path-traversal guard (T-02-01)"
  - "D-17 startup preflight against cached capabilities with actionable error pointing at `bitbucket-review doctor`"
  - "D-05 end-of-scan summary — grep-friendly labels (OPS-02, OPS-03)"
  - "AuthExpired mid-scan handling: 401 translated to AuthExpiredError inside the rate-limit wrapper, orchestrator maps to exit 2 (Pitfall H7)"
  - "Integration test harness (InMemoryTransport-style fake session) that exercises all Phase 1 success criteria"
affects: [02-graph, 03-duplicate-code]

# Tech tracking
tech-stack:
  added:
    - "codeowners-utils ^1.0.2"
  patterns:
    - "Test-seam `connectFactory` on runScan(): integration tests inject a fake McpSession without going through commander or a real transport"
    - "Extractor observer pattern: detectManifests / resolveOwner / getFileOrDirectory accept an optional `onRetryAttempt: () => void` so callers count 429s across retry boundaries without global state"
    - "Per-repo db.transaction wrapping markFetchFailed+incrementCounter pairs — partial crashes leave consistent rows (not half-updated counters)"
    - "401-to-AuthExpiredError translation at the rate-limit wrapper boundary so mid-scan auth expiry is a typed, distinguishable signal (not raw {status:401})"
    - "codeowners-utils `parse()` returns entries reversed; we walk once to find the last-match-wins rule for the root `/` scope"

key-files:
  created:
    - "src/extractors/active.ts (16 LOC) — INV-02 isActive with UTC semantics"
    - "src/extractors/codeowners.ts (120 LOC) — resolveOwner + last-match-wins root lookup"
    - "src/extractors/manifests.ts (77 LOC) — detectManifests + deriveFlagsFromEntries"
    - "src/extractors/languages.ts (17 LOC) — derivePrimaryLanguage"
    - "src/extractors/sha-cache.ts (23 LOC) — shaCacheGate"
    - "src/extractors/inventory.ts (182 LOC) — enrichRepo orchestrator"
    - "src/cli/preflight.ts (47 LOC) — runPreflight (D-17)"
    - "src/cli/summary.ts (38 LOC) — printSummary (D-05)"
    - "src/cli/commands/scan.ts (255 LOC) — registerScanCommand + runScan"
    - "src/storage/cache.ts (46 LOC) — writeFileAtomic + cachedFileExists (FOUND-05)"
    - "tests/extractors/active.test.ts (5 tests) — T1..T5"
    - "tests/extractors/codeowners.test.ts (5 tests) — T6..T10"
    - "tests/extractors/manifests.test.ts (5 tests) — T11..T15"
    - "tests/extractors/languages.test.ts (3 tests) — T16..T18"
    - "tests/storage/cache.test.ts (4 tests) — T19..T22"
    - "tests/storage/repos.test.ts (3 tests) — T23..T25"
    - "tests/cli/scan.test.ts (11 tests) — T1..T11 integration (SC1..SC5)"
    - "tests/cli/summary.test.ts (3 tests) — T12..T14"
  modified:
    - "bin/bitbucket-review.ts — replace TODO(Plan 01-02) with registerScanCommand(program)"
    - "src/storage/repos.ts — add updateRepoEnrichment, markFetchFailed, copyRepoForward, listReposForScan"
    - "src/storage/scans.ts — add incrementCounter with ScanCounter literal-union (T-02-07)"
    - "src/mcp/rate-limit.ts — 401→AuthExpiredError translation + onRetryAttempt observer (Pitfall H7 fix, Rule 2)"
    - "src/mcp/client.ts::getFileOrDirectory — thread onRetryAttempt through"
    - "package.json / package-lock.json — add codeowners-utils ^1.0.2"
    - "tests/mcp/rate-limit.test.ts T4 — assertion updated to AuthExpiredError (was raw 401)"

key-decisions:
  - "Deviation 1 (Rule 2): Plan 01-01's rate-limit wrapper propagated raw 401 errors; Phase 1 Pitfall H7 mandates a distinguishable auth-expiry signal so the scan orchestrator can exit 2 instead of 1. Fixed inline in callToolWithRetry; one existing test updated to match the correct behaviour."
  - "Deviation 2 (design discretion): counter for successful-retry 429s needed threading through the client. Chose an opt-in `onRetryAttempt` callback on RetryOpts over a module-level AsyncLocalStorage — simpler, no concurrency pitfalls, only the inventory path that cares passes it."
  - "Deviation 3 (scope): codeowners.ts 404-probe catch-all swallowed AuthExpiredError. Fixed to bubble it up; otherwise a 401 mid-CODEOWNERS-probe would be interpreted as 'next probe' instead of aborting the scan."
  - "runScan export is the test entry point, not an internal. The commander .action handler is a thin wrapper; tests call runScan directly with a connectFactory seam. This dodges commander's process.exit side-effects entirely."
  - "detectManifests now re-exports a pure `deriveFlagsFromEntries(entries)` helper. Kept the original function shape for the 5 existing unit tests; the helper is used where the orchestrator pre-fetches the tree for observer reasons."
  - "T10 invalid-slug test exercises the revalidateSlug=true seam rather than going through commander; the commander path calls resolveWorkspace() before runScan() and returns 64 identically. Both paths share the same validator in src/cli/flags.ts."

requirements-completed: [FOUND-05, FOUND-08, FOUND-09, INV-01, INV-02, INV-03, INV-04, INV-05, OPS-02, OPS-03]

# Metrics
duration: 17min
completed: 2026-04-20
---

# Phase 1 Plan 01-02: Inventory extractor + scan subcommand Summary

**Working `bitbucket-review scan` end-to-end: preflights cached MCP capabilities, enumerates repos, enriches each with active/owner/manifests/language, warms the atomic file-content cache for manifest files, short-circuits unchanged repos via the SHA-cache gate, tolerates per-repo fetch failures with correct exit-code contract, and aborts on mid-scan auth expiry — all covered by integration tests against the five Phase 1 ROADMAP success criteria.**

## Performance

- **Duration:** ~17 minutes (2 commits, 2459 LOC source + tests)
- **Tasks:** 2
- **Files created:** 18 (10 source + 8 test)
- **Files modified:** 7 (bin/*, storage/*, mcp/*, package.json, 1 existing test updated)
- **Tests:** 86 passing, 0 failing (47 inherited from Plan 01-01 + 39 new)

## Accomplishments

- `bitbucket-review scan` satisfies **all 5 Phase 1 ROADMAP success criteria** under automated integration tests (SC1–SC5 mapped 1:1 to tests T1, T2, T4+T5, T11, T9 in `tests/cli/scan.test.ts`).
- Atomic file-content cache (`src/storage/cache.ts`): `cache/{sha[0:2]}/{sha}/{path}` via tmp-then-rename with a cross-platform path-traversal guard that rejects `..` and absolute segments (T-02-01).
- D-17 startup preflight reads the `mcp_capabilities` cache populated by Plan 01-01's `doctor`; missing cache → exit 2 with a message pointing the user at `bitbucket-review doctor --mcp-url <url> --workspace <slug>`.
- D-18 REST fallback is gated on a file-existence check of `src/mcp/rest-fallback.{ts,js}`; it is NOT built in Plan 01-02. If the user's real doctor probe returns `max_depth_supported: FAIL`, a future plan drops in `rest-fallback.ts` and preflight stops aborting.
- CODEOWNERS probe order (Pitfall 4) is exact: `.bitbucket/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS`, `.github/CODEOWNERS`; last-match-wins for the root scope via `codeowners-utils.parse()` reversed-list scan.
- SHA-cache gate + `copyRepoForward`: second scan against unchanged repos shows `repo_count_cached=3, repo_count_ok=0` (test T2 / SC2). `--force` flips that back to `repo_count_ok=3, repo_count_cached=0` (T3).
- 429 handling: 3× 429 → `fetch_status='fetch_failed'`, scan ends `fetch_failed_partial`, exit 1 (T4 / SC3a). 2× 429 + success → `fetch_status='ok'`, `rate_limit_429s>=2` via the new `onRetryAttempt` observer (T5 / SC3b).
- Auth-expiry mid-scan: 401 during `files.get` is now translated to `AuthExpiredError` inside `callToolWithRetry` (was a raw-error propagation bug in Plan 01-01); orchestrator maps it to exit 2, sets `error_summary='auth expired mid-scan'`, and leaves unprocessed repos at `fetch_status='pending'` (T7 / Pitfall H7).
- D-05 summary output is grep-friendly: `total_repos:`, `cache_hits:`, `cache_misses:`, `fetch_failed:`, `rate_limit_429s:`, `wall_clock_ms:`, etc. No ANSI, no box characters (T12–T14).
- INV-05 queryability proven by T11: the test opens `scan.db` via a raw `new Database(path, { readonly: true })` — NOT through our `openDb()` — and runs `SELECT COUNT(*) FROM repos WHERE is_active=1`.
- Crash-recovery invariant (Phase 1 Success Criterion 5, T9): an `in_progress` row between two complete scans does not shadow the prior complete row returned by `latestCompleteScanId`.

## Task Commits

1. **Task 1: Extractors + atomic file cache + storage gateway extensions** — `ff911e5` (feat, TDD RED→GREEN for 25 tests across 6 files)
2. **Task 2: Scan orchestrator + CLI wire-up + integration tests** — `efc46d7` (feat, TDD RED→GREEN for 14 tests in 2 files; also fixes Plan 01-01's 401-propagation bug per Rule 2)

## Test Matrix — Phase 1 Success Criteria

| Success Criterion                                 | Test ID in `tests/cli/scan.test.ts` | Assertion Summary                                                              |
| ------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------ |
| SC1 — Connect, fetch, write complete scan record  | T1                                  | scan.status='complete', repo_count_ok=3, exit 0                                |
| SC2 — SHA-cache skip on rerun                     | T2                                  | Second scan: repo_count_cached=3, repo_count_ok=0                              |
| SC3a — 429 retry + fetch_failed marker            | T4                                  | 3× 429 → beta fetch_status='fetch_failed', scan status='fetch_failed_partial', exit 1 |
| SC3b — 429 recovery                               | T5                                  | 2× 429 + success → fetch_status='ok', rate_limit_429s≥2                        |
| SC4 — SQLite directly queryable via raw better-sqlite3 | T11                            | `new Database(path, {readonly: true})` + `SELECT COUNT(*) FROM repos WHERE is_active=1` returns >0 |
| SC5 — Crash leaves in_progress without shadowing  | T9                                  | in_progress row between two completes → latestCompleteScanId returns prior complete, never the aborted one |

Additional gates proven by tests:
- T3: `--force` bypasses SHA cache.
- T6: Missing `mcp_capabilities` row → exit 2, message references `bitbucket-review doctor`.
- T7: AuthExpired mid-scan → exit 2 (not 1), error_summary contains 'auth', remaining repos at `fetch_status='pending'`.
- T8: Empty workspace → scan completes, repo_count_ok=0, exit 0.
- T10: Invalid workspace slug `foo/../bar` → exit 64.
- T12–T14: D-05 grep-friendly output, failed_repos block only when failedCount>0, no ANSI escapes.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 — Missing critical functionality] 401 mid-call was not translating to AuthExpiredError**

- **Found during:** Task 2 (T7 integration test — expected exit 2, got exit 1)
- **Issue:** Plan 01-01's `callToolWithRetry` correctly refused to retry 401, but propagated the raw `{status: 401}` error. The inventory orchestrator's generic catch handler treated this as a normal fetch_failed (exit 1), contradicting Pitfall H7 which requires "fail loudly" on auth expiry. If a Rovo MCP token expires mid-scan, the correct behaviour is to abort with exit 2 (aborted), NOT proceed to the next repo and exit 1 (partial failure). Otherwise a user with an expired token sees every remaining repo as a fetch_failed and can't distinguish "auth problem" from "rate limit problem".
- **Fix:** Added `is401()` check inside `callToolWithRetry`'s catch; throws `AuthExpiredError` before the retry/non-retry branching. Also guarded the two `catch` blocks in `src/extractors/codeowners.ts` (the 404-probe catchall and the commit-fallback catchall) to re-throw AuthExpiredError instead of swallowing it.
- **Files modified:** `src/mcp/rate-limit.ts`, `src/extractors/codeowners.ts`, `tests/mcp/rate-limit.test.ts` (T4 updated).
- **Verification:** T7 passes (exit 2); T4 passes with new assertion.
- **Committed in:** `efc46d7` (Task 2).

**2. [Rule 2 — Missing critical functionality] Successful-retry 429 count was lost**

- **Found during:** Task 2 (T5 failed — rate_limit_429s=0 when it should be ≥2)
- **Issue:** The plan's behaviour says "2× 429 + success → rate_limit_429s=2", but `callToolWithRetry` only threw `RateLimitError` on final exhaustion, so successful retries left no trace. The orchestrator's accounting (via `err.attempts` on RateLimitError) only fired on failure.
- **Fix:** Added `onRetryAttempt?: () => void` to `RetryOpts` — called once per retryable-but-not-fatal attempt. Threaded through `getFileOrDirectory`, then through `detectManifests` and `resolveOwner`. `enrichRepo` installs a single observer that increments both the per-repo `rate429s` counter and the per-scan `rate_limit_429s` column in one place.
- **Files modified:** `src/mcp/rate-limit.ts`, `src/mcp/client.ts`, `src/extractors/manifests.ts`, `src/extractors/codeowners.ts`, `src/extractors/inventory.ts`.
- **Verification:** T5 passes; T4 (failure path) still increments via `err.attempts` unchanged.
- **Committed in:** `efc46d7` (Task 2).

**3. [Rule 3 — Blocking] biome noImplicitAnyLet + TS exactOptionalPropertyTypes friction**

- **Found during:** Task 2 (final `biome check` + `tsc --noEmit` pass)
- **Issue:** `let repos;` in the scan orchestrator is implicit-any under Biome; fake FakeMcp's injectAuthFailOn/injectToolFailOn as `?:` optional broke `exactOptionalPropertyTypes: true`. Also biome auto-fixer moved imports around, which needs a `--write` pass to settle.
- **Fix:** Typed `let repos: Awaited<ReturnType<typeof listRepos>>`; changed test's FakeMcp/state to `string | undefined` explicit; ran `npx biome check --write --unsafe .` to clean unused imports + auto-sort.
- **Files modified:** `src/cli/commands/scan.ts`, `tests/cli/scan.test.ts`.
- **Verification:** `npx biome check .` exits 0; `npx tsc --noEmit` exits 0.
- **Committed in:** `efc46d7` (Task 2).

## Day 1 Capability Answers — STILL NOT RUN

Plan 01-01 noted the VALIDATE EARLY doctor probe was not run against a live Rovo MCP server (no credentialed endpoint available to the executor). Plan 01-02 inherits the same constraint:

- `max_depth_supported`: **UNKNOWN**. The scan subcommand's preflight assumes `OK`. If a real doctor run on the user's endpoint reports `FAIL`, the scan aborts with an actionable message; a future plan can drop in `src/mcp/rest-fallback.ts` to complete D-18.
- `head_sha_location`: **UNKNOWN**. `listRepos` parser already falls back from `mainbranch.target.hash` to `head_sha`/`branches.get`, so either capability value yields a working scan.
- `commit_enumeration`: **UNKNOWN**. `resolveOwner` skips the commit fallback when the cached value is `SINGLE_ONLY` (T9 proves the skip; T8 proves the happy path).
- `files_get_directory_listing`: **UNKNOWN**. Preflight does not gate on this; `detectManifests` gracefully degrades when the response has no entries (T14).

**User should run, post-merge:**

```bash
ROVO_MCP_URL=<your-url> ROVO_WORKSPACE=<your-slug> \
  npx tsx bin/bitbucket-review.ts doctor --json
ROVO_MCP_URL=<your-url> ROVO_WORKSPACE=<your-slug> \
  npx tsx bin/bitbucket-review.ts scan
# Second run should show cache_hits == total_repos:
ROVO_MCP_URL=<your-url> ROVO_WORKSPACE=<your-slug> \
  npx tsx bin/bitbucket-review.ts scan
# INV-05 queryability check:
sqlite3 "$APPDATA/bitbucket-review/<workspace>/scan.db" \
  "SELECT slug, primary_language, last_commit_at, is_active FROM repos
   WHERE scan_id = (SELECT id FROM latest_complete_scan);"
```

## D-18 REST fallback: STILL NOT BUILT

Preflight checks `existsSync(src/mcp/rest-fallback.{ts,js})` once the capability matrix says `max_depth_supported === "FAIL"`. Until the user runs doctor and confirms that result, the fallback module is speculative code and remains unwritten per CONTEXT.md §D-18.

## Manifest File Coverage Observed

Because no real workspace was scanned, manifest coverage is only exercised by unit-test fixtures. `MANIFEST_FILENAMES` covers: `package.json`, `pyproject.toml`, `requirements.txt`, `Pipfile`, `pom.xml`, `go.mod`, plus `*.csproj` suffix-match. Coverage is trivially extensible in a later phase; the tests T11–T15 pin the filename set so a regression would fail.

## Self-Check: PASSED

**Files verified to exist:**
- FOUND: `src/extractors/active.ts`, `src/extractors/codeowners.ts`, `src/extractors/manifests.ts`, `src/extractors/languages.ts`, `src/extractors/sha-cache.ts`, `src/extractors/inventory.ts`
- FOUND: `src/cli/preflight.ts`, `src/cli/summary.ts`, `src/cli/commands/scan.ts`
- FOUND: `src/storage/cache.ts`
- FOUND: `tests/extractors/active.test.ts`, `tests/extractors/codeowners.test.ts`, `tests/extractors/manifests.test.ts`, `tests/extractors/languages.test.ts`
- FOUND: `tests/storage/cache.test.ts`, `tests/storage/repos.test.ts`
- FOUND: `tests/cli/scan.test.ts`, `tests/cli/summary.test.ts`

**Commits verified to exist:**
- FOUND: `ff911e5` feat(01-02): extractors, atomic file cache, and storage gateway extensions
- FOUND: `efc46d7` feat(01-02): scan orchestrator, preflight, summary, and integration tests

**Success criteria verified:**
- [x] `npx tsc --noEmit` exits 0
- [x] `npx biome check .` exits 0
- [x] `npx vitest run` — 86/86 passing across 14 files (47 from Plan 01-01 + 39 new)
- [x] Layering greps: `@modelcontextprotocol/sdk` not in `src/extractors/` or `src/cli/`; `better-sqlite3` still confined to `src/storage/db.ts` + type-only in migrations
- [x] `bitbucket-review scan` with no args exits 64 and mentions `--mcp-url`
- [x] `bitbucket-review scan --workspace test --mcp-url http://mock --data-dir $TMP` without a prior doctor run exits 2 with `Run: bitbucket-review doctor --mcp-url http://mock --workspace <slug>`
- [x] `bitbucket-review scan --help` shows all D-02/D-03 flags
- [x] T9 proves `latestCompleteScanId` returns the earlier complete row when a newer `in_progress` row exists (SC5)
- [x] T11 opens scan.db via raw `new Database()` (not through `openDb`) and successfully runs `SELECT COUNT(*) FROM repos WHERE is_active=1` (SC4)
- [x] No stub patterns — every piece of code is wired end-to-end under integration tests
- [x] No TODO(Plan 01-02) markers remain
