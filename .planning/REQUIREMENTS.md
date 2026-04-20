# Requirements: Bitbucket Review

**Defined:** 2026-04-19
**Core Value:** Reveal the critical paths in the repo landscape — which repos are load-bearing across many others, and which are dark matter nobody depends on.

## v1 Requirements

Requirements for initial release. Each maps to exactly one roadmap phase. Traceability filled during roadmap creation.

### Foundation (Rovo MCP + Storage)

- [ ] **FOUND-01**: Tool connects to a configured Bitbucket Cloud Rovo MCP server and authenticates with an API token
- [ ] **FOUND-02**: Tool lists all repositories in a configured workspace via the Rovo MCP
- [ ] **FOUND-03**: Rate-limit-aware fetch layer detects 429 responses, reads `Retry-After`, and retries with jitter; never silently skips a failed fetch
- [ ] **FOUND-04**: All Rovo MCP calls route through a single adapter module; no other module imports the MCP SDK
- [ ] **FOUND-05**: Fetched file contents are cached on disk keyed by `{commit_sha}:{path}` so re-scans skip unchanged files
- [ ] **FOUND-06**: Local persistence uses SQLite with WAL mode; schema is versioned for future migrations
- [ ] **FOUND-07**: A scan is marked `status='complete'` only after all stages finish; a crashed scan leaves a `status='in_progress'` record that does not shadow earlier complete scans
- [ ] **FOUND-08**: Each repo has a SHA-cache gate: if the repo's `head_sha` matches the cached value, all extractors skip that repo
- [ ] **FOUND-09**: CLI supports `--workspace <slug>`, `--active-days <N>` (default 90), and `--force` (bypass SHA cache) flags

### Inventory

- [ ] **INV-01**: For every repo, capture name, Bitbucket URL, primary language(s), file count, last-commit date, and `head_sha`
- [ ] **INV-02**: Mark a repo as "active" if it has commits within the `--active-days` window; default 90 days
- [ ] **INV-03**: Parse CODEOWNERS (or equivalent) to populate an owner field; fall back to the most-frequent committer if absent
- [ ] **INV-04**: Detect presence of manifest files per language (package.json, pyproject.toml, requirements.txt, Pipfile, pom.xml, csproj, go.mod) and record which are present per repo
- [ ] **INV-05**: Inventory data is queryable directly from the SQLite database after a scan, independent of the HTML report

### Relationships — Package Dependencies

- [ ] **DEPS-01**: Parse `package.json` (dependencies + devDependencies) for every JS/TS repo
- [ ] **DEPS-02**: Parse `yarn.lock`, `pnpm-lock.yaml`, and `package-lock.json` to capture resolved versions
- [ ] **DEPS-03**: Parse `pyproject.toml`, `requirements.txt`, and `Pipfile` for every Python repo
- [ ] **DEPS-04**: AST-level import extraction for JS/TS/JSX/TSX catches `import`/`require()` statements, including dynamic imports where literal
- [ ] **DEPS-05**: AST-level import extraction for Python catches `import` and `from … import …` statements
- [ ] **DEPS-06**: TypeScript path-alias resolver parses `tsconfig.json` `compilerOptions.paths` and resolves aliased imports before emitting edges
- [ ] **DEPS-07**: Build an internal-package-name ↔ repo-name map (from manifest `name` fields) so cross-repo dependency edges are emitted
- [ ] **DEPS-08**: Dynamic-import blind spots (non-literal `require(var)`, `importlib.import_module(var)`) are flagged per-repo with a `dynamic-imports-detected` marker rather than silently dropped
- [ ] **DEPS-09**: For Java/.NET/Go repos, extract declared dependencies from manifest files only (pom.xml, csproj/packages.config, go.mod); no AST analysis

### Relationships — API / Service Calls

- [ ] **API-01**: Extract hardcoded HTTP base URLs (e.g., `axios.create({ baseURL: … })`, `fetch('https://…')`) from source via AST call-site detection, not string grep
- [ ] **API-02**: Extract env-var hostnames (e.g., `AUTH_SERVICE_URL`) when referenced in code and cross-reference against `.env.example` or config defaults
- [ ] **API-03**: Detect gRPC service calls via `.proto` file imports across repos
- [ ] **API-04**: Fuzzy-match extracted URLs/service names to repo names to produce graph edges
- [ ] **API-05**: API edges are labeled "LOW confidence" / "INFERRED" in the data model and UI — never as confirmed

### Relationships — Duplicated Code

- [ ] **DUP-01**: Fingerprint files/functions across the full repo corpus using a token-normalized approach (simhash, MinHash+LSH, or jscpd)
- [ ] **DUP-02**: Honor an exclusion list: lockfiles, `node_modules/`, `dist/`, `build/`, `*.generated.*`, and files < 50 LOC
- [ ] **DUP-03**: Cluster fingerprint results into duplication groups with file paths and similarity score per match
- [ ] **DUP-04**: Duplicate-code detection runs once across the full cached file corpus after all per-repo extractors complete
- [ ] **DUP-05**: CLI supports `--skip-extractors duplicate-code` to skip the slowest extractor during iteration

