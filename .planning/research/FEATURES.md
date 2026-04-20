# Feature Landscape

**Domain:** Internal code-intelligence / repo-inventory tooling (solo-use, read-only, static analysis)
**Researched:** 2026-04-19
**Scale target:** 50–200 active Bitbucket Cloud repos, JS/TS + Python

---

## Table Stakes

Features the product must have or it fails its core promise. Missing any one pillar (inventory / graph / health) means the product has not shipped.

### Pillar 1: Inventory

| Feature | Why Expected | Complexity | Notes |
|---------|--------------|------------|-------|
| Repo list with name, URL, primary language | Zero-value without it — it is the catalog | S | Rovo MCP provides; language from majority file-extension or linguist heuristic |
| Last-commit date + "active" flag | Core promise: distinguish active from dark matter | S | "Active" = commit within configurable window (default 90 days) |
| Owner / team field | Backstage established this as expected; critical for bus-factor signal | S | Parse CODEOWNERS first; fallback to most-frequent committer name from Rovo |
| Primary language(s) detected | Filters down to relevant repos for deeper analysis | S | Simple file-count heuristic is sufficient; no need for linguist library |
| Repo size (files + LOC rough estimate) | Sets expectation before clicking in; differentiates a 20-file script from a 400-file service | S | Count files returned by Rovo; LOC is optional bonus |
| Searchable / filterable table in HTML report | Without filter, 200-row list is unusable | M | Client-side JS (DataTables or plain `<input>` filter); no server needed |
| Sortable columns (last commit, fan-in count, health score) | Users will immediately try to sort by "most depended-on" | S | HTML table sort; trivial with DataTables |
| "Open in Bitbucket" link per row | Removes friction from inventory → action | S | Rovo provides repo URL |

**Dependencies:** Inventory is the foundation — graph and health both depend on the repo list being populated first.

---

### Pillar 2: Relationship Graph — Detection

All four relationship types are required for v1 per PROJECT.md. Confidence and failure modes are called out per type.

#### 2a. Package / Library Dependencies (manifest + AST)

| Feature | Why Expected | Complexity | Accuracy / Failure Mode |
|---------|--------------|------------|-------------------------|
| Parse `package.json` dependencies + devDependencies | Most reliable signal for JS/TS repos | S | ~95% accuracy on declared deps; misses dynamic `require()` |
| Parse `yarn.lock` / `pnpm-lock.yaml` for resolved versions | Locks give actual versions, not ranges; needed for dup-version clusters | S | Highly reliable; no failures for standard lock formats |
| Parse `pyproject.toml`, `requirements.txt`, `Pipfile` | Python equivalent of package.json | S | ~90% accuracy; `requirements.txt` lacks version pins often |
| AST import analysis — JS/TS (`@babel/parser` or `ts-morph`) | Catches `require()` and dynamic imports manifest misses; needed for internal-package detection | M | ~75–80% on dynamic imports; regex-based tools miss sub-path imports; AST is necessary |
| AST import analysis — Python (`ast` stdlib or `tree-sitter-python`) | Same rationale as JS | M | Python's `ast` stdlib is reliable for static imports; dynamic `__import__` is a known blind spot |
| Cross-repo match: internal package name → repo name | The actual graph edge: "repo A imports `@acme/auth` which lives in repo B" | M | Requires internal package registry map (npm org scope or PyPI internal index); build from manifest `name` fields |

**Key failure mode:** Dynamic imports (`require(variable)`, `importlib.import_module(var)`) are invisible to static analysis. Accept this gap — flag affected repos with a "dynamic-import warning" badge rather than pretending the graph is complete.

#### 2b. API / Service-Call Relationships

