---
phase: 01-foundation
fixed_at: 2026-04-19T00:00:00Z
review_path: .planning/phases/01-foundation/01-REVIEW.md
iteration: 1
findings_in_scope: 7
fixed: 7
skipped: 0
status: all_fixed
---

# Phase 1: Code Review Fix Report

**Fixed at:** 2026-04-19
**Source review:** `.planning/phases/01-foundation/01-REVIEW.md`
**Iteration:** 1

**Summary:**

- Findings in scope: 7 (0 Critical, 7 Warning; Info deferred per `fix_scope=critical_warning`)
- Fixed: 7
- Skipped: 0

All seven warnings were fixed. Post-fix verification: `npx tsc --noEmit`, `npx biome check .`, and the full `npx vitest run` (86/86 tests) all pass.

## Fixed Issues

### WR-01: Retry jitter doubles the server-requested Retry-After delay

**Files modified:** `src/mcp/rate-limit.ts`
**Commit:** `84809b8`
**Applied fix:** Changed the backoff to treat `Retry-After` as a floor — when a hint is present, sleep exactly that long (capped at `MAX_DELAY_MS`). When no hint is present, use full jitter (`Math.random() * exp`) over the exponential backoff rather than additive jitter. Added a block comment explaining the policy. All 14 rate-limit tests still pass.

### WR-02 / WR-03: Hard-coded Windows user path + CJS `require()` in ESM migrations test

**Files modified:** `tests/storage/migrations.test.ts`
**Commit:** `e8c6dc0`
**Applied fix:** Single atomic fix addresses both findings. Replaced hardcoded `C:\Users\jedan\AppData\Local\Temp\...` paths in T2 and T3 with `mkdtempSync(join(tmpdir(), "bbr-test-"))` (portable across users/OSes). Replaced the in-place `require("node:fs")` + `unlinkSync` + silent `catch {}` cleanup blocks with a top-of-file `import { mkdtempSync, rmSync } from "node:fs"` and `rmSync(dir, { recursive: true, force: true })` in `finally`, which sweeps the DB file plus `-wal` / `-shm` sidecars in one call. All 4 migration tests pass.

### WR-04: `isActive` throws on empty `last_commit_at`

**Files modified:** `src/mcp/types.ts`, `src/mcp/client.ts`, `src/extractors/active.ts`
**Commit:** `d51e06a`
**Applied fix:** Three-file atomic change:

1. `RepoRecord.last_commit_at` typed as `string | null` (with explanatory comment).
2. `parseRepoListResult` in `client.ts` drops the `?? ""` fallback and propagates `null` for missing dates.
3. `isActive(lastCommitIso: string | null, ...)` returns `false` up-front for `null` — a legitimate "no data" signal — while still throwing on malformed (non-null but unparseable) strings so real data bugs still surface.

TypeScript compiles cleanly; all 86 tests still pass (the existing active-flag tests use real ISO strings and the null path is an additive widening, not a behavior change on existing inputs).

### WR-05: Empty `head_sha` collides across repos in SHA-cache gate

**Files modified:** `src/extractors/sha-cache.ts`
**Commit:** `03808e8`
**Applied fix:** Added an early `if (!args.newHeadSha) return { hit: false, priorHeadSha: null }` short-circuit in `shaCacheGate`. This ensures repos with a missing upstream head_sha never match any prior empty-SHA row (and never trigger the `cache//` path collision in `writeFileAtomic`). The gate falls through to the normal enrichment path, which fails loudly downstream rather than silently copying forward stale data.

### WR-06: `resolveActiveDays` has no upper bound

**Files modified:** `src/cli/flags.ts`
**Commit:** `47d72c4`
**Applied fix:** Tightened the validation predicate from `!Number.isFinite(n) || n <= 0` to `!Number.isFinite(n) || n <= 0 || n > 36_500`, and updated the error message to `invalid active-days: ${raw} (must be 1..36500)`. 100 years is well beyond any reasonable use while keeping `n * 86_400_000` comfortably inside `Number.MAX_SAFE_INTEGER`. Existing test expecting `/invalid active-days/` regex still passes.

### WR-07: Migration runner uses default deferred transaction

**Files modified:** `src/storage/migrations/index.ts`
**Commit:** `2d44324`
**Applied fix:** Changed `tx()` to `tx.immediate()` so the migration transaction acquires a RESERVED lock up front rather than waiting for the first write. This makes concurrent-process migrations (e.g., `doctor` and `scan` running back-to-back from a script) safe — the second process blocks on the busy-timeout retry rather than racing on `PRAGMA user_version`. Added an explanatory block comment. All 4 migration tests still pass.

## Skipped Issues

None.

---

_Fixed: 2026-04-19_
_Fixer: Claude (gsd-code-fixer)_
_Iteration: 1_
