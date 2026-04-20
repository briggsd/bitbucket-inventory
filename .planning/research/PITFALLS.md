# Domain Pitfalls

**Domain:** Code-intelligence / repo-inventory / dependency-graph tool (Bitbucket Cloud + Rovo MCP)
**Researched:** 2026-04-19
**Scope:** Solo-use, 50-200 repos, JS/TS + Python, AST-based, opt-in LLM, local files, static HTML report

---

## Critical Pitfalls

Mistakes that cause rewrites, silent data corruption, or a product that simply doesn't answer its core question.

---

### Pitfall C1: Rovo MCP Fetches File Trees Shallowly by Default
**Severity:** Critical
**Phase:** Phase 2 (Rovo data layer)

**What goes wrong:** The Bitbucket source tree API (and thus `bitbucketRepoContent`) returns only direct children of a path by default — it is not recursive. Scanning a repo for `package.json`, `pyproject.toml`, and `*.ts` files via a single call silently misses anything nested. Monorepos with packages under `packages/`, `apps/`, or `services/` subdirectories return zero manifest files at the root, and the scan concludes the repo has no dependencies.

**Why it happens:** The default depth is 1. The `max_depth` parameter must be set explicitly and uses breadth-first search. At 50-200 repos each potentially containing dozens of subdirectories, the number of API calls compounds quickly if you recurse naively.

**Consequences:** Manifest-based dependency edges are missing. The relationship graph is sparse. Health scores are wrong. The tool ships with a fundamental silent gap.

**Prevention:**
- When fetching source trees, always pass `max_depth=3` (covers most monorepo layouts) and increase only when a root-level indicator (`package.json workspaces`, `pnpm-workspace.yaml`) signals a deeper structure.
- Collect directory listings in a single BFS pass rather than recursing per-directory.
- Add an integration test fixture: a synthetic repo with manifests at depth 2 that fails if the scanner returns zero packages.

**Warning signs:** Zero dependencies returned for repos you know have them; all JS repos showing the same empty dependency list.

---

### Pitfall C2: Bitbucket API Rate Limits Hit Mid-Scan Silently
**Severity:** Critical
**Phase:** Phase 2 (Rovo data layer)

**What goes wrong:** Authenticated Bitbucket Cloud APIs are limited to 1,000 requests/hour by default (raw file downloads: 5,000/hour). A scan of 100 repos that fetches file trees, reads manifests, and reads source files for AST analysis can easily exceed 1,000 calls. When limits are hit, the API returns 429 errors. If these are not caught and retried with backoff, the scan either crashes mid-way or — worse — silently writes partial data (no manifests read for the last 40 repos).

**Why it happens:** Developers write a happy-path fetcher first. Rate-limit handling is added reactively. The issue only surfaces at real scale (50+ repos with deep trees).

**Consequences:** Half-populated SQLite database. Health scores calculated on incomplete data. Relationship graph missing edges. No indication in the report that data is incomplete.

**Prevention:**
- Wrap every Rovo MCP call in a rate-limit-aware retry layer: detect 429, read `Retry-After` header (or default to 60s), backoff with jitter.
- Track request counts per hour in-process. If projected remaining budget < 100, switch to sequential fetching with deliberate delays.
- Write a `scan_meta` table/JSON field recording total API calls made, 429s encountered, and repos skipped — surface this in the report header.
- Never silently skip a failed fetch: mark the repo as `fetch_failed` so the report shows data gaps explicitly.

**Warning signs:** Scan completing suspiciously fast; repos with zero edges in the graph; no error output but obviously incomplete results.

---

### Pitfall C3: TypeScript Path Aliases Break AST Import Resolution
**Severity:** Critical
**Phase:** Phase 3 (AST analysis)