| Feature | Why Expected | Complexity | Accuracy / Failure Mode |
|---------|--------------|------------|-------------------------|
| Extract hardcoded HTTP base URLs from source code | Catches `axios.create({ baseURL: 'https://auth-service' })` and similar | M | ~60–70% coverage; misses env-var-configured URLs entirely |
| Extract env-var names like `AUTH_SERVICE_URL` and cross-reference `.env.example` / config files | Recovers env-var-configured service calls | M | Depends heavily on `.env.example` discipline; ~50% in practice |
| Match extracted URLs/service names to known repo names (fuzzy match) | The graph edge: repo A calls repo B's API | M | Fuzzy matching introduces false positives; threshold tuning needed |
| Detect gRPC: cross-reference `.proto` file imports across repos | `.proto` files are the canonical service contract | M | Reliable when `.proto` files are in-repo; misses shared proto repos that re-export |

**Key failure mode:** Service URLs injected at deploy time (from Kubernetes ConfigMaps, Vault, etc.) are invisible to static analysis. This is expected and unavoidable without runtime tracing (explicitly out of scope). Mark API edges as "LOW confidence" in the UI.

#### 2c. Shared Infrastructure / Data Relationships

| Feature | Why Expected | Complexity | Accuracy / Failure Mode |
|---------|--------------|------------|-------------------------|
| Detect shared DB connection strings / DSN patterns | Direct evidence repos share a database | M | Regex for `postgresql://`, `mysql://`, `mongodb://`, Redis host patterns; ~70% |
| Detect shared IaC resource names (Terraform `resource` blocks for RDS, SQS, S3 names) | IaC is source of truth for infra ownership | M | Works when Terraform is in-repo; misses separate infra repos that don't cross-reference |
| Detect shared queue/topic names (SQS, SNS, Kafka topic strings) | Producer/consumer relationships are critical-path risks | M | String literal extraction; high false-positive risk on generic names like `"events"` |
| Detect shared S3 bucket name strings | Common shared infra pattern | S | Same string-literal approach; moderate reliability |

**Key failure mode:** Infrastructure names that come from environment variables or SSM Parameter Store are invisible. Accept ~50–70% coverage on this dimension; label edges as "INFERRED" not "CONFIRMED."

#### 2d. Duplicated / Copy-Pasted Code

| Feature | Why Expected | Complexity | Accuracy / Failure Mode |
|---------|--------------|------------|-------------------------|
| Token-normalized fingerprinting of files/functions (simhash or MinHash + LSH) | Scalable cross-repo near-duplicate detection without O(n²) full comparison | M | Simhash effective for near-miss clones (Type 1–2); misses semantically equivalent but differently written code (Type 4) |
| Cluster results by similarity band (exact / near / structural) | Gives user three tiers of confidence without false noise | M | Near-miss (Type 2) is the most useful tier; Type 3/4 requires LLM pass |
| Minimum file size threshold (skip trivial files < 50 LOC) | Reduces false positives from boilerplate (index.ts, __init__.py) | S | Simple LOC filter |
| Deduplication report: list of "cluster groups" with file paths | The output that makes this actionable | S | Derived from fingerprint clusters |

**Key failure mode:** Files with renamed variables but identical logic (Type 3 semantic clones) are missed by fingerprinting. Use the opt-in LLM pass for semantic-clone detection on flagged clusters.

---

### Pillar 3: Health Report

| Feature | Why Expected | Complexity | Threshold Rationale |
|---------|--------------|------------|---------------------|
| Stale / abandoned scoring | Core promise: find dark matter repos | S | Score 0–10. Red: no commit > 180 days. Yellow: 90–180 days. Green: < 90 days. Configurable. |
| Orphan scoring (no inbound edges in graph) | Other half of dark matter: nobody depends on this repo | S | Requires graph to be built first. Binary flag initially: "0 known consumers." |
| High fan-in / bus-factor scoring | The killer demo signal: load-bearing repos | S | Fan-in = count of repos with an edge pointing to this repo. Top 10% = high. Exact threshold tunable per fleet size. |
| Duplicated-code cluster membership | Indicates maintenance debt / divergence risk | S | Flag any repo appearing in > 1 duplication cluster |
| Composite health score (0–100 or traffic-light) | Single scannable column in inventory table | S | Weighted sum: staleness 40%, orphan 20%, fan-in risk 20%, dup-code 20%. Weights configurable. |
| Health summary panel in HTML report | At-a-glance "what needs attention" without reading every row | M | Top-N lists per signal: "5 most stale," "3 highest fan-in," "top dup-code clusters" |

