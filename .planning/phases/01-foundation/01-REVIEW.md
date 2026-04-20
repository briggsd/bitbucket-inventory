---
phase: 01-foundation
reviewed: 2026-04-19T00:00:00Z
depth: standard
files_reviewed: 36
files_reviewed_list:
  - bin/bitbucket-review.ts
  - biome.json
  - package.json
  - tsconfig.json
  - vitest.config.ts
  - src/cli/commands/doctor.ts
  - src/cli/commands/scan.ts
  - src/cli/exit.ts
  - src/cli/flags.ts
  - src/cli/log.ts
  - src/cli/preflight.ts
  - src/cli/summary.ts
  - src/extractors/active.ts
  - src/extractors/codeowners.ts
  - src/extractors/inventory.ts
  - src/extractors/languages.ts
  - src/extractors/manifests.ts
  - src/extractors/sha-cache.ts
  - src/mcp/capabilities.ts
  - src/mcp/client.ts
  - src/mcp/errors.ts
  - src/mcp/rate-limit.ts
  - src/mcp/transport.ts
  - src/mcp/types.ts
  - src/storage/cache.ts
  - src/storage/capabilities-repo.ts
  - src/storage/db.ts
  - src/storage/migrations/0001_initial.sql
  - src/storage/migrations/index.ts
  - src/storage/paths.ts
  - src/storage/repos.ts
  - src/storage/scans.ts
  - tests/cli/flags.test.ts
  - tests/cli/scan.test.ts
  - tests/cli/summary.test.ts
  - tests/extractors/active.test.ts
  - tests/extractors/codeowners.test.ts
  - tests/extractors/languages.test.ts
  - tests/extractors/manifests.test.ts
  - tests/mcp/client-fallback.test.ts
  - tests/mcp/client.test.ts
  - tests/mcp/rate-limit.test.ts
  - tests/storage/cache.test.ts
  - tests/storage/migrations.test.ts
  - tests/storage/repos.test.ts
  - tests/storage/scans.test.ts
findings:
  critical: 0
  warning: 7
  info: 9
  total: 16
status: issues_found
---

# Phase 1: Code Review Report

**Reviewed:** 2026-04-19
**Depth:** standard
**Files Reviewed:** 36 (8 CLI, 6 extractors, 6 MCP, 7 storage, 13 tests/config)
**Status:** issues_found

## Summary

Phase 1 (foundation) is well-structured: clean layering between CLI / extractors / MCP adapter / storage, typed error boundaries, prepared statements everywhere, workspace-slug validation, path-traversal guard in the cache, WAL + FK pragmas, and a well-considered state machine for crash recovery. Test coverage of the headline success criteria (SC1–SC5, T1–T25) is strong.

The auth-boundary requirement (D-12: CLI never handles tokens) is respected — no code path reads, logs, or persists tokens; auth lives entirely inside MCP SDK transports.

Issues found are concentrated in three areas:

1. **Retry/backoff math** — additive jitter on top of `Retry-After` hint effectively doubles the server-requested delay (Warning, WR-01).
2. **Test portability** — `tests/storage/migrations.test.ts` contains hard-coded `C:\Users\jedan\...` paths and uses CJS `require()` inside an ESM module (Warning, WR-02 + WR-03).
3. **Defensive handling of malformed MCP responses** — an empty `last_commit_at` or empty `head_sha` from the MCP server is not explicitly validated at the parse boundary; downstream throws are caught by `enrichRepo` but surface as confusing per-repo failures (Warning, WR-04 + WR-05).

No critical bugs or security vulnerabilities were found. Layering rules hold (SDK import confined to `src/mcp/`; `better-sqlite3` confined to `src/storage/db.ts`). Migration atomicity and prepared-statement hygiene are sound.

## Warnings

### WR-01: Retry jitter doubles the server-requested Retry-After delay

**File:** `src/mcp/rate-limit.ts:42-44`
**Issue:** The jitter formula adds full random backoff on top of the backoff itself, giving a wait range of `[hint, 2*hint]` when `Retry-After` is provided:

```ts
const backoff = hint ?? base * 2 ** attempt;
const jitter = Math.random() * backoff;
const delay = Math.min(backoff + jitter, MAX_DELAY_MS);
```