**What goes wrong:** When a TS file contains `import { Foo } from '@myapp/shared'` or `import utils from '~/utils'`, the raw AST gives you the alias string — not a resolvable path. Without reading `tsconfig.json` `compilerOptions.paths` and mapping aliases to file system paths, every aliased import is an unresolved edge in the dependency graph. In projects using barrel exports (`index.ts` re-exporting many modules), this silently drops a large fraction of the real dependency surface.

**Why it happens:** Path aliases are a tsconfig concern, not a JavaScript runtime concern. AST parsers like `@babel/parser` and `ts-morph` parse syntax faithfully but do not perform module resolution unless explicitly configured.

**Consequences:** Internal cross-repo import links are missed. Shared libraries appear to have fewer consumers than they actually have. Critical-path computation underestimates centrality of heavily-aliased shared packages.

**Prevention:**
- Before running AST analysis on a repo, parse its root and workspace-level `tsconfig.json` files and extract `paths` mappings.
- Build a per-repo alias resolver that maps alias prefixes to their filesystem equivalents before emitting dependency edges.
- Handle the case where no `tsconfig.json` exists (emit a warning, fall back to treating all non-relative imports as external package references).
- Test against a repo that uses `@/` prefix aliases — this is the most common pattern in Next.js and Vite projects.

**Warning signs:** Internal imports from your own codebase showing up as "unknown external package"; low edge count on repos you know are heavily interconnected.

---

### Pitfall C4: Scan State Is Half-Written on Crash
**Severity:** Critical
**Phase:** Phase 2 (persistence layer)

**What goes wrong:** A scan of 150 repos takes ~10 minutes. If it crashes at repo 80 (network error, process killed, disk full), and rows were being written incrementally without transaction boundaries, the SQLite database contains partial data. The next scan run may either append duplicate rows, read stale half-populated data as if it were complete, or fail with a constraint violation.

**Why it happens:** Incremental writes feel more responsive (progress is visible). Wrapping everything in one giant transaction "feels wrong" for a long-running process. Nobody thinks about crash recovery on a solo tool until it bites them.

**Consequences:** Corrupt database that silently produces wrong graphs and scores. Trust in the tool evaporates after the first bad scan.

**Prevention:**
- Use a scan session model: create a `scan_sessions` table. At scan start, insert a row with `status='running'`. Write all repos to a `pending` staging area or within a transaction. Only on successful completion do you flip `status='complete'` and swap staging tables to live. SQLite's WAL mode (`PRAGMA journal_mode=WAL`) ensures crash-safe writes.
- Alternatively: write each scan to a timestamped SQLite file (e.g., `scan-2026-04-19.db`). Only on success does `latest.db` symlink update. Partial files are abandoned.
- Never read from a scan that lacks a `status='complete'` marker.

**Warning signs:** Repo counts that differ between runs with no obvious cause; duplicate repo rows in the database.

---

### Pitfall C5: LLM Pass Has No Cost Ceiling, Runs Unbounded
**Severity:** Critical
**Phase:** Phase 4 (LLM pass)

**What goes wrong:** The opt-in LLM pass runs per-repo. Without explicit token limits, a repo with 200 source files could easily trigger tens of thousands of input tokens. Across even 20 "interesting" repos, costs balloon past acceptable levels before a single report is seen.

**Why it happens:** LLM APIs charge per token. Developers underestimate typical file sizes and forget that context windows are large enough to accept huge files without refusing them.

**Consequences:** Unexpected bill. Budget exhausted before the scan completes. If costs aren't tracked, user has no idea how much was spent.

**Prevention:**
- Set a hard per-repo token budget (e.g., 8,000 input tokens). If repo content exceeds budget, sample the most relevant files (high-fan-in, entry points, manifests) rather than sending everything.
- Set a hard total-scan token budget. After exhausting it, stop LLM calls and mark remaining repos as `llm_skipped`.
- Log actual token usage per repo to the `scan_meta` record.
- Cache results keyed on the repo's latest commit SHA. If SHA unchanged since last scan, skip the LLM call entirely — this is the biggest cost saver.
- Default: LLM pass is OFF. The user must explicitly opt in per-repo or pass a flag.

