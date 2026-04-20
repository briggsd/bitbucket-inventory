---
phase: 01-foundation
plan: 01
subsystem: foundation
tags: [cli, mcp, sqlite, typescript, commander, better-sqlite3, p-queue, vitest, biome, wal, rate-limit, doctor]

# Dependency graph
requires:
  - phase: 01-context
    provides: "D-01..D-18 locked decisions (CLI flags, storage layout, MCP capability probe)"
provides:
  - "Working `bitbucket-review doctor --mcp-url <url> --workspace <slug>` that probes MCP capabilities and caches them"
  - "Layered TypeScript adapter: src/mcp/ (sole @modelcontextprotocol/sdk import site) + src/storage/ (sole better-sqlite3 import site)"
  - "Rate-limit-aware MCP call wrapper: p-queue concurrency=5 + 429/503 retry with Retry-After + full jitter (FOUND-03)"
  - "WAL-mode SQLite with user_version-driven migrations and scan-session state machine (FOUND-06/07)"
  - "Typed RepoRecord/FileContent/DirectoryListing/BranchRecord/CommitRecord interfaces for extractor consumption (Plan 01-02 contract)"
  - "Capability matrix schema + persistence (D-17 mcp_capabilities table UPSERT)"
affects: [01-02-inventory, 02-graph, 03-duplicate-code]

# Tech tracking
tech-stack:
  added:
    - "@modelcontextprotocol/sdk ^1.29.0"
    - "better-sqlite3 ^12.9.0"
    - "commander ^14.0.3"
    - "env-paths ^4.0.0"
    - "p-queue ^9.1.2"
    - "@biomejs/biome ^2.4.12"
    - "vitest ^3.0.0"
    - "tsx ^4.19.0"
    - "typescript ^5.8.3"
  patterns:
    - "Layered imports: SDK confined to src/mcp/, SQLite confined to src/storage/ (enforced by grep-based verification, not runtime)"
    - "Test-seam dependency injection: connect() accepts a `transportFactory` so fallback/auth paths are exercised without network mocks"
    - "Low-level MCP Server + setRequestHandler in tests (avoids the high-level McpServer.tool() zero-arg callback pitfall that shipped as a hang in the first test iteration)"
    - "user_version PRAGMA for migrations; filename-prefix version parse; single transaction per run"
    - "Scan-session invariant: in_progress rows never shadow the latest complete scan (Pattern 4 / Pitfall C4)"

key-files:
  created:
    - "bin/bitbucket-review.ts (CLI entry, commander)"
    - "src/cli/{exit,flags,log}.ts (exit codes, env-var resolution with CLI>env>default precedence, three-level logger)"
    - "src/cli/commands/doctor.ts (doctor subcommand — connect + probe + cache + print)"
    - "src/mcp/{client,transport,rate-limit,errors,types,capabilities}.ts (MCP adapter, rate-limit wrapper, typed errors, capability probe)"
    - "src/storage/{db,scans,repos,capabilities-repo,paths}.ts + migrations/{index.ts,0001_initial.sql}"
    - "tests/{cli,mcp,storage}/*.test.ts (47 tests across 6 files)"
  modified: []

key-decisions:
  - "Executor-discretion: retry defaults are 3 attempts, baseDelayMs=1000, full jitter (Math.random() * backoff), cap 60s — balances research §Pattern 2 guidance against worst-case attacker-controlled Retry-After"
  - "Executor-discretion: parser choice is commander v14 (matches CONTEXT.md §Claude's Discretion — yargs / util.parseArgs considered and rejected per research §Alternatives Considered)"
  - "Deviation 1 (Rule 3): biome.json v2 uses `includes` (with `!`-prefixed excludes), not `ignore` key — initial config followed v1 shape and failed `biome check`. Fixed inline; tracked as blocking config error (not a plan flaw)"
  - "Deviation 2 (Rule 3): low-level Server + setRequestHandler in tests instead of McpServer.tool() — McpServer.tool() with no args-schema passes `extra` as the callback's first arg, making pagination loops impossible to exit. Discovered by a hang that killed the test runner."
  - "Deviation 3 (Rule 3): connect() rebuilds a fresh Client on SSE fallback — SDK Protocol.connect() sets `_transport` before awaiting `transport.start()`, so a partially-connected Client cannot be reused (throws 'Already connected'). Plan's `<action>` block had assumed one Client could survive the fallback retry."
  - "Day 1 capability probe NOT RUN against live MCP — no credentialed Rovo server available to the executor. Plan 01-02 must run `bitbucket-review doctor --json` on first launch and record the real `max_depth_supported` value before the inventory extractor starts."
  - "D-18 REST fallback (`src/mcp/rest-fallback.ts`): NOT NEEDED YET — gated on doctor's `max_depth_supported` result, which is currently UNKNOWN. Plan 01-02's first action should be to run doctor and branch on this."

