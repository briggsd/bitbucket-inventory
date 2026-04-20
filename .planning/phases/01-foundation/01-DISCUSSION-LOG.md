# Phase 1: Foundation - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-04-19
**Phase:** 01-foundation
**Areas discussed:** CLI ergonomics, Storage & cache location, Config & secrets flow, Pre-flight MCP validation

---

## Gray Area Selection

| Area | Description | Selected |
|------|-------------|----------|
| CLI ergonomics | Invocation shape, progress display, partial-scan failure UX | ✓ |
| Storage & cache location | Where scan.db and file cache live; per-workspace isolation | ✓ |
| Config & secrets flow | How the Atlassian token / MCP endpoint are loaded; persistent defaults | ✓ |
| Pre-flight validation for MCP risks | How Day 1 research flags (max_depth, Streamable HTTP) are addressed | ✓ |

**User choice:** "accept recommendations for all" — delegated all four areas to recommended defaults. Rationale below for each.

---

## CLI Ergonomics

### Invocation shape
| Option | Pros | Cons | Selected |
|--------|------|------|----------|
| Single command with flags | Simpler surface; no dispatcher | Mixes scan + diagnostics in one entry; harder to grow | |
| Subcommands (scan, doctor, [query deferred]) | Natural homes for scan vs diagnostics; extensible; industry convention | Tiny dispatcher overhead | ✓ |
| Interactive TUI | Polished feel | Overkill for solo CLI; scripting-hostile | |

**Selected:** Subcommands — `bitbucket-review scan` (primary) and `bitbucket-review doctor`. `query` deferred because INV-05 guarantees direct SQLite queryability.
**Rationale:** the `doctor` subcommand is the natural host for the Day 1 max_depth + transport probe; separating it from `scan` keeps the scan path lean and makes failures diagnostic-friendly.

### Progress display
| Option | Pros | Cons | Selected |
|--------|------|------|----------|
| Silent, summary at end | Clean; script-friendly | No visibility during 10-min scan | |
| Plain line-per-repo with -v/-q modifiers | Simple; grep-friendly; scales with flag verbosity | Slightly noisier by default | ✓ |
| TUI progress bar (cli-progress/ink) | Polished feel | ANSI noise in logs; extra dep; overkill for solo tool | |
| Structured JSON logs | Machine-parseable | Unfriendly for the solo-use case | |

**Selected:** Plain line-per-repo with `-v` / `-q` modifiers.
**Rationale:** a 10-minute scan needs visibility. Plain lines satisfy OPS-02 (human-readable log) directly and stay scriptable. `-v` for debugging, `-q` for CI-ish invocations later.

### Partial-scan failure UX
| Option | Pros | Cons | Selected |
|--------|------|------|----------|
| Abort scan on first unrecoverable failure | Maximally cautious | One bad repo wastes 10 minutes of work for 199 good ones | |
| Continue, mark fetch_failed, non-zero exit | Preserves partial data; FOUND-03 compliant; script-friendly exit code | Requires clear summary so user notices failures | ✓ |
| Retry-all, summarize, exit 0 | Forgiving | Hides failures; automation treats broken scans as clean | |

**Selected:** Continue + mark `fetch_failed` + non-zero exit.
**Rationale:** FOUND-03 already forbids silent skipping. Non-zero exit is the right contract even for a solo tool — cheap to implement, valuable if the tool is ever scripted. Re-run with `--force` retries.

---

## Storage & Cache Location

| Option | Pros | Cons | Selected |
|--------|------|------|----------|
| Project-local (`./data/`) | Easy to see; no cross-directory state | Polluted CWD; breaks when running from arbitrary dirs; conflates source repo and scan data | |
| CWD (`./scan.db`) | Zero ceremony | Extremely accident-prone; scans from different dirs produce different DBs | |
| XDG / env-paths user data dir | Standard; cross-platform; no CWD pollution | Less visible at a glance (offset by doctor output printing the path) | ✓ |
| Fully configurable, no default | Maximum flexibility | Burden on user every invocation | |