**Warning signs:** No per-repo token logging; no total budget guard; LLM called on repos not flagged as interesting.

---

## High-Severity Pitfalls

---

### Pitfall H1: Critical-Path Scoring Uses Wrong Centrality Metric
**Severity:** High
**Phase:** Phase 5 (graph analysis / health scoring)

**What goes wrong:** The project's killer feature is "highlight the 5-10 repos everyone else depends on." Using PageRank-style scoring for this is wrong in two ways: (1) PageRank propagates influence through transitive links, so a utility library deep in the dependency chain of a popular library gets inflated scores even if nothing directly imports it. (2) PageRank is unstable — small changes in the graph (one new dependency) cause rank reversals that look like the tool is broken between scans.

For "load-bearing across many others," **in-degree centrality** (count of direct dependents) is the right primary metric. **Betweenness centrality** is the right metric for "this repo sits on the critical path between many others." These are different questions and need different metrics.

**Prevention:**
- Primary "fan-in" score = direct in-degree (count of repos that directly depend on this repo).
- Secondary "critical path" score = betweenness centrality (number of shortest paths that pass through this node).
- Do NOT use PageRank as the primary score for load-bearing detection.
- Document which metric each score uses so results are reproducible.
- Betweenness centrality is O(V*E) — for 200 nodes and ~500 edges it's fine. Don't pre-optimize to a faster approximation.

**Warning signs:** Scores flip dramatically between identical scans; utility packages outranking obvious shared libraries; a repo with 0 direct dependents appearing in the top 10.

---

### Pitfall H2: The 200-Node Graph Becomes an Unnavigable Hairball
**Severity:** High
**Phase:** Phase 5 (visualization)

**What goes wrong:** Rendering all 200 repos as nodes with all relationship edges produces a force-directed graph that looks like a plate of spaghetti. Every layout algorithm (Cose, Dagre, Force-directed) fails at this scale when all edges are shown simultaneously. Users learn nothing.

**Why it happens:** Graph visualization demos always show 20-50 clean nodes. The step to 200 with cross-cutting edges is never tested until the report is generated.

**Prevention:**
- Default view shows only the top N nodes by in-degree (N=20-30). Provide a slider or threshold control to expand.
- Offer an "expand neighborhood" interaction: click a node to show its direct dependencies/dependents only.
- Never show all four relationship types simultaneously — provide layer toggles (deps / API / infra / duplication) that are off by default except "deps."
- Use Cytoscape.js with the `dagre` layout for dependency graphs (DAG-compatible, hierarchical, much cleaner than force-directed for showing load-bearing paths).
- Position the critical path repos at the top of the layout, not scattered by force simulation.

**Warning signs:** First render of the full graph takes >3 seconds or freezes the browser tab.

---

### Pitfall H3: Static HTML Report Blows Past Browser Memory Limits
**Severity:** High
**Phase:** Phase 5 (output)

**What goes wrong:** Inlining the full scan data as a JSON blob in a `<script>` tag inside the HTML file. For 200 repos with AST-level import edges, LLM summaries, and duplicated-code clusters, this JSON can easily exceed 5-10MB. The browser must parse the entire blob synchronously before the page becomes interactive. At 15MB+, tabs crash on mobile, and even on desktop the initial parse delay is noticeable.

**Prevention:**
- Keep the embedded JSON to graph topology only (node IDs, edge types, scores). Target < 500KB.
- Move verbose data (file-level import lists, LLM summaries, duplication details) to a companion `data/` directory referenced by relative path. The HTML loads them on demand via `fetch()` when the user drills into a specific repo.
- If the report truly must be a single file (for sharing), use `deflate` compression and a tiny JS decompressor — compress the JSON payload, decompress at runtime. This typically reduces 5MB to < 500KB.
- Test the HTML file on Firefox and Safari, not just Chrome. Memory behavior differs.