When the server returns `Retry-After: 30`, the actual sleep is 30–60 s, which both wastes scan time and contradicts the header's semantics (earliest retry time, not a suggested backoff unit). For the no-hint branch, this is "additive jitter" (range `backoff`..`2*backoff`), not the documented "full jitter" pattern (range `0`..`backoff`) commonly cited for thundering-herd avoidance.

This does not cause incorrectness — retries still succeed — but it does inflate `wall_clock_ms` under load. The T2/T5 rate-limit tests use `retry-after: "0"` and pass either way, so the regression isn't caught.

**Fix:** Treat `Retry-After` as a floor, and use full jitter only when there is no hint:

```ts
const exp = Math.min(base * 2 ** attempt, MAX_DELAY_MS);
const delay = hint ?? Math.random() * exp;
lastRetryAfter = hint;
await sleep(Math.min(delay, MAX_DELAY_MS));
```

If you want the hint plus a small de-correlation component, cap the added jitter (e.g., `hint + Math.random() * Math.min(hint, 1000)`) rather than `hint + Math.random() * hint`.

---

### WR-02: Hard-coded Windows user path in migrations test

**File:** `tests/storage/migrations.test.ts:33,70`
**Issue:** Two tests hard-code `C:\\Users\\jedan\\AppData\\Local\\Temp\\bbr-test-...` for the physical DB path. This will fail on:

- Any machine whose current user is not `jedan`.
- Any non-Windows CI runner.
- Any contributor other than the original author.

Line 33:
```ts
const path = `C:\\Users\\jedan\\AppData\\Local\\Temp\\bbr-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`;
```

Line 70 has the same pattern. The existing cache tests (`tests/storage/cache.test.ts`) already demonstrate the correct portable pattern using `mkdtempSync(join(tmpdir(), "brv-..."))`.

**Fix:**
```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// inside each test:
const dir = mkdtempSync(join(tmpdir(), "bbr-test-"));
const path = join(dir, "test.db");
// ...later, clean up with rmSync(dir, { recursive: true, force: true })
```

---

### WR-03: CommonJS `require()` inside ESM module in migrations test

**File:** `tests/storage/migrations.test.ts:57,79`
**Issue:** `package.json` declares `"type": "module"`, so every `.ts` file is treated as ESM. Inside the cleanup blocks:

```ts
const fs = require("node:fs");
fs.unlinkSync(path);
```

`require` is not defined in ESM; this relies on a transformer (tsx / vitest) providing a shim. It will throw `ReferenceError: require is not defined` in a pure Node ESM run, and the silent `catch {}` swallows it — meaning the `.db-wal` / `.db-shm` files are leaking every test run, and any future `require` cleanup attempt will fail undetected.

