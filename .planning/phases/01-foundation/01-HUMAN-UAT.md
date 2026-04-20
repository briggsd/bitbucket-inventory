---
status: partial
phase: 01-foundation
source: [01-VERIFICATION.md]
started: 2026-04-20T07:31:00Z
updated: 2026-04-20T07:31:00Z
---

## Current Test

[awaiting human testing — requires credentialed Rovo MCP endpoint]

## Tests

### 1. Day 1 Rovo MCP capability probe (live)
expected: `node bin/bitbucket-review.ts doctor --mcp-url <your-rovo-url> --json` connects via Streamable HTTP, enumerates `bitbucketRepository` + `bitbucketRepoContent` tools, probes `max_depth` / `depth` / recursive parameter, and prints a capability matrix. Probe outcomes are persisted to the `mcp_capabilities` SQLite table.
result: [pending]
rationale: RESEARCH.md §Open Questions Q1–Q4 are answered by this probe. If `max_depth_supported === "FAIL"`, D-18 REST fallback must be built before Phase 2 package graph extraction can fetch recursive file trees.

### 2. End-to-end live scan
expected: `node bin/bitbucket-review.ts scan --workspace <your-workspace-slug>` writes a `status='complete'` scan record, enumerates all repos, populates metadata (language, owner, active flag, manifests), caches file contents under `%APPDATA%\bitbucket-review\<workspace>\cache\<sha[0:2]>\<sha>\<path>`, and prints the D-05 summary. Re-running skips repos whose `head_sha` is unchanged.
result: [pending]
rationale: Integration tests cover the same flow with an in-memory MCP transport. Live run validates Rovo response-shape parsers against the real Bitbucket Cloud data, confirms Windows path handling, and exercises the rate-limit retry layer against actual 429 responses.

### 3. Code review warning triage
expected: Review `.planning/phases/01-foundation/01-REVIEW.md` (7 warnings, 9 info). At minimum, decide whether to fix: WR-01 (retry jitter doubles Retry-After delay), WR-02/WR-03 (hardcoded Windows path + CJS `require` in ESM in `tests/storage/migrations.test.ts` — breaks portability for any CI runner or contributor other than this machine), WR-07 (migration transaction should be `.immediate()` to avoid race on concurrent `openDb` calls).
result: [pending]
rationale: Fix command: `/gsd-code-review-fix 1`. WR-02/WR-03 specifically block cross-machine CI; WR-01 masks production retry misbehavior because tests use `retry-after: "0"`.

## Summary

total: 3
passed: 0
issues: 0
pending: 3
skipped: 0
blocked: 0

## Gaps