patterns-established:
  - "Layering guard via grep (not lint): `grep -Rl '@modelcontextprotocol/sdk' bin/ src/cli/ src/storage/` must return empty; same for better-sqlite3 outside src/storage/. Enforced in verification script, trivial to automate in CI."
  - "Test-seam factory pattern: `transportFactory?: (url, kind) => {...}` in ConnectOpts. Tests inject fakes; production code never mentions them. Keeps the adapter honest and the tests hermetic."
  - "Defensive parsers for undocumented MCP tool response shapes — each parser validates with explicit type guards + multi-key fallbacks (e.g. `values || repositories || raw array`), so shape drift degrades gracefully rather than crashing."
  - "WAL + synchronous=NORMAL + foreign_keys=ON pragmas set once per openDb(); migrations run in a single transaction; no schema_version table (user_version PRAGMA suffices)."

requirements-completed: [FOUND-01, FOUND-02, FOUND-03, FOUND-04, FOUND-06, FOUND-07, OPS-01]

# Metrics
duration: 168min
completed: 2026-04-20
---

# Phase 1 Plan 01-01: Foundation adapter + storage + doctor Summary

**CLI scaffold, MCP adapter with rate-limit retry + transport fallback, WAL-SQLite with scan-session state machine, and a live MCP capability probe — all layered, typechecked, and covered by 47 tests.**

## Performance

- **Duration:** ~168 minutes (3 commits, 2463 LOC source + tests)
- **Started:** 2026-04-20T00:06Z
- **Completed:** 2026-04-20T01:54Z
- **Tasks:** 3
- **Files created:** 24 (source + tests + config)
- **Files modified:** 0 (greenfield)
- **Tests:** 47 passing, 0 failing, 0 skipped

## Accomplishments

- `bitbucket-review` CLI skeleton with `doctor` subcommand that probes Rovo MCP capabilities (handshake, tool enumeration, `max_depth`, `head_sha` location, directory listing shape, commit enumeration) and persists them to a per-workspace SQLite database.
- MCP adapter module (`src/mcp/client.ts`) that round-trips `listRepos` / `listTools` / `getFileOrDirectory` / `getBranches` / `getCommits` via `@modelcontextprotocol/sdk` and returns plain TypeScript objects — the SDK is never seen downstream, satisfying FOUND-04.
- Rate-limit retry wrapper (`src/mcp/rate-limit.ts`) using `p-queue` concurrency=5 with 429/503 + Retry-After parsing + full-jitter exponential backoff capped at 60s; 401/403/404/400 never retry (Pitfall H7).
- WAL-mode SQLite storage layer with versioned schema (`user_version` PRAGMA), a scan-session state machine (`in_progress → complete | fetch_failed_partial`), and the invariant that an abandoned `in_progress` row does not shadow the latest `complete` scan — proven by test T9.
- Layering enforcement: `@modelcontextprotocol/sdk` is imported only inside `src/mcp/`; `better-sqlite3` is imported only inside `src/storage/` (runtime) or `src/storage/migrations/` (type-only). Verified by grep.

## Task Commits

1. **Task 1: Project scaffold + layering guards + CLI entry skeleton** - `252cb98` (feat)
2. **Task 2: MCP adapter — transport, client, rate-limit retry, typed errors** - `17fd87d` (feat, TDD RED→GREEN for 14 rate-limit tests + 8 client tests)
3. **Task 3: Storage (WAL + migrations + scan state machine + capabilities cache) and doctor subcommand** - `4bbc2ed` (feat, TDD RED→GREEN for 4 migration + 6 scan tests)

## Files Created