### Health Scoring

- [ ] **HEALTH-01**: Compute staleness per repo: RED if no commit > 180 days, YELLOW 90–180 days, GREEN < 90 days; thresholds configurable
- [ ] **HEALTH-02**: Flag a repo as an orphan if its fan-in count (in-degree across all edge types) is zero
- [ ] **HEALTH-03**: Compute fan-in (in-degree) per repo as the primary load-bearing signal
- [ ] **HEALTH-04**: Compute betweenness centrality per repo as the critical-path signal; both scores stored
- [ ] **HEALTH-05**: Flag repos appearing in any duplication cluster with a dup-cluster-membership badge
- [ ] **HEALTH-06**: Compute a composite 0–100 health score per repo with configurable weights (default: staleness 40%, orphan 20%, fan-in risk 20%, dup 20%)
- [ ] **HEALTH-07**: "Stale" requires BOTH no-recent-commit AND fan-in > 0 before being reported as an action item (a shared library with dependents is frozen, not abandoned)
- [ ] **HEALTH-08**: PageRank is explicitly NOT used as the primary criticality signal; in-degree and betweenness are the load-bearing and critical-path metrics

### Report

- [ ] **REP-01**: Generate a single self-contained HTML file (inlined JS, CSS, and data) that opens with double-click in any modern browser
- [ ] **REP-02**: Report includes a searchable, filterable, sortable inventory table with columns for name, language, owner, last-commit, active flag, fan-in count, composite health score
- [ ] **REP-03**: Report includes an interactive Cytoscape.js graph rendering the relationship network
- [ ] **REP-04**: In the graph, node size is proportional to in-degree; top 10% fan-in nodes are visually highlighted (critical-path emphasis)
- [ ] **REP-05**: Edge types (package dep, API, duplication) are color-coded with a legend
- [ ] **REP-06**: Clicking a node opens a side panel with the repo's metadata and per-metric health breakdown
- [ ] **REP-07**: Graph supports shortest-path overlay between two selected nodes (Cytoscape.js `dijkstra`/`aStar`)
- [ ] **REP-08**: Graph supports filters: by edge type, by language, by health status, and a top-N slider
- [ ] **REP-09**: Report includes a "Health Findings" panel with top-5 stale, top-5 orphans, top-5 highest fan-in, and top duplication clusters
- [ ] **REP-10**: Report header shows data-completeness state (rate-limit hits, failed fetches, skipped repos) so partial scans are never mistaken for complete ones
- [ ] **REP-11**: Inline graph-topology JSON is size-budgeted (< 500KB target) so the HTML opens quickly; verbose per-file data stays in the SQLite database

### Operations

- [ ] **OPS-01**: Scan is invoked manually from the CLI; no scheduler, daemon, or webhook
- [ ] **OPS-02**: Human-readable scan log shows which repos were processed, which were cache hits, and per-stage timing
- [ ] **OPS-03**: A cache-hit/miss summary is shown at scan start and in the report header

## v2 Requirements

Deferred to future release. Tracked but not in current roadmap.

### Shared Infrastructure Edges

- **INFRA-01**: Detect shared database DSN / connection-string patterns across repos
- **INFRA-02**: Cross-reference Terraform `resource` blocks (RDS, SQS, S3) to identify shared infra ownership
- **INFRA-03**: Detect shared queue/topic names (SQS, SNS, Kafka topic strings)
- **INFRA-04**: Label infra edges as "INFERRED" in UI; accept ~50% coverage given env-var/SSM invisibility

### LLM-Augmented Analysis

- **LLM-01**: Opt-in per-repo summary pass (1-paragraph "what this repo does") gated on high-signal repos only
- **LLM-02**: SHA-keyed cache table (`llm_summaries`) with `UNIQUE(repo_id, head_sha)` so unchanged repos never re-spend tokens
- **LLM-03**: Hard per-repo input token cap (default 8K) and hard total-scan token ceiling; `llm_skipped` reason recorded
- **LLM-04**: Domain auto-categorization ("auth", "data pipeline", "frontend") for filterable inventory grouping
- **LLM-05**: Semantic clone confirmation for DUP clusters flagged by fingerprinting

### Scan Delta / History

- **DELTA-01**: Report shows diff against the previous scan (new edges, repos crossing health thresholds, newly orphaned, newly stale)
- **DELTA-02**: Scan history retained in SQLite; trend charts for fan-in or health score over time

### Advanced Language Support

- **LANG-01**: First-class AST analysis for Java (import resolution via classpath / Maven coordinates)
- **LANG-02**: First-class AST analysis for .NET (using Roslyn or equivalent)
- **LANG-03**: First-class AST analysis for Go (parse imports from source)

## Out of Scope

Explicitly excluded. Documented to prevent scope creep.