**Selected:** XDG/env-paths default, per-workspace subdirectory, `--data-dir` override.
**Rationale:** user is on Windows 11 and likely to run the tool from arbitrary directories; a stable, platform-correct user-data dir is the convention. Per-workspace isolation prevents SHA collisions across workspaces and gives backups a natural boundary.

---

## Config & Secrets

| Option | Pros | Cons | Selected |
|--------|------|------|----------|
| CLI loads API token directly (env var / keychain) | Self-contained | Duplicates what Rovo MCP already owns; auth surface | |
| Delegate auth to Rovo MCP server | Single source of truth; matches PROJECT.md constraint; zero token handling in tool | Requires MCP server to be preconfigured (already true for user) | ✓ |
| Support both for flexibility | Covers more deployment patterns | Double the auth code; doubles failure modes | |

**Selected:** Delegate entirely to the Rovo MCP server. CLI only needs the MCP endpoint URL.
**Rationale:** PROJECT.md already says Rovo MCP is configured in the user's environment. Duplicating auth inside the tool adds surface area with no user benefit.

**Persistent defaults:**
| Option | Pros | Cons | Selected |
|--------|------|------|----------|
| Config file (JSON/TOML) | Rich defaults surface | Requires config-resolution code; XDG config path; schema churn | |
| Env vars only | Zero config-file code; shell-native | Less discoverable than a config file | ✓ |
| No defaults, flags every time | Fully explicit | Friction for solo repeated use | |

**Selected:** Env vars only for v1 (`ROVO_WORKSPACE`, `BITBUCKET_REVIEW_ACTIVE_DAYS`, `BITBUCKET_REVIEW_DATA_DIR`).
**Rationale:** keeps Phase 1 surface flat; config file can be added once friction is proven.

---

## Pre-flight MCP Validation

| Option | Pros | Cons | Selected |
|--------|------|------|----------|
| Dev-time manual script only | Zero runtime cost | No protection when MCP capabilities drift later | |
| Inline probe every scan start, no subcommand | Always fresh | Slow to diagnose deep issues; noisy | |
| Dedicated `doctor` subcommand + lightweight cached inline check | Reproducible diagnostic; cached check at scan start stays fast; actionable error pointers | Slightly more code than inline-only | ✓ |
| Speculative REST fallback built upfront | Covers worst case | Wastes work if `max_depth` is supported | |

**Selected:** `doctor` subcommand does the full probe; `scan` runs a cached lightweight check on startup; REST fallback is built only if `doctor` reports `max_depth` unsupported.
**Rationale:** matches Pitfall H7's "fail loudly early" and avoids speculative code for Pitfall C1's mitigation. If MCP capabilities drift in the future, `bitbucket-review doctor` is a reproducible diagnostic and the scan can re-validate automatically.

---

## Claude's Discretion

Items where no user decision was required; planner/implementer chooses:

- Exact log format and ANSI/color usage (keep terminal-friendly, no decoration).
- Retry/backoff constants for the rate-limit adapter (conservative defaults).
- Specific `scan_meta` SQLite column set.
- Migration file format under `src/storage/migrations/`.
- Internal TypeScript type naming conventions.
- CODEOWNERS tie-break logic when multiple owners match a path.
- CLI parser library choice (`commander` vs `yargs` vs `util.parseArgs`).
- `p-queue` vs equivalent concurrency primitive.

## Deferred Ideas

See CONTEXT.md `<deferred>` section. Nothing below is in Phase 1 scope:

- `query` subcommand
- Config file for persistent defaults
- Keychain integration
- Prebuilt REST fallback for tree enumeration
- Cross-workspace merged view
- TUI progress bar
- `--only` / `--exclude` repo filters
- Scan history retention / pruning flags
- Automatic retry of `fetch_failed` repos on next run without `--force`