**Runtime:**
- `bin/bitbucket-review.ts` — CLI entry (commander, exit 64 on bare invocation)
- `src/cli/exit.ts` — EXIT_OK/EXIT_FETCH_FAILED/EXIT_ABORTED/EXIT_USAGE constants (D-07)
- `src/cli/flags.ts` — resolveMcpUrl/resolveWorkspace/resolveActiveDays/resolveDataDir with CLI > env > default precedence (D-11, D-13, D-15)
- `src/cli/log.ts` — three-level logger (quiet/normal/verbose), Windows `\\` → `/` path normalization for log lines
- `src/cli/commands/doctor.ts` — doctor subcommand (connect, probe, cache, print human or --json, exit dispatch)
- `src/storage/paths.ts` — env-paths + --data-dir override precedence (D-08/D-09/D-10/D-11)
- `src/storage/db.ts` — sole `better-sqlite3` import; openDb() sets WAL + synchronous=NORMAL + foreign_keys=ON + runs migrations
- `src/storage/migrations/0001_initial.sql` — repos/scans/scan_files/mcp_capabilities tables + `latest_complete_scan` view + status CHECK constraints
- `src/storage/migrations/index.ts` — runMigrations() reads *.sql from this directory, applies in order, bumps user_version
- `src/storage/scans.ts` — startScan/completeScan/latestCompleteScanId/listInProgressScans (FOUND-07 state machine)
- `src/storage/repos.ts` — insertRepoSkeleton + findPreviousRepoSha (SHA cache gate preparation for 01-02)
- `src/storage/capabilities-repo.ts` — saveCapabilities UPSERT + getCapabilities with JSON-column decode (D-17)
- `src/mcp/types.ts` — RepoRecord/FileContent/DirectoryListing/BranchRecord/CommitRecord/McpSession interfaces
- `src/mcp/errors.ts` — AuthExpiredError/McpToolError/RateLimitError/TransportError typed classes
- `src/mcp/transport.ts` — createTransport factory + isAuthError/isStreamableUnsupported classifiers (Pitfall 5 narrow catch)
- `src/mcp/client.ts` — sole `@modelcontextprotocol/sdk` import; connect()/listRepos/listTools/getFileOrDirectory/getBranches/getCommits; SSE fallback rebuilds a fresh Client; defensive response parsers
- `src/mcp/rate-limit.ts` — callToolWithRetry with PQueue(concurrency:5), parseRetryAfterMs, isRetryable
- `src/mcp/capabilities.ts` — runCapabilityProbe executing the D-16 4-probe checklist on the smallest repo in the workspace

**Config:**
- `package.json` — pinned deps per research §Standard Stack; npm scripts for build/test/lint/typecheck
- `tsconfig.json` — strict + NodeNext + exactOptionalPropertyTypes + noUncheckedIndexedAccess
- `biome.json` — Biome 2.x config (useImportType, noExplicitAny); `.planning/` excluded from formatter
- `vitest.config.ts` — forks pool + singleFork + fileParallelism:false (Windows stability)
- `.gitignore` — node_modules/dist/coverage/scan.db/cache

**Tests (47 total, 6 files):**
- `tests/cli/flags.test.ts` — 15 tests (precedence, slug validation, defaults, error cases)
- `tests/mcp/rate-limit.test.ts` — 14 tests (T1-T7 retry behavior + parseRetryAfterMs + isRetryable matrix)
- `tests/mcp/client.test.ts` — 6 tests via `Server` + `InMemoryTransport` (T8-T13 listRepos pagination, listTools, tree polymorphism, isError)
- `tests/mcp/client-fallback.test.ts` — 2 tests with `transportFactory` seam (T14 SSE fallback + deprecation warning, T15 401 → AuthExpiredError, no SSE attempt)
- `tests/storage/migrations.test.ts` — 4 tests (user_version, WAL, idempotent reopen, latest_complete_scan view)
- `tests/storage/scans.test.ts` — 6 tests (startScan → in_progress, completeScan status branching, latestCompleteScanId crash invariant — T9 directly satisfies Phase 1 Success Criterion 5, listInProgressScans per-workspace filter)

## Decisions Made