| Feature | Reason |
|---------|--------|
| Bitbucket Data Center / Server support | Rovo MCP is Cloud-first; target is Bitbucket Cloud only |
| Multi-user dashboards / shared web app | Solo tool; sharing is via static HTML snapshot |
| Scheduled / cron-driven scans | Manual on-demand only; avoids cron / alerting / ops surface |
| Real-time / live graph updates | Snapshot tool; re-run scan to refresh |
| Runtime tracing / telemetry-based relationship detection | Static analysis only; runtime instrumentation violates read-only constraint |
| Graph database persistence (Neo4j, Neptune) | SQLite covers solo-use query needs; zero ops wins over richer query |
| Full OSSF Scorecard / CVE / Dependabot-parity security scans | Different product category; scope explosion |
| CI/CD integration (post-merge webhooks, status checks) | Adds integration surface; overkill for solo read-only tool |
| IDE plugin / VS Code extension | Distribution complexity; HTML report is sufficient |
| File-level delta scans by diffing commit SHAs | Repo-level SHA caching delivers 80% of the benefit at <10% the complexity |
| PageRank-based criticality scoring | Unstable at this graph size, over-rewards transitive utilities; in-degree + betweenness are correct |
| Always-on LLM summarization | LLM is explicitly opt-in and deferred to v2 entirely |

## Traceability

Which phases cover which requirements. Updated during roadmap creation.

| Requirement | Phase | Status |
|-------------|-------|--------|
| FOUND-01 | Phase 1 | Pending |
| FOUND-02 | Phase 1 | Pending |
| FOUND-03 | Phase 1 | Pending |
| FOUND-04 | Phase 1 | Pending |
| FOUND-05 | Phase 1 | Pending |
| FOUND-06 | Phase 1 | Pending |
| FOUND-07 | Phase 1 | Pending |
| FOUND-08 | Phase 1 | Pending |
| FOUND-09 | Phase 1 | Pending |
| INV-01 | Phase 1 | Pending |
| INV-02 | Phase 1 | Pending |
| INV-03 | Phase 1 | Pending |
| INV-04 | Phase 1 | Pending |
| INV-05 | Phase 1 | Pending |
| DEPS-01 | Phase 2 | Pending |
| DEPS-02 | Phase 2 | Pending |
| DEPS-03 | Phase 2 | Pending |
| DEPS-04 | Phase 2 | Pending |
| DEPS-05 | Phase 2 | Pending |
| DEPS-06 | Phase 2 | Pending |
| DEPS-07 | Phase 2 | Pending |
| DEPS-08 | Phase 2 | Pending |
| DEPS-09 | Phase 2 | Pending |
| API-01 | Phase 3 | Pending |
| API-02 | Phase 3 | Pending |
| API-03 | Phase 3 | Pending |
| API-04 | Phase 3 | Pending |
| API-05 | Phase 3 | Pending |
| DUP-01 | Phase 3 | Pending |
| DUP-02 | Phase 3 | Pending |
| DUP-03 | Phase 3 | Pending |
| DUP-04 | Phase 3 | Pending |
| DUP-05 | Phase 3 | Pending |
| HEALTH-01 | Phase 2 | Pending |
| HEALTH-02 | Phase 2 | Pending |
| HEALTH-03 | Phase 2 | Pending |
| HEALTH-04 | Phase 2 | Pending |
| HEALTH-05 | Phase 2 | Pending |
| HEALTH-06 | Phase 2 | Pending |
| HEALTH-07 | Phase 2 | Pending |
| HEALTH-08 | Phase 2 | Pending |
| REP-01 | Phase 2 | Pending |
| REP-02 | Phase 2 | Pending |
| REP-03 | Phase 2 | Pending |
| REP-04 | Phase 2 | Pending |
| REP-05 | Phase 2 | Pending |
| REP-06 | Phase 2 | Pending |
| REP-07 | Phase 2 | Pending |
| REP-08 | Phase 2 | Pending |
| REP-09 | Phase 2 | Pending |
| REP-10 | Phase 2 | Pending |
| REP-11 | Phase 2 | Pending |
| OPS-01 | Phase 1 | Pending |
| OPS-02 | Phase 1 | Pending |
| OPS-03 | Phase 1 | Pending |

**Coverage:**
- v1 requirements: 55 total
- Mapped to phases: 55
- Unmapped: 0

| Phase | Requirements | Count |
|-------|-------------|-------|
| Phase 1 — Foundation | FOUND-01 to FOUND-09, INV-01 to INV-05, OPS-01 to OPS-03 | 17 |
| Phase 2 — Package Graph + Killer Demo | DEPS-01 to DEPS-09, HEALTH-01 to HEALTH-08, REP-01 to REP-11 | 28 |
| Phase 3 — Full Relationship Map | API-01 to API-05, DUP-01 to DUP-05 | 10 |

---
*Requirements defined: 2026-04-19*
*Last updated: 2026-04-19 after roadmap creation — all 55 v1 requirements mapped*