**OSSF Scorecard note:** OSSF Scorecard (OpenSSF) tracks security-oriented health (branch protection, code review, dependency pinning). Its checks are orthogonal to this tool's relationship-graph signals. Mimicking its 0–10 per-check scoring format is useful for familiarity, but importing its full check set would be a scope explosion. Adopt the scoring _format_ only; do not import its checks.

**SonarQube / Trivy note:** Both are per-repo CI tools, not fleet-wide relationship tools. Their health signals (code smells, CVEs) are out of scope. The only signal worth borrowing is SonarQube's "cognitive complexity" concept as a future enrichment — not for v1.

---

## Differentiators

Features that elevate this from "yet another inventory list" to "the tool I actually open every sprint."

### Critical-Path Visualization (the killer demo)

This is the primary differentiator. Every other feature below supports or enriches it.

| Feature | Value Proposition | Complexity | Dependencies |
|---------|-------------------|------------|--------------|
| Fan-in rank as node size in graph | Visual immediate answer to "which repos are load-bearing?" | S | Graph must have edges; fan-in count pre-computed |
| Critical-path nodes highlighted (top 10% fan-in) color-coded red/amber | One look answers the user's core question | S | Fan-in score computed |
| Shortest-path overlay: click repo A, click repo B, highlight path | Answers "if repo X breaks, what is downstream?" | M | Cytoscape.js `aStar` or `dijkstra` built-in; no extra library |
| "Orphan cluster" visual mode: dim all non-orphan nodes | Shows dark matter repos in one click | S | Orphan flag per node |
| Edge type color coding (dependency vs API vs infra vs dup-code) | Users need to distinguish relationship types at a glance | S | Four edge classes in CSS |
| Legend panel explaining node size, colors, edge types | Without it, first-time users are confused | S | Static HTML |
| Zoom-to-fit + reset button | Basic graph UX; users will be frustrated without it | S | Cytoscape.js built-in |
| Click node → side panel with repo metadata + health score | Removes need to switch to inventory table | M | Links graph and inventory data |
| Filter by relationship type (show only dep edges, hide infra edges) | Reduces visual noise for specific questions | S | Toggle edge classes in Cytoscape CSS |
| Filter by health status (show only stale repos, show only high fan-in) | Allows "show me just the risky repos" | S | Toggle node classes |

### LLM-Augmented Features (opt-in, cached, tight budget)

These are the "AI that actually earns its cost" features. Each must be independently opt-in and cached on commit SHA to avoid repeat cost.

| Feature | Value Proposition | Complexity | Cost Estimate | Dependencies |
|---------|-------------------|------------|---------------|--------------|
| 1-paragraph "what this repo does" summary | Replaces "click into Bitbucket and guess from README" — immediate value in inventory table | S | ~$0.002/repo with GPT-4o mini (10K input tokens, 500 output tokens); 200 repos = ~$0.40 total | Needs README + top-level file list as input |
| Auto-categorize repos into domain buckets (e.g., "auth", "data pipeline", "frontend") | Inventory table becomes filterable by domain without manual tagging | M | Same token budget as summary; combine in one call | Requires summary pass first |
| Semantic clone detection for code clusters flagged by fingerprinting | Promotes fingerprint "near-miss" clusters to "confirmed semantic duplicate" | M | Higher cost: full file content needed; limit to top-20 flagged clusters | Requires dup-detection pass first |
| Cluster naming: auto-label duplication clusters ("React UI utilities", "Auth middleware") | Makes dup-code report actionable without reading code | S | Cheap: 200-token output per cluster | Requires cluster list |