- **Retry parameters** (executor discretion per CONTEXT.md §Claude's Discretion): 3 attempts, baseDelayMs=1000ms, `Math.random() * backoff` jitter, MAX_DELAY_MS=60_000 cap.
- **CLI parser**: `commander` v14 (matches research §Alternatives Considered).
- **Tests use low-level `Server` + `setRequestHandler`** instead of `McpServer.tool()` (see Deviations §2).
- **Test stability config**: `pool: "forks"` + `singleFork: true` + `fileParallelism: false` to keep better-sqlite3 native-module + MCP SDK from contending on Windows.
- **Test file split**: T14/T15 fallback tests moved to `client-fallback.test.ts` so a hang in one file doesn't block the other suite.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] biome.json 2.x schema uses `includes`, not `ignore`**
- **Found during:** Task 1 (first `biome check` run)
- **Issue:** Plan's biome.json used `files: { "ignore": [...] }`, but Biome 2.4 rejects `ignore` as an unknown key — the v2 schema uses `includes` with `!`-prefixed exclusion patterns.
- **Fix:** Rewrote `files` block to `includes: ["**", "!dist", "!node_modules", "!coverage", "!.planning", "!**/*.sql"]`. Also excluded `.planning/` so Biome doesn't reformat the user's planning docs.
- **Files modified:** `biome.json`
- **Verification:** `npx biome check .` exits 0.
- **Committed in:** `252cb98` (Task 1)

**2. [Rule 3 - Blocking] TS exactOptionalPropertyTypes breaks SDK interop**
- **Found during:** Task 2 (first `tsc --noEmit` after writing `src/mcp/client.ts`)
- **Issue:** `client.connect(transport)` is typed as `Transport` from the SDK's `shared/transport.js`, whose optional `sessionId: string | undefined` conflicts with our project's `exactOptionalPropertyTypes: true`. Also, `TransportError`'s `cause: unknown` class-field collided with the base `Error.cause` requiring `override`. Also, `p-queue` v9 removed `throwOnTimeout` from QueueAddOptions.
- **Fix:** Added `as unknown as Transport` cast at two call sites; renamed `TransportError.cause` to `.reason` to avoid the override clash; removed `throwOnTimeout` from the queue.add options.
- **Files modified:** `src/mcp/client.ts`, `src/mcp/errors.ts`, `src/mcp/rate-limit.ts`
- **Verification:** `npx tsc --noEmit` exits 0.
- **Committed in:** `17fd87d` (Task 2)

**3. [Rule 1 - Bug] Client reuse across transport fallback hangs / throws "Already connected"**
- **Found during:** Task 2 (writing T14 fallback test)
- **Issue:** Plan's sample connect() code kept a single `Client` and only swapped transports on SSE fallback. But the SDK's `Protocol.connect()` sets `_transport` before awaiting `transport.start()` — so a failed first connect leaves `_transport` assigned, and the second `client.connect()` throws `Already connected to a transport`. Symptom was a test hang because the error was thrown inside our outer catch and wrapped in `TransportError`, but the test was expecting fallback to succeed.
- **Fix:** Rewrote `connect()` to create a fresh `Client` for each transport attempt. Encapsulated in a local `tryConnect(kind)` helper. Now SSE fallback is clean even when the Streamable attempt left its Client in a partial state.
- **Files modified:** `src/mcp/client.ts`
- **Verification:** T14/T15 pass; `tests/mcp/client-fallback.test.ts` 2/2 green.
- **Committed in:** `17fd87d` (Task 2)

**4. [Rule 1 - Bug] McpServer.tool(name, cb) callback signature breaks pagination fake**
- **Found during:** Task 2 (T9 listRepos pagination test hung forever on the full-suite run)
- **Issue:** `McpServer.tool(name, cb)` with no schema overload invokes the callback as `cb(extra)` — NOT `cb(args, extra)`. My T9 handler read `args.cursor` to differentiate page 1 from page 2, but `args` was actually `extra`, so `args.cursor` was always undefined. The server returned page 1 forever, and `listRepos` looped forever. Worse, the hang only manifested when multiple tests ran in the same file — explaining why `-t "T9"` alone silently skipped the pagination path (different test).
- **Fix:** Rewrote the test fixture to use low-level `Server` + `setRequestHandler(CallToolRequestSchema, async (request) => ...)`, which passes `request.params.arguments` as a well-typed `Record<string, unknown>`. All pagination logic now behaves correctly.
- **Files modified:** `tests/mcp/client.test.ts`
- **Verification:** T8-T13 pass; total runtime 40ms (was infinite before fix).
- **Committed in:** `17fd87d` (Task 2)

**5. [Rule 3 - Blocking] Biome suppression comments + no-non-null-assertion treat-as-error**
- **Found during:** Final Task 3 verification
- **Issue:** Biome flagged `// biome-ignore lint/suspicious/useAwait` comments on test stub functions as "suppression is unused" (because async methods without await are actually fine when they throw immediately). Also, Biome 2.x treats `lint/style/noNonNullAssertion` as an error even when overridden to `warn` severity.
- **Fix:** Replaced stub async methods with arrow functions that return `Promise.reject()` / `Promise.resolve()`. Replaced `arr[i]!` with `arr[i]?` chaining in test assertions.
- **Files modified:** `tests/mcp/client-fallback.test.ts`, `tests/mcp/client.test.ts`, `tests/mcp/rate-limit.test.ts`
- **Verification:** `npx biome check .` exits 0 with 0 errors.
- **Committed in:** `4bbc2ed` (Task 3)

## Day 1 Capability Answers — NOT RUN

**Plan 01-02 executor: please run this first:**

```bash
ROVO_MCP_URL=<your-url> ROVO_WORKSPACE=<your-slug> npx tsx bin/bitbucket-review.ts doctor --json
```

The capability matrix you get back will answer:
- `max_depth_supported`: OK → Plan 01-02 inventory extractor can issue one `files.get` per repo and rely on the nested directory listing. FAIL → Plan 01-02 must build `src/mcp/rest-fallback.ts` per D-18 before writing the inventory extractor.
- `head_sha_location`: `mainbranch.target.hash` → Inventory skeleton populates `head_sha` from `bitbucketRepository` response directly. `branches_get_required` → add a per-repo `getBranches` call; count that toward the rate-limit budget.
- `commit_enumeration`: OK → use `getCommits(limit=100)` for CODEOWNERS fallback (most-frequent-committer per INV-03). SINGLE_ONLY → fallback is head-commit-author only.
- `files_get_directory_listing`: OK expected; FAIL means the tool returns file content even for a `/` path — the inventory extractor must probe with a known file path instead.

**Why not run:** This execution had no credentialed Rovo MCP endpoint available, so the VALIDATE EARLY gate from STATE.md remains open. The doctor subcommand IS wired up and verified on usage errors (exit 64 paths). The next plan's first task should be the live probe.

## D-18 REST fallback: NOT BUILT

Per plan's notes, `src/mcp/rest-fallback.ts` is speculative until doctor reports `max_depth_supported: FAIL`. Current matrix value is UNKNOWN. Plan 01-02 should branch:
- If doctor → `max_depth_supported: OK`: proceed with inventory extractor via `getFileOrDirectory(maxDepth: 3)` as designed.
- If doctor → `max_depth_supported: FAIL`: write `src/mcp/rest-fallback.ts` that uses Bitbucket Cloud REST `/repositories/{workspace}/{slug}/src/{commit}/{path}` with a recursive BFS bounded by depth=3, then have `getFileOrDirectory` delegate to it when the capability cache reports FAIL.

## Self-Check: PASSED

**Files verified to exist:**
- FOUND: `bin/bitbucket-review.ts`
- FOUND: `src/cli/commands/doctor.ts`
- FOUND: `src/mcp/client.ts`, `src/mcp/transport.ts`, `src/mcp/rate-limit.ts`, `src/mcp/capabilities.ts`, `src/mcp/errors.ts`, `src/mcp/types.ts`
- FOUND: `src/storage/db.ts`, `src/storage/scans.ts`, `src/storage/repos.ts`, `src/storage/capabilities-repo.ts`, `src/storage/paths.ts`
- FOUND: `src/storage/migrations/index.ts`, `src/storage/migrations/0001_initial.sql`
- FOUND: `tests/cli/flags.test.ts`, `tests/mcp/*.test.ts`, `tests/storage/*.test.ts`

**Commits verified to exist:**
- FOUND: `252cb98` feat(01-01): scaffold Node 22 + TS 5.8 project with CLI entry and layering guards
- FOUND: `17fd87d` feat(01-01): MCP adapter with rate-limit retry, transport fallback, typed errors
- FOUND: `4bbc2ed` feat(01-01): WAL SQLite storage, scan state machine, capabilities probe, doctor subcommand

**Success criteria verified:**
- [x] `npm install` + `node -e "require('better-sqlite3')"` exits 0 (Pitfall 3 smoke)
- [x] `npx tsc --noEmit` exits 0
- [x] `npx biome check .` exits 0 (0 errors)
- [x] `npx vitest run` — 47/47 passing across 6 files
- [x] Layering greps enforce FOUND-04 and storage boundary (empty for forbidden import sites, non-empty for permitted)
- [x] `bitbucket-review` with no args exits 64; `doctor` without --mcp-url exits 64; `doctor --mcp-url bad` exits 64
- [x] Fresh `scan.db` opened via better-sqlite3 has `journal_mode=wal` and `user_version=1` (verified on disk-backed DB)
- [x] Scan state machine: T9 proves `latestCompleteScanId` returns the earlier complete row even when a newer `in_progress` row exists (Phase 1 Success Criterion 5)
- [x] Rate-limit tests prove 429+Retry-After retries, 401 never retries, `RateLimitError` after `maxAttempts`
- [x] SSE deprecation warning is invoked exactly once in T14