**Warning signs:** `window.__DATA__` JSON blob > 1MB in the generated HTML; page load > 2 seconds on a local file.

---

### Pitfall H4: Staleness Scoring Penalizes Intentionally Stable Libraries
**Severity:** High
**Phase:** Phase 5 (health scoring)

**What goes wrong:** Marking a repo as "stale" or "abandoned" purely based on last-commit date. A mature shared utility library may not have had a commit in 8 months because it is complete and working, not abandoned. The report flags it as a health risk. Users ignore the health section because the findings don't match their knowledge.

**Prevention:**
- "Stale" should require BOTH: (a) no commits beyond threshold AND (b) has open dependents (fan-in > 0 means it's still in active use). A repo with fan-in=0 that hasn't changed in 6 months is a genuine orphan candidate.
- Distinguish "stale + no dependents" (dark matter, safe to remove) from "stale + has dependents" (frozen shared library — could be fine) from "stale + has dependents + open PRs/issues" (neglected critical dep — real risk).
- Add a `--staleness-days` config flag so the user can tune the threshold rather than relying on a hardcoded 90 days.

**Warning signs:** Report shows 30+ repos as "stale" on first run; user immediately dismisses all findings.

---

### Pitfall H5: Duplicate-Code Detection Over-Flags Generated and Vendored Files
**Severity:** High
**Phase:** Phase 3 (static analysis)

**What goes wrong:** Running similarity detection across all files indiscriminately flags: (1) `dist/` and `build/` output directories, (2) `node_modules/` vendored copies, (3) lockfiles (`package-lock.json`, `yarn.lock`, `poetry.lock`), (4) auto-generated GraphQL/Protobuf stubs, (5) migration files with boilerplate SQL. These show up as "duplicated code clusters" but are meaningless noise.

**Prevention:**
- Maintain an explicit exclusion list before running any file-level analysis: `node_modules/`, `dist/`, `build/`, `*.lock`, `*-lock.json`, `*.generated.*`, `__pycache__/`, `.git/`.
- Scope duplication detection to source files only: `*.ts`, `*.tsx`, `*.js`, `*.py`. Never run it on JSON data files.
- Set a minimum meaningful file size threshold (e.g., skip files < 50 LOC) — boilerplate files that happen to be identical aren't interesting.
- Deduplicate results by file content hash before computing Jaccard/cosine similarity.

**Warning signs:** Top duplication cluster is `package.json` files with identical boilerplate; lockfiles appearing in results.

---

### Pitfall H6: API-Call Relationship Detection Produces Grep Soup
**Severity:** High
**Phase:** Phase 3 (relationship detection)

**What goes wrong:** Detecting service-to-service API calls via string matching on URL patterns picks up: test fixtures with fake URLs, documentation strings with example URLs, commented-out code, environment variable references (`process.env.API_URL`), and hardcoded localhost URLs from development. The result is a relationship graph with fabricated edges: "Service A calls Service C" because A's test file contains a fake URL resembling C's domain.

**Why it happens:** String/regex matching is the obvious first approach. The false-positive rate is only visible when you look at the actual flagged strings.

**Prevention:**
- Detect API calls at the call-site level, not the string level: look for `fetch(`, `axios.get(`, `requests.get(`, `httpx.get(` call expressions in AST, then resolve the URL argument.
- Exclude: strings in comments, strings in test files (`*.test.*`, `*.spec.*`, `**/__tests__/**`), strings containing `localhost`, `127.0.0.1`, `example.com`, or `.test`.
- For env-var-based URLs (`process.env.SERVICE_URL`), record the dependency as "unknown-host" with the env var name — don't fabricate a target.
- Output confidence level per detected relationship (exact URL match = high, env-var = low, pattern match = medium).

**Warning signs:** Relationship graph shows edges to repos that clearly don't interact; `localhost` URLs appearing as cross-repo edges.

---

### Pitfall H7: Rovo MCP Auth Session Expiry Breaks Long-Running Scans
**Severity:** High
**Phase:** Phase 2 (Rovo data layer)

**What goes wrong:** The Rovo MCP HTTP+SSE transport authenticates at session start. A scan of 200 repos with deep file trees can run for 20-30 minutes. If the OAuth/API token session expires mid-scan, subsequent calls start returning 401 errors. Without explicit auth-expiry detection, the scan produces partial data and may silently treat 401 responses as "empty" results.

**Note:** The HTTP+SSE transport at `https://mcp.atlassian.com/v1/sse` is deprecated and will be removed 2026-06-30. The newer Streamable HTTP transport should be preferred.

**Prevention:**
- Explicitly detect 401 responses from Rovo MCP calls — never treat them as empty results.
- On 401, fail loudly with a descriptive error: "Auth session expired. Re-run scan."
- If the MCP client library provides token refresh hooks, wire them in before starting a scan.
- For scans expected to take > 15 minutes, add a pre-flight auth check and a mid-scan auth ping at the halfway mark.
- Migrate to the non-deprecated Streamable HTTP transport before the June 2026 cutoff.

**Warning signs:** Repos beyond a certain index all showing zero data; 401 errors appearing in MCP client logs.

---

## Moderate Pitfalls

---

### Pitfall M1: Python Namespace Packages and Missing `__init__.py` Break Import Resolution
**Severity:** Medium
**Phase:** Phase 3 (AST analysis)

**What goes wrong:** Python 3 namespace packages (PEP 420) do not require `__init__.py`. Import analysis tools that find packages by walking directories looking for `__init__.py` miss these packages entirely. Similarly, `src/` layout packages (common in modern Python projects using `pyproject.toml`) put source under `src/mypackage/` — a naive walker treats `src` as the package root.

**Prevention:**
- Use `pyproject.toml` `[tool.setuptools.packages]` or `[build-system]` to determine the actual package root, not directory structure alone.
- Recognize both `src/` layout and flat layout.
- For namespace packages: if a directory has `.py` files but no `__init__.py`, treat it as a potential namespace package root.
- Mark all `importlib.import_module()` calls as "dynamic import — unresolved" rather than silently dropping them.

---

### Pitfall M2: pnpm/Yarn Workspaces Hoist Dependencies — Manifest ≠ Actual Resolved Dep
**Severity:** Medium
**Phase:** Phase 3 (AST analysis)

**What goes wrong:** In a pnpm or yarn workspace monorepo, a package may import a dependency that is NOT listed in its own `package.json` but is hoisted from a sibling or the root workspace. The manifest-based analysis says "no dependency on X" but the AST says the file imports X — because X resolves via hoisting. This creates phantom imports with no manifest backing, and legitimate manifest edges that don't correspond to actual imports.

**Prevention:**
- When analyzing a repo that contains `pnpm-workspace.yaml` or `workspaces` in root `package.json`, parse the lockfile (`pnpm-lock.yaml`, `yarn.lock`) to determine the actual resolved dependency tree, not just the declared one.
- Cross-reference AST-discovered imports against both the local manifest and the lockfile resolution.
- Flag hoisted dependencies with a `hoisted: true` attribute so the health report can call them out as implicit coupling.

---

### Pitfall M3: Orphan Misclassification — Leaf Repos Are Not Dark Matter
**Severity:** Medium
**Phase:** Phase 5 (health scoring)

**What goes wrong:** A repo with fan-in=0 (nothing depends on it) is classified as "orphan/dark matter." But some repos are intentional leaf applications (end-user services, CLIs, deployment scripts) that are supposed to have no dependents. Flagging them as orphans is noise.

**Prevention:**
- Distinguish "orphan" from "leaf application" by heuristics: repos with `Dockerfile`, deployment configs, or a `main` entrypoint in `pyproject.toml`/`package.json` are likely leaf applications, not forgotten orphans.
- Surface both categories in the report but with different labels: "standalone app (expected leaf)" vs "no consumers detected (possible dark matter)."
- Let the user annotate repos as intentional leaves via a config file to suppress the warning.

---

### Pitfall M4: SQLite Schema Makes Graph Traversal Awkward
**Severity:** Medium
**Phase:** Phase 2 (persistence layer)

**What goes wrong:** Storing the dependency graph as a flat `edges` table with `(source_repo_id, target_repo_id, type)` rows is simple to write but makes multi-hop queries (find all transitive dependents of repo X) require recursive CTEs. Without proper indexes, these become full table scans. With 200 repos and potentially thousands of edges across four relationship types, this is slow but not catastrophic — unless you forget the indexes.

**Prevention:**
- Schema: `edges(id, source_id, target_id, type, confidence, discovered_at)`. Add indexes on `(source_id, type)` and `(target_id, type)` — these are the two traversal directions.
- For in-degree computation, a simple `COUNT GROUP BY target_id` with the index runs in milliseconds at this scale.
- Compute and store derived metrics (in-degree, betweenness centrality) as a separate `repo_metrics` table populated at scan completion — don't recompute them at report-generation time.
- Enable WAL mode (`PRAGMA journal_mode=WAL`) to allow reads during long write operations.

---

### Pitfall M5: No Diff Between Scans — Delta Is the Most Useful Output
**Severity:** Medium
**Phase:** Phase 5 (output / reporting)

**What goes wrong:** The report shows the current state of the repo landscape but provides no way to see what changed since the last scan. New dependencies added, repos that went dark, new orphans, centrality scores that shifted — this delta is often more actionable than the current state. Without it, the report becomes a static snapshot that users glance at once.

**Prevention:**
- Store each scan with a timestamp in the database (either multiple rows with `scan_id` foreign key, or timestamped SQLite files as snapshots).
- At report generation time, if a previous scan exists, compute the diff: new edges added, edges removed, repos crossing health thresholds for the first time, repos moving from active to stale.
- Surface the delta prominently in the report: "Since last scan (14 days ago): 3 new dependencies detected, 2 repos went stale, 1 new orphan."
- Even a simple JSON diff of the edge list is more actionable than the raw current state.

---

### Pitfall M6: LLM Summaries Hallucinate Code It Didn't Read
**Severity:** Medium
**Phase:** Phase 4 (LLM pass)

**What goes wrong:** The LLM is given a repo name, a list of files, and maybe a few selected file contents, then asked to summarize "what this repo does." With partial context, it fills gaps with plausible-sounding hallucinations — especially for common repo name patterns ("auth-service" gets a generic OAuth summary whether or not that's accurate). These summaries are cached and appear authoritative in the report.

**Prevention:**
- Always include actual file content (README, main entrypoint, manifest) in the prompt — never ask the LLM to summarize based on names alone.
- Add a `context_files` field to the LLM cache entry that records which files were actually sent. If the list is empty, mark the summary as LOW_CONFIDENCE.
- Structure the prompt to require evidence: "Based only on the code provided below, describe what this repo does. If the code is insufficient to determine purpose, say so explicitly."
- Prefer asking for structured output (JSON with a `confidence` field) over free-text summaries.

---

### Pitfall M7: Health Report Metrics Have No Thresholds — Unactionable
**Severity:** Medium
**Phase:** Phase 5 (output)

**What goes wrong:** The report shows a "health score" of 72/100 for a repo with no explanation of what 72 means, what the threshold for concern is, or what action to take. Users don't know whether to care. The report becomes a dashboard that looks impressive but drives zero decisions.

**Prevention:**
- Every metric in the report must have: (1) a value, (2) a threshold (configurable), (3) a status (OK / WARN / CRITICAL), (4) a one-line suggested action for WARN/CRITICAL.
- Example: "Fan-in: 18 repos depend on this [CRITICAL — threshold: 10]. Consider extracting into a formal shared library with semantic versioning."
- Avoid composite scores. Present raw metrics (in-degree, days since last commit, open PR count) rather than aggregating into an opaque 0-100 score.

---

## Minor Pitfalls

---

### Pitfall L1: Scope Creep Triggers to Watch For
**Severity:** Low (individually) / High (cumulatively)
**Phase:** All phases

These features appear small but each one is a milestone of work. Recognize them when they surface and say no:

| Feature Request | Why It Feels Small | Why It Isn't |
|---|---|---|
| "Add auth so teammates can view the report" | Just add a login page | Requires a server, session management, access control, deployment infrastructure |
| "Trigger a scan from CI on merge" | Just a cron job / webhook | Requires persistent server, reliable scheduling, idempotent scan logic, alerting |
| "Show runtime call graphs too" | Just add another edge type | Requires instrumentation, distributed tracing, data pipeline — completely different stack |
| "Support Java/Go/Rust repos too" | Just add a parser | Each language requires a separate AST toolchain, manifest format, and resolver |
| "Let users annotate repos in the report" | Just add a form | Requires a backend to persist annotations or complex local-storage sync |
| "Incremental scan — only re-scan changed repos" | Just diff the commit SHAs | Requires reliable change detection, partial graph invalidation, schema migration |

**Prevention:** Keep this list in the project docs. When one of these surfaces during development, add it to Out of Scope rather than "just quickly adding it."

---

### Pitfall L2: JSON Storage Files Grow Unbounded
**Severity:** Low
**Phase:** Phase 2 (persistence)

**What goes wrong:** Each scan appends to `scans.json`. After 20 scans of 200 repos with AST-level edges, the file is hundreds of MB. Loading it to generate a report requires reading the whole file.

**Prevention:**
- Use SQLite as the primary store. JSON files are output artifacts only (the generated report's companion data files).
- If keeping JSON scan history, use one file per scan (timestamped), not one ever-growing file.
- Add a `--prune-scans N` flag to keep only the last N scans in the database.

---

### Pitfall L3: No Schema Migration Path for SQLite
**Severity:** Low
**Phase:** Phase 2 (persistence)

**What goes wrong:** The schema changes in Phase 3 (add `confidence` column to edges, add `repo_metrics` table). The existing SQLite file from Phase 2 testing breaks.

**Prevention:**
- Add a `schema_version` table from the start. On tool startup, check version and run pending migrations.
- Keep migrations as numbered SQL files: `001_initial.sql`, `002_add_confidence.sql`. Apply in order on version mismatch.
- This is two hours of work upfront that saves hours of debugging later.

---

### Pitfall L4: Rovo MCP `bitbucketRepoContent` Parameter Quirks
**Severity:** Low (known workaround)
**Phase:** Phase 2 (Rovo data layer)

**What goes wrong:** Rovo MCP tools are documented at a high level but parameter shapes and response structures are not fully specified in public docs. The `bitbucketRepoContent` tool wraps Bitbucket's source API but may not expose all query parameters (e.g., `max_depth`, specific commit SHA targeting, pagelen control). Auth is API-token only — OAuth flows are not supported. The HTTP+SSE transport is deprecated (end-of-life June 30, 2026).

**Known issue (Nov 2025):** A Domain Access Management rollout briefly broke all Claude-Atlassian MCP integrations. This was resolved without user action but demonstrates that MCP connectivity is an external dependency that can fail unexpectedly.

**Prevention:**
- Probe available parameters early in Phase 2 with a test call before building the full fetch layer.
- For any capability not exposed via MCP (e.g., specific pagination parameters), have a fallback to the direct Bitbucket Cloud REST API as a secondary path.
- Do not depend on MCP for correctness of response shapes — validate response structure defensively and handle missing fields gracefully.
- Migrate to Streamable HTTP transport (non-deprecated) before June 2026 cutoff.

---

## Phase-Specific Warnings

| Phase | Topic | Likely Pitfall | Mitigation |
|---|---|---|---|
| Phase 2 | File tree fetching | Shallow by default, silent miss on nested manifests | Set `max_depth=3`, test with known monorepo fixture |
| Phase 2 | API rate limits | 1000 req/hr default limit; silent partial data | Rate-aware retry wrapper + `scan_meta` incomplete-data marker |
| Phase 2 | Crash recovery | Half-written SQLite on process kill | Scan session model with WAL mode; staging tables |
| Phase 2 | MCP auth expiry | 401 mid-scan treated as empty results | Explicit 401 detection, fail loudly |
| Phase 3 | TS path aliases | All aliased imports unresolved | Parse `tsconfig.json` paths before AST traversal |
| Phase 3 | Python namespace pkgs | Packages without `__init__.py` invisible | Use `pyproject.toml` to find package root, not directory walk |
| Phase 3 | Duplicate detection | Lockfiles/generated files inflating clusters | Exclusion list before any file analysis |
| Phase 3 | API call detection | Env-var URLs create fabricated edges | AST call-site detection + URL pattern confidence scoring |
| Phase 3 | Monorepo hoisting | pnpm/yarn hoisted deps absent from local manifest | Read lockfile for true resolved tree |
| Phase 4 | LLM cost | Unbounded token spend | Hard per-repo budget + SHA-keyed cache + total budget guard |
| Phase 4 | LLM hallucination | Summaries fabricated from repo names | Always include real file content; require confidence field |
| Phase 5 | Centrality metric | PageRank wrong for "load-bearing" detection | Use in-degree (fan-in) + betweenness centrality; document which |
| Phase 5 | Graph hairball | 200-node render unnavigable | Default to top-20 nodes; layer toggles; DAG layout |
| Phase 5 | Inline data size | JSON blob > 5MB crashes browser tab | Graph topology only inline; detail data in companion files |
| Phase 5 | Staleness scoring | Stable libs flagged as abandoned | Combine recency + fan-in; distinguish frozen vs orphan |
| Phase 5 | No scan delta | Current state less useful than what changed | Store scan history; diff at report time |
| Phase 5 | Unactionable metrics | Scores with no threshold or action | Every metric: value + threshold + status + suggested action |
| All | Scope creep | CI integration, auth, runtime tracing | Maintain explicit Out of Scope list; see Pitfall L1 |

---

## Sources

- Bitbucket Cloud API rate limits: https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/
- Bitbucket Cloud source tree API pagination: https://developer.atlassian.com/cloud/bitbucket/rest/api-group-source/
- Rovo MCP supported tools: https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/
- Rovo MCP auth/transport deprecation: https://support.atlassian.com/atlassian-rovo-mcp-server/docs/use-atlassian-rovo-mcp-server/
- Bitbucket API rate limit troubleshooting: https://support.atlassian.com/bitbucket-cloud/kb/bitbucket-cloud-rate-limit-troubleshooting/
- SQLite WAL mode: https://www.sqlite.org/wal.html
- Python static analysis limitations (dynamic imports): https://raven.io/blog/why-static-analysis-falls-short-in-dynamic-programming-languages
- Graph centrality measures and pitfalls: https://memgraph.com/blog/betweenness-centrality-and-other-centrality-measures-network-analysis
- Cytoscape vs D3 for large graphs: https://weber-stephen.medium.com/the-best-libraries-and-methods-to-render-large-network-graphs-on-the-web-d122ece2f4dc
- LLM prompt caching best practices: https://introl.com/blog/prompt-caching-infrastructure-llm-cost-latency-reduction-guide-2025
- TypeScript path alias resolution pitfalls: https://github.com/vercel/turborepo/discussions/620
- Duplicate code detection false positives: https://github.com/boyter/dcd