**LLM budget guardrail:** Never run LLM pass on all repos by default. Default gate: only repos that are (a) high fan-in, (b) orphan, or (c) member of a dup cluster. User can opt additional repos in. SHA-keyed cache means re-scans on unchanged repos cost zero.

### Rescan / Caching

| Feature | Value Proposition | Complexity | Dependencies |
|---------|-------------------|------------|--------------|
| Commit-SHA-keyed result cache per repo | Re-scans skip unchanged repos; a 200-repo fleet with 10 active repos is nearly instant | M | SQLite as cache store; SHA from Rovo MCP latest-commit |
| Cache hit/miss summary in scan output | Transparency: user knows what was re-analyzed | S | Cache layer |
| Force-rescan flag (`--force`) | Escape hatch when cache is suspected stale | S | Cache layer |
| Human-readable scan log (which repos processed, which skipped, timing) | Trust signal: user can see the tool did its job | S | None |

**Note on incremental delta scans (commit-SHA diff):** PROJECT.md marks full delta-scan by commit as out of scope for v1. The right v1 compromise is repo-level SHA caching: if the latest commit SHA for a repo matches the cached value, skip that repo entirely. This is ~1 API call per repo (get latest commit SHA) and delivers 80% of the delta-scan benefit.

---

## Anti-Features

Deliberately excluded. Reasons noted to prevent re-scope creep.

| Anti-Feature | Why Avoid | What to Do Instead |
|--------------|-----------|-------------------|
| Multi-user / shared dashboard | Violates solo-use constraint; adds auth, deployment, ops surface | Export static HTML snapshot and share the file |
| Scheduled / cron-driven scans | Adds cron job, alerting, ops surface; not needed for solo ad-hoc use | Manual `node scan.js` run |
| Real-time / live graph updates | Requires persistent backend; overkill for a snapshot tool | Re-run scan when needed |
| Full OSSF Scorecard checks (branch protection, code review policy, etc.) | 18-check security audit is a separate product; scope explosion | Adopt score _format_ only; skip the checks |
| CVE / vulnerability scanning (Trivy, Snyk, Dependabot parity) | Deep per-repo security is a separate product; pulls in large toolchains | Note "dependency outdated" as a health signal only if trivially derivable |
| Persisting to a graph database (Neo4j, Neptune, etc.) | Zero ops wins over richer query; SQLite covers solo query needs for 200 repos | SQLite with adjacency tables is sufficient |
| Runtime tracing for relationship detection | Requires instrumentation, agents in production; violates read-only constraint | Accept static-analysis coverage gap; label API edges as inferred |
| Bitbucket Data Center / Server support | Rovo MCP is Cloud-first; supporting both is a separate integration effort | Explicitly Cloud-only; document in README |
| Java / .NET / Go as first-class languages | Separate AST parser chains; doubles implementation surface; JS/TS+Python covers user's fleet | Parse opportunistically (manifest name/version only) if files present; no AST |
| IDE plugin or VS Code extension | Distribution and packaging complexity; no value-add over HTML report for solo use | Static HTML is sufficient |
| CI/CD integration (post-merge webhooks, status checks) | Adds integration surface; overkill for solo read-only tool | Manual trigger only |
| Comment / annotation features on the graph | Collaboration feature; no value solo | Add notes in the generated JSON by hand if needed |
| LLM always-on (default-on summarization for all repos) | Token cost uncontrolled; LLM is opt-in by design | Gate on high-signal repos; SHA cache |

---

## Feature Dependencies