**Fix:** Import `node:fs` at the top of the file (already imported on line 4 for `unlinkSync` isn't present — add it). Or switch to `rmSync({ recursive, force })` on the parent temp dir, which handles wal/shm implicitly:

```ts
import { rmSync } from "node:fs";
// ...in finally:
rmSync(dir, { recursive: true, force: true });
```

This also resolves WR-02 in the same edit.

---

### WR-04: `isActive` throws on empty `last_commit_at`, surfacing as opaque per-repo failure

**File:** `src/extractors/active.ts:11-13` + `src/extractors/inventory.ts:136`
**Issue:** `parseRepoListResult` in `src/mcp/client.ts:256-260` falls back to `""` when `mainbranch.target.date`, `updated_on`, and `last_commit_at` are all missing:

```ts
last_commit_at:
  stringField(mainTarget, "date") ??
  stringField(rec, "updated_on") ??
  stringField(rec, "last_commit_at") ??
  "",
```

`isActive("", ...)` then throws `invalid ISO date:` (empty). The throw bubbles into `enrichRepo`'s outer catch, which marks the repo `fetch_failed` with the message "invalid ISO date: ". Operator-facing summary then shows `fetch_failed: invalid ISO date` — confusing, because the MCP call itself succeeded and the real problem is upstream data quality.

For a newly-created repo with no commits, Bitbucket Cloud can legitimately return no mainbranch target. Classifying such repos as "fetch_failed" also bumps `rate_limit_429s` counters incorrectly (no — that only happens on `RateLimitError`, so this is a reporting-only issue).

**Fix:** In `src/mcp/client.ts` parseRepoListResult, either (a) skip repos without a valid date with a logged warning, or (b) leave `last_commit_at` as `null` and teach `isActive` to return `false` for `null`:

```ts
// active.ts
export function isActive(
  lastCommitIso: string | null,
  activeDays: number,
  nowMs: number = Date.now(),
): boolean {
  if (!lastCommitIso) return false;
  const parsed = Date.parse(lastCommitIso);
  if (!Number.isFinite(parsed)) {
    throw new Error(`invalid ISO date: ${lastCommitIso}`);
  }
  // ...
}
```

And change the `RepoRecord.last_commit_at` type to `string | null`.

---

### WR-05: Empty `head_sha` collides across repos in SHA-cache gate

**File:** `src/mcp/client.ts:255` + `src/extractors/sha-cache.ts:22`
**Issue:** Same fallback pattern for `head_sha`:

```ts
head_sha: stringField(mainTarget, "hash") ?? stringField(rec, "head_sha") ?? "",
```

If two repos in the same workspace both have missing mainbranch targets (empty repos, archived repos that Bitbucket still returns), both get `head_sha = ""`. The SHA-cache gate in `findPreviousRepoSha` then matches `"" === ""` and treats the second repo's cache-hit as valid — copying forward the FIRST empty-SHA repo's row (wrong slug? no, slug is also checked — but enrichment data would be stale).

More importantly: `copyRepoForward` is looked up by slug AND by `latestCompleteScanId`, so the cross-contamination is bounded. But the cache write path (`writeFileAtomic({ sha: "", ...})`) would produce `cache//` / (empty shard) / (empty sha) paths, which collide across all empty-SHA repos.

**Fix:** Validate `head_sha` at the parse boundary. If missing, mark the repo `fetch_failed` with a clear message ("repo has no head_sha — empty repository?") and skip enrichment:

```ts
// In client.ts parseRepoListResult, after building the record:
if (!headSha) {
  // log + skip, or emit a WarningRepoRecord that enrichRepo recognises
}
```

Or at minimum, short-circuit in `shaCacheGate`:
```ts
if (!args.newHeadSha) return { hit: false, priorHeadSha: null };
```

---

### WR-06: `resolveActiveDays` has no upper bound, allowing numerical overflow

**File:** `src/cli/flags.ts:35-42`
**Issue:** The validation rejects `<= 0` and non-finite values but accepts arbitrarily large `N`. `isActive` then computes `nowMs - activeDays * 86_400_000`; for `activeDays = Number.MAX_SAFE_INTEGER` the multiplication exceeds `2^53` and loses precision, making the active-flag computation silently wrong.

Practical failure isn't realistic for a CLI, but the bounds check is cheap:

**Fix:**
```ts
if (!Number.isFinite(n) || n <= 0 || n > 36_500) {
  throw new Error(`invalid active-days: ${raw} (must be 1..36500)`);
}
```

100 years is a reasonable sentinel.

---

### WR-07: Migration runner uses default deferred transaction; race possible across processes

**File:** `src/storage/migrations/index.ts:18-27`
**Issue:** `db.transaction()` in better-sqlite3 defaults to `BEGIN DEFERRED`. If two processes simultaneously call `openDb()` on a fresh DB, both can enter the migration transaction concurrently, one read-locks and the other starts reading, then both try to `INSERT` — second one hits `SQLITE_BUSY`. Under WAL mode this is less severe (readers and writers don't block), but the `PRAGMA user_version = 1` write inside both transactions is still a race.

For a solo-use CLI, concurrent invocations are rare but not impossible (e.g., `doctor` and `scan` run back-to-back via a script). The failure mode is a confusing SQLite error mid-migration.

**Fix:** Use an immediate transaction so one process acquires the reserved lock upfront:

```ts
const tx = db.transaction(() => { /* ... */ });
tx.immediate();   // better-sqlite3 supports .deferred()/.immediate()/.exclusive()
```

Or wrap the whole runner in an `exclusive` variant since migrations are DDL-heavy:

```ts
const exclusive = db.transaction(() => { /* ... */ }).exclusive();
exclusive();
```

## Info

### IN-01: `listTools` does not use the retry wrapper; `listRepos` does

**File:** `src/mcp/client.ts:83-96` vs `src/mcp/client.ts:101-120`
**Issue:** `listTools` calls `session.client.listTools(...)` directly; `listRepos`, `getFileOrDirectory`, `getBranches`, `getCommits` all go through `callToolWithRetry`. If the MCP server rate-limits `tools/list` (uncommon but possible during doctor-probe storms), the doctor probe fails hard on a 429. Since doctor is one-shot and the probe is early-fail-is-fine, this is Info not Warning.

**Fix (optional):** Wrap the pagination loop in `callToolWithRetry` for symmetry.

---

### IN-02: `pickOwnerForRoot` comment describes reverse-order iteration, but code iterates forward

**File:** `src/extractors/codeowners.ts:90-94`
**Issue:** Comment says "codeowners-utils `parse()` returns entries in reverse order... we want the rule that wins for a root-scope lookup `/`, so we walk the reversed list". The code is:

```ts
const entries = parse(text);
for (const e of entries) {
  if (e.pattern === "*" || e.pattern === "/" || e.pattern === "/*") {
    // ...returns first match
  }
}
```

This iterates the already-reversed list in natural (forward) order and returns the first hit. The observable behavior matches the comment's intent (last-match-wins for sequential CODEOWNERS scan) because `parse()` already reversed. But a reader expecting a reverse walk will be confused, and if `codeowners-utils` ever changes its ordering contract, this silently inverts.

**Fix:** Assert the library's ordering with a short explanatory comment, or consume the unreversed entries and walk from the end:

```ts
// Guard against upstream behavior change: walk right-to-left explicitly.
const entries = parse(text);
for (let i = entries.length - 1; i >= 0; i--) {
  const e = entries[i];
  if (e && (e.pattern === "*" || ...)) { /* ... */ }
}
```

---

### IN-03: `cache_hit` path skips `scan_files` manifest — Phase 2 will need to reconstruct

**File:** `src/extractors/inventory.ts:57-71`
**Issue:** On a SHA-cache hit, `copyRepoForward` clones the `repos` row but `scan_files` rows (from schema line 66 — `scan_id, repo_id, path, ref_sha, ...`) are not copied. Phase 2 queries joining `scan_files` on a cache-hit row will return empty. Phase 1 doesn't query `scan_files` for reports, so this is latent — flagging for Phase 2 awareness.

**Fix (defer to Phase 2):** Either copy matching `scan_files` rows in `copyRepoForward`, or rewrite Phase 2 queries to look up scan_files via `latest_complete_scan` JOIN when the current scan row is `cache_hit`.

---

### IN-04: `latest_complete_scan` view is defined but unused by production code

**File:** `src/storage/migrations/0001_initial.sql:28-30` + `src/storage/repos.ts:37-43`
**Issue:** The migration defines a view:

```sql
CREATE VIEW latest_complete_scan AS
  SELECT * FROM scans WHERE status = 'complete'
  ORDER BY started_at DESC LIMIT 1;
```

But `findPreviousRepoSha` and `latestCompleteScanId` both re-implement the subquery inline. The view is only used by test T4/T11 and the comment claim "backs the SHA-cache gate lookup (Pattern 5)".

**Fix:** Either (a) use the view in gateways (one source of truth — migrations guarantee the view is always present) or (b) drop the view and remove the migration comment that advertises it.

---

### IN-05: `parseTreeResult` base64 heuristic can misclassify short UTF-8 text as base64

**File:** `src/mcp/client.ts:312-316`
**Issue:**
```ts
buf =
  /^[A-Za-z0-9+/=\n\r]+$/.test(bytesField) && bytesField.length > 0
    ? Buffer.from(bytesField, "base64")
    : Buffer.from(bytesField, "utf8");
```

A small plain-text file like `README` (6 chars, all alphanumeric) matches the regex and will be decoded as base64 → garbled bytes. Same for `test123`, `abc`, `12345678` (8-char word like `password`). All of these are valid base64 alphabets.

This is the standard "sniff base64 by alphabet" trap. Bitbucket's content API returns a `content_encoding` field (REST convention), but the Rovo MCP wrapper may or may not expose it — the code comments the response shape as `[ASSUMED]`.

**Fix:** Prefer an explicit encoding field if present, else require a base64-length-multiple-of-4 AND padding check AND a structural hint (e.g., content is >100 chars to reduce alphabet collisions on short text):

```ts
function looksLikeBase64(s: string): boolean {
  if (s.length < 16) return false; // short strings ambiguous
  if (s.length % 4 !== 0) return false;
  return /^[A-Za-z0-9+/]+=*$/.test(s);
}
```

Or thread the encoding hint from the parsed payload (`payload.encoding === "base64"`).

---

### IN-06: `incrementCounter` identifier interpolation relies on TS union for SQL safety — good, but worth a comment pointing to the type

**File:** `src/storage/scans.ts:96-98`
**Issue:** The function interpolates `counter` directly into SQL (`UPDATE scans SET ${counter} = ${counter} + ?`), which is normally a SQL-injection red flag. The existing comment above explains the union-type constraint, and this is safe as written. Defensive note: a runtime check (whitelist) would harden the code against accidental future callers that cast through `any`:

```ts
const ALLOWED: ReadonlySet<ScanCounter> = new Set([
  "repo_count_ok", "repo_count_failed", "repo_count_cached", "rate_limit_429s",
]);
if (!ALLOWED.has(counter)) throw new Error(`invalid counter: ${counter}`);
```

Low-priority — existing TS type is sufficient for current call sites.

---

### IN-07: `normalizePath` log helper regex may mis-tokenize quoted text

**File:** `src/cli/log.ts:17-21`
**Issue:**
```ts
return msg.replace(/[A-Za-z]:\\[^\s"']*/g, (match) => match.replace(/\\/g, "/"));
```

The exclusion set `[^\s"']` allows matching across `)`, `,`, etc. A log message like `scanning C:\foo\bar, ready` would convert to `scanning C:/foo/bar, ready` — correct. But `error: C:\foo\bar;baz;` becomes `error: C:/foo/bar;baz;` — fine. The edge case: Unix paths containing a drive-letter-like substring, e.g., `loaded A:\tmp\x` inside a log with backslash escapes from Windows output — the regex would strip them. Low-impact, mostly benign, but worth noting.

**Fix (optional):** Anchor to a word boundary before the drive letter:

```ts
return msg.replace(/\b[A-Za-z]:\\[^\s"',;)]*/g, ...);
```

---

### IN-08: `listInProgressScans` is informational-only — no cleanup path

**File:** `src/cli/commands/scan.ts:122-129`
**Issue:** The current behavior (warn, don't prune) matches the docstring "No auto-prune". But there is also no `--clean-stale` flag, no `bitbucket-review scans prune` subcommand, and no documentation link in the warning text. Operators will accumulate in_progress rows indefinitely. Defer a prune command to a future phase, but the warning should tell the user what to do:

**Fix:**
```ts
log.warn(
  `found ${stale.length} in_progress scan(s) (ids: ${stale.map((s) => s.id).join(", ")}) ` +
  `from prior crashed runs — not auto-pruned. ` +
  `Inspect with: sqlite3 <scan.db> "SELECT * FROM scans WHERE status='in_progress'"`,
);
```

---

### IN-09: `package.json` `build` script embeds Node one-liner; fragile and Windows-shell-sensitive

**File:** `package.json:13`
**Issue:**
```json
"build": "tsc && node -e \"require('node:fs').cpSync('src/storage/migrations','dist/src/storage/migrations',{recursive:true,filter:(p)=>!p.endsWith('.ts')})\""
```

Escaped double-quotes inside a JSON string, inside a shell string, inside `node -e`. This works under bash and cmd but is hard to read, hard to diff, and breaks if `tsc` output changes path conventions. Prefer a small copy script:

**Fix:** Create `scripts/copy-migrations.mjs`:

```js
import { cpSync } from "node:fs";
cpSync("src/storage/migrations", "dist/src/storage/migrations", {
  recursive: true,
  filter: (p) => !p.endsWith(".ts"),
});
```

Then: `"build": "tsc && node scripts/copy-migrations.mjs"`.

---

_Reviewed: 2026-04-19_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: standard_