```
Rovo MCP repo list
  └── Repo metadata (owner, language, last-commit, size)           [Inventory pillar]
        ├── "Active" filter (90-day threshold)
        ├── CODEOWNERS parse → owner field
        └── Manifest parse (package.json, pyproject.toml etc.)
              └── AST import analysis (JS/TS, Python)
                    └── Cross-repo edge map (package → repo match)
                          ├── Fan-in count per repo                 [Health: bus-factor]
                          ├── Orphan detection (fan-in = 0)         [Health: orphan]
                          └── Critical-path visualization           [Graph pillar: KILLER DEMO]

API/service-call extraction (HTTP URL + env-var + .proto scan)
  └── Service-to-repo fuzzy match → API edges in graph

IaC / config string extraction (DB DSN, queue names, S3 buckets)
  └── Infra edges in graph

Simhash/LSH fingerprinting (file-level)
  └── Dup-code clusters                                             [Health: dup-code]
        └── [opt-in] LLM semantic clone confirmation

Stale scoring (last-commit date)                                   [Health: stale]

SQLite cache (SHA-keyed)
  └── Re-scan speed

[opt-in] LLM pass (SHA-gated)
  └── Repo summary paragraph
  └── Domain auto-categorization
  └── Cluster naming
```

---

## MVP Recommendation

For a weeklong v1 that delivers the killer demo on day 5–6:

**Prioritize in this order:**

1. Repo inventory + metadata (Rovo fetch, manifest parse, owner, active flag) — without this nothing else runs
2. Package/library dependency edges (manifest + basic AST) — this produces the most reliable graph edges
3. Fan-in scoring + critical-path visualization (node sizing + color) — this IS the killer demo
4. Health report: stale + orphan (trivial once graph exists)
5. Static HTML report: inventory table + embedded Cytoscape.js graph
6. API / infra / dup-code relationship types — add confidence but are additive; the graph is already useful without them
7. LLM summary pass (opt-in, SHA-cached) — high value-per-token if gated correctly; do last

**Defer to post-v1:**

- Full delta-scan (SHA diff at file level): high effort, low urgency given SHA-keyed repo-level caching
- Semantic clone detection (LLM pass on dup clusters): valid but expensive; v1 fingerprinting is sufficient signal
- CODEOWNERS-derived team rollups: useful but requires team-to-repo mapping that may not exist yet

---

## Sources

- [Backstage Descriptor Format](https://backstage.io/docs/features/software-catalog/descriptor-format/) — Backstage catalog metadata schema; owner/system fields
- [Cytoscape.js](https://js.cytoscape.org/) — Graph library capabilities, built-in algorithms (dijkstra, aStar)
- [cytoscape.js-fcose](https://github.com/iVis-at-Bilkent/cytoscape.js-fcose) — fCoSE layout performance for large graphs
- [cytoscape.js-expand-collapse](https://github.com/iVis-at-Bilkent/cytoscape.js-expand-collapse) — Expand/collapse compound nodes
- [OpenSSF Scorecard](https://github.com/ossf/scorecard) — Health scoring model reference; 0–10 check format
- [SimHash effectiveness for clone detection](https://ieeexplore.ieee.org/document/6079770/) — Near-miss clone detection accuracy data
- [Static analysis dependency accuracy (Wiley)](https://onlinelibrary.wiley.com/doi/full/10.1002/spe.2421) — 72–77% reported dependency accuracy baseline
- [LLM Hierarchical Repo Summarization (ICCSA 2025)](https://dl.acm.org/doi/10.1007/978-3-031-97576-9_6) — Approach for cost-effective repo summarization
- [LLM API Pricing 2026](https://benchlm.ai/llm-pricing) — GPT-4o mini $0.15/1M input; Claude Sonnet $3/1M input
- [Cambridge Intelligence — PageRank vs EigenCentrality](https://cambridge-intelligence.com/eigencentrality-pagerank/) — Centrality measure choice rationale
- [IaC static analysis limitations](https://spacelift.io/blog/iac-scanning) — Cross-repo IaC detection constraints
