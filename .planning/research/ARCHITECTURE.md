# Architecture Patterns

**Project:** Bitbucket Review (repo-inventory + relationship-mapping + health-report)
**Domain:** Solo-use code intelligence / static analysis pipeline
**Researched:** 2026-04-19
**Overall confidence:** HIGH (verified with official Rovo MCP docs, Bitbucket API rate-limit docs, Cytoscape.js docs, and community-verified patterns)

---

## Recommended Architecture

The system is a sequential, single-process CLI pipeline. It has no server, no daemon, and no persistent background process. Every scan runs end-to-end and writes a self-contained static HTML file plus a SQLite database. The CLI orchestrator drives the pipeline; modules are strictly layered — each layer only calls the layer below it, never sideways.

```
CLI Entry Point (bin/scan.ts)
        │
        ▼
Pipeline Orchestrator (src/pipeline/orchestrator.ts)
  ├── MCP Client Adapter         ← sole Rovo MCP contact point
  ├── Inventory Extractor        ← repo metadata from MCP output
  ├── Relationship Extractors    ← one module per relationship type
  │     ├── PackageDepsExtractor
  │     ├── ApiCallExtractor
  │     ├── InfraExtractor
  │     └── DuplicateCodeExtractor
  ├── Health Scorer              ← reads from Storage, emits scores
  ├── LLM Client (opt-in)        ← only called when --llm flag set
  ├── Storage Layer              ← SQLite via better-sqlite3
  └── Report Generator           ← reads Storage, writes HTML bundle
```

### Data Flow Direction (end-to-end scan)

```
[Rovo MCP Server]
      │  (MCP tool calls: list repos, read files, get commits)
      ▼
[MCP Client Adapter]             BOUNDARY: nothing else touches MCP
      │  returns: RepoRecord[], FileContent[]
      ▼
[Inventory Extractor]
      │  writes: repos table, scans table
      ▼
[Relationship Extractors]        ← run per-repo, can be parallelized
  ├─ PackageDeps  → reads manifest files from FileContent cache
  ├─ ApiCalls     → reads source files, runs import/URL regex
  ├─ Infra        → reads IaC files (Terraform, Helm, docker-compose)
  └─ DuplicateCode→ hashes AST subtrees, cross-compares across repos
      │  writes: relationships table
      ▼
[Health Scorer]
      │  reads: repos + relationships tables
      │  writes: health_scores column on repos table, clusters table
      ▼
[LLM Client] (if --llm flag)
      │  reads: repos flagged as high-fan-in or orphan
      │  writes: llm_summaries table (keyed by repo_sha)
      ▼
[Report Generator]
      │  reads: all tables
      │  writes: report.html (single self-contained file)
      ▼
[report.html opens in browser — no server needed]
```

---

## Component Boundaries

### 1. MCP Client Adapter (`src/mcp/client.ts`)

**Responsibility:** Sole contact point with the Rovo MCP server. Nothing else in the system imports `@modelcontextprotocol/sdk` or calls MCP tools directly. All other components receive plain TypeScript objects.

**Exposes:**
- `listRepos(workspace: string): Promise<RepoRecord[]>`
- `getFileContents(repo: string, path: string, ref: string): Promise<string>`
- `getCommits(repo: string, limit: number): Promise<CommitRecord[]>`
- `getBranches(repo: string): Promise<BranchRecord[]>`

**Uses (Rovo MCP tools):**
- `bitbucketRepository` (list)
- `bitbucketRepoContent` (files.get, branch.get, commit.get)

**Rate limit reality:** Bitbucket Cloud authenticated API allows 1,000–10,000 requests/hour. At 200 repos × ~20 files each = 4,000 requests. This fits comfortably within authenticated limits, but must be serialized through a concurrency-limited queue (`p-queue` with concurrency: 5) to avoid bursts. The adapter owns rate limiting — no other module sees it.

**Isolation rationale:** If Rovo MCP is unavailable or its tool names change, only this file needs updating. Relationship extractors never know they are talking to Bitbucket.

---

### 2. Inventory Extractor (`src/inventory/extractor.ts`)

**Responsibility:** Given a `RepoRecord[]` from the adapter, enrich each repo with metadata derivable from commit history, file tree, and manifest presence. Decide which repos are "active" by commit recency.

**Produces per repo:**
- `last_commit_at` (from commit list)
- `primary_language` (from detected manifest files)
- `has_package_json`, `has_pyproject`, `has_requirements_txt`, etc.
- `file_count` (from directory listing)
- `is_active` (commit within threshold, default 90 days)
- `owners` (from CODEOWNERS or git log top contributor)

**Caching boundary:** Keyed on `default_branch_sha`. If sha matches the stored value, skip re-fetching file contents. This is the primary cache gate for the whole pipeline.

---

### 3. Relationship Extractors (`src/relationships/`)

Each extractor is a standalone module implementing the interface:

```typescript
interface RelationshipExtractor {
  name: string;
  extract(repos: EnrichedRepo[], fileCache: FileCache): Promise<RelationshipEdge[]>;
}
```

**PackageDepsExtractor** (`package-deps.ts`)
- Reads `package.json`, `pyproject.toml`, `requirements.txt`, `Pipfile`
- Maps declared dependency name → repo that publishes it (requires a package-name-to-repo lookup, built from the inventory)
- Also does light AST import analysis to catch un-declared internal imports: `@babel/parser` for JS/TS, `tree-sitter` with `tree-sitter-python` grammar for Python
- Edge type: `PACKAGE_DEP`

**ApiCallExtractor** (`api-calls.ts`)
- Regex + AST scan for HTTP base URLs and gRPC service names hardcoded in source
- Correlates URL hostnames/service names against known repo names/service identifiers
- Edge type: `API_CALL`

**InfraExtractor** (`infra.ts`)
- Scans Terraform (`*.tf`), Helm charts (`Chart.yaml`, `values.yaml`), `docker-compose.yml`
- Extracts shared queue names, bucket names, DB connection string patterns
- Cross-references identical resource names across repos
- Edge type: `SHARED_INFRA`

**DuplicateCodeExtractor** (`duplicate-code.ts`)
- Uses `jscpd` programmatic API (supports 150+ languages including JS/TS and Python)
- Runs across the cross-repo file cache (not per-repo — this is the only cross-repo pass)
- Emits similarity clusters as edges with `similarity_score` in evidence JSON
- Edge type: `DUPLICATE_CODE`

**Parallelization:** PackageDeps, ApiCalls, and Infra extractors are per-repo and can run in parallel (p-queue, concurrency: 10). DuplicateCode runs once after all repos are collected because it needs the full cross-repo corpus. It is the last extractor to run.

---

### 4. Storage Layer (`src/storage/db.ts`)

**Library:** `better-sqlite3` (synchronous, fastest Node.js SQLite library, no async overhead, battle-tested). Use `better-sqlite3-helper` or manual migration table for schema versioning.

**Operates as:** write-through cache. The pipeline writes to SQLite as it progresses. If a scan is interrupted, partial results survive and a re-scan skips repos whose SHA hasn't changed.

See "Schema for Local Persistence" section below for concrete table definitions.

---

### 5. Health Scorer (`src/health/scorer.ts`)

**Responsibility:** Pure computation — reads from the storage layer, emits scored results. No I/O except SQLite reads and writes.

**Scores (0–100, higher = healthier):**
- `staleness_score`: derived from `last_commit_at` vs today
- `orphan_score`: repos with zero incoming PACKAGE_DEP or API_CALL edges
- `bus_factor_score`: derived from commit author distribution (Lorenz coefficient)
- `duplication_score`: sum of DUPLICATE_CODE edge weights touching this repo

**Critical-path score (pagerank):** computed with a simple damped PageRank over the directed edges graph (PACKAGE_DEP + API_CALL + SHARED_INFRA). Uses `pagerank.js` (vanilla JS, no dependencies) or an equivalent inline implementation. The score is stored as `criticality_score` on the repos table.

---

### 6. LLM Client (`src/llm/client.ts`)

**Responsibility:** Optional semantic enrichment. Only activated with `--llm` flag. Never called during the main pipeline unless explicitly enabled.

**Behavior:**
- Before calling: check `llm_summaries` table for existing entry keyed on `(repo_id, head_sha)`. If present, skip API call.
- On call: send repo metadata + key file excerpts as prompt, store response as JSON blob
- Budget guardrail: `--llm-max-repos N` defaults to 10; alerts if more would be called

**Isolation:** The rest of the pipeline does not depend on LLM output. The report generator treats LLM summaries as optional enrichment, rendering them only if present.

---

### 7. Report Generator (`src/report/generator.ts`)

**Responsibility:** Reads all tables from SQLite, serializes graph data to JSON, inlines it into a single-file HTML report.

**Output:** One `report-{timestamp}.html` file. Self-contained: Cytoscape.js minified bundle inlined as `<script>`, graph data inlined as `<script>const GRAPH_DATA = {...};</script>`, CSS inlined. Opens in any browser, no server needed, shareable by copying the file.

**Confirmed approach (HIGH confidence):** Cytoscape.js explicitly supports this pattern — its `build:min` target produces a bundle for simple HTML pages, and `cy.json()` serializes the full graph. Data is passed as a plain JS object, not fetched from a URL.

---

### 8. CLI Entry Point (`bin/scan.ts`)

**Responsibility:** Parse flags, instantiate components, run pipeline, report progress to stdout. Uses `commander` or `yargs` for flag parsing.

**Flags:**
- `--workspace <slug>` (required)
- `--active-days <n>` (default: 90)
- `--llm` (opt-in LLM pass)
- `--llm-max-repos <n>` (default: 10)
- `--output <path>` (default: `./report-{timestamp}.html`)
- `--db <path>` (default: `./bitbucket-review.db`)
- `--skip-extractors <list>` (e.g., `duplicate-code` to skip slow pass)

---

## Schema for Local Persistence (SQLite)

### `scans` table
```sql
CREATE TABLE scans (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at  TEXT NOT NULL,              -- ISO 8601
  finished_at TEXT,
  workspace   TEXT NOT NULL,
  active_days INTEGER NOT NULL DEFAULT 90,
  status      TEXT NOT NULL DEFAULT 'running',  -- 'running' | 'complete' | 'failed'
  repo_count  INTEGER,
  error_msg   TEXT
);
```

### `repos` table
```sql
CREATE TABLE repos (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id             INTEGER NOT NULL REFERENCES scans(id),
  slug                TEXT NOT NULL,
  full_name           TEXT NOT NULL,
  description         TEXT,
  primary_language    TEXT,
  is_active           INTEGER NOT NULL DEFAULT 1,  -- boolean
  last_commit_at      TEXT,
  head_sha            TEXT,                         -- cache key
  default_branch      TEXT,
  file_count          INTEGER,
  size_kb             INTEGER,
  owners              TEXT,                         -- JSON array of strings
  has_package_json    INTEGER DEFAULT 0,
  has_pyproject       INTEGER DEFAULT 0,
  has_requirements    INTEGER DEFAULT 0,
  has_terraform       INTEGER DEFAULT 0,
  staleness_score     REAL,
  orphan_score        REAL,
  bus_factor_score    REAL,
  duplication_score   REAL,
  criticality_score   REAL,                         -- PageRank result
  UNIQUE(scan_id, slug)
);

CREATE INDEX idx_repos_criticality ON repos(criticality_score DESC);
CREATE INDEX idx_repos_scan ON repos(scan_id);
```

### `relationships` table
```sql
CREATE TABLE relationships (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id         INTEGER NOT NULL REFERENCES scans(id),
  edge_type       TEXT NOT NULL,   -- 'PACKAGE_DEP' | 'API_CALL' | 'SHARED_INFRA' | 'DUPLICATE_CODE'
  source_repo_id  INTEGER NOT NULL REFERENCES repos(id),
  target_repo_id  INTEGER NOT NULL REFERENCES repos(id),
  weight          REAL NOT NULL DEFAULT 1.0,  -- strength of relationship
  evidence        TEXT NOT NULL,              -- JSON blob (see below)
  UNIQUE(scan_id, edge_type, source_repo_id, target_repo_id)
);

CREATE INDEX idx_rel_source ON relationships(source_repo_id);
CREATE INDEX idx_rel_target ON relationships(target_repo_id);
CREATE INDEX idx_rel_scan   ON relationships(scan_id);
```

**Evidence JSON shapes by edge_type:**
```json
// PACKAGE_DEP
{ "package_name": "shared-ui", "declared": true, "manifest_path": "package.json", "version_range": "^2.1.0" }

// API_CALL
{ "url_pattern": "https://auth-service.internal/api", "file": "src/client.ts", "line": 42, "method": "GET" }

// SHARED_INFRA
{ "resource_type": "sqs_queue", "resource_name": "order-events", "file": "terraform/main.tf" }

// DUPLICATE_CODE
{ "similarity_score": 0.87, "source_file": "src/utils/date.ts", "target_file": "lib/helpers/date.py", "lines": 24 }
```

### `llm_summaries` table
```sql
CREATE TABLE llm_summaries (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id     INTEGER NOT NULL REFERENCES repos(id),
  head_sha    TEXT NOT NULL,       -- cache key: only re-run if SHA changes
  model       TEXT NOT NULL,
  prompt_tokens INTEGER,
  response    TEXT NOT NULL,       -- full JSON response blob
  created_at  TEXT NOT NULL,
  UNIQUE(repo_id, head_sha)
);
```

### `file_cache` table (optional, avoids re-fetching unchanged files)
```sql
CREATE TABLE file_cache (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_id     INTEGER NOT NULL REFERENCES repos(id),
  path        TEXT NOT NULL,
  ref         TEXT NOT NULL,       -- branch or commit SHA
  content     TEXT NOT NULL,
  fetched_at  TEXT NOT NULL,
  UNIQUE(repo_id, path, ref)
);
```

---

## Interactive Graph Data Model

### What the HTML file loads

The report generator writes a single `<script>` tag containing:

```javascript
const GRAPH_DATA = {
  meta: {
    scan_id: 42,
    workspace: "my-team",
    generated_at: "2026-04-19T14:32:00Z",
    repo_count: 147,
    active_repo_count: 89
  },
  nodes: [
    {
      data: {
        id: "repo-slug",
        label: "repo-slug",
        description: "Short service description",
        language: "TypeScript",
        is_active: true,
        last_commit_at: "2026-03-01",
        owners: ["alice", "bob"],
        scores: {
          staleness: 82,
          orphan: 95,
          bus_factor: 40,
          duplication: 70,
          criticality: 0.0341          // PageRank score, used for node sizing
        },
        llm_summary: "Handles all payment processing..."  // null if not run
      }
    }
  ],
  edges: [
    {
      data: {
        id: "edge-001",
        source: "checkout-service",
        target: "payment-lib",
        edge_type: "PACKAGE_DEP",
        weight: 1.0,
        evidence: { "package_name": "payment-lib", "declared": true }
      }
    }
  ]
};
```

### Filtering model (in-browser)

The HTML file includes a filter panel that calls `cy.elements().filter(fn)`:

- **By language:** checkboxes (TypeScript, Python, Other)
- **By edge type:** checkboxes (Package Dep, API Call, Shared Infra, Duplicate Code)
- **By activity:** toggle "active only" (hides repos with `is_active: false`)
- **By health:** slider for minimum criticality score (isolates top-N critical repos)
- **Neighbors:** click a node → "show only this node + 1-hop neighbors"

All filtering is client-side. No server call needed.

### Critical-path computation (PageRank)

**Algorithm:** Damped PageRank over the directed dependency graph. Edge direction convention: `source → target` means "source depends on target" (target has incoming edges = higher criticality).

**Implementation:**
1. Build adjacency list from `PACKAGE_DEP` + `API_CALL` + `SHARED_INFRA` edges (exclude `DUPLICATE_CODE` — not a dependency direction)
2. Apply damped PageRank (damping factor d=0.85, 50 iterations, convergence threshold 1e-6)
3. Normalize scores to [0, 1] range
4. Store as `criticality_score` on repos table
5. In Cytoscape.js: node radius is mapped linearly from `criticality_score`, top 10% nodes get a "critical" CSS class rendered in a distinct color

**Why PageRank over simple fan-in count:** Fan-in only counts direct dependents. PageRank propagates importance transitively — a repo depended on by many important repos ranks higher than one depended on by many leaf repos. This is the correct model for "load-bearing across many others." The `deprank` library (codemix/deprank) validates this approach for file-level analysis; the same algorithm applies at repo level.

**Critical path highlight:** The top 10 nodes by `criticality_score` are highlighted in the graph by default (distinct color, larger radius). A "critical path" toggle button isolates just those nodes and their direct edges.

---

## Build Order (Phase Dependency Chain)

The phases are ordered so that each phase alone ships something useful. Stopping early still delivers value.

```
Phase 1: Foundation + Inventory
  ├── MCP Client Adapter (stub-testable without live MCP)
  ├── Inventory Extractor
  ├── Storage Layer (scans + repos tables only)
  └── CLI skeleton (--workspace flag, progress output)
  
  SHIPS: A CLI that produces a SQLite database of all repos with metadata.
  Value: "I can now query which repos exist, when they were last committed, 
          and what languages they use." Answerable with: sqlite3 bitbucket-review.db
          "SELECT slug, primary_language, last_commit_at FROM repos ORDER BY last_commit_at DESC"

Phase 2: Package Dependency Graph
  ├── PackageDepsExtractor
  ├── relationships table (added to schema)
  ├── Health Scorer (criticality_score via PageRank, orphan detection)
  └── Minimal HTML report (table + basic force-directed graph, no filtering)
  
  SHIPS: A static HTML file showing which repos depend on which.
  Value: "I can see the dependency graph and which repos are critical."

Phase 3: Full Relationship Map
  ├── ApiCallExtractor
  ├── InfraExtractor
  ├── DuplicateCodeExtractor (slow pass, can be skipped with flag)
  └── Health scorer extended (staleness, bus-factor, duplication scores)
  
  SHIPS: Complete relationship graph with all four edge types.
  Value: "I can see API call chains, shared infrastructure, and copy-paste clusters."

Phase 4: Report Polish + Interactive Graph
  ├── Full Cytoscape.js integration with filtering panel
  ├── Critical-path highlighting (top-N by criticality_score)
  ├── Health report panel (orphans, stale, bus-factor alerts)
  └── Single self-contained HTML bundle
  
  SHIPS: The full product — the "killer demo" view.
  Value: "Single HTML file that shows critical paths and dark matter repos."

Phase 5: LLM Pass (opt-in)
  ├── LLM Client with SHA-keyed cache
  ├── llm_summaries table
  └── Report integration (summaries shown on node click)
  
  SHIPS: Optional semantic enrichment for flagged repos.
  Value: "High-fan-in and orphan repos get a human-readable purpose summary."
```

**Phase ordering rationale:**
- Phase 1 establishes the MCP adapter (sole integration point) and storage layer. All later phases build on these — they cannot exist without them.
- Phase 2 adds the most valuable single relationship type (package deps) and the core visualization. This alone delivers the "which repos are load-bearing" answer.
- Phase 3 adds the remaining relationship types. DuplicateCode is placed last in this phase because it requires the full cross-repo corpus and is the slowest extractor.
- Phase 4 polishes the output. The underlying data is complete; this phase makes it navigable.
- Phase 5 is entirely optional. The tool is complete without it. LLM adds color but is not on the critical path.

---

## Pipeline Concurrency

### Per-repo vs across-repos

| Extractor | Scope | Can parallelize? | Notes |
|-----------|-------|-----------------|-------|
| Inventory Extractor | per-repo | YES | Independent per repo; p-queue concurrency: 5 (rate-limit budget) |
| PackageDepsExtractor | per-repo | YES | Reads from local file cache; pure CPU after fetch |
| ApiCallExtractor | per-repo | YES | Same as above |
| InfraExtractor | per-repo | YES | Same as above |
| DuplicateCodeExtractor | cross-repo | NO | Runs once after all repos collected |
| Health Scorer | global | NO (single pass) | Pure SQLite read/compute |
| LLM Client | per-repo | YES (limited) | p-queue concurrency: 2 (LLM API budget) |

### Rate-limit pressure points

1. **MCP file reads (primary pressure point):** Each repo scan needs ~20 file reads (manifests + key source files). At 200 repos = 4,000 MCP calls. Bitbucket authenticated rate limit: 1,000–10,000/hour. At concurrency: 5, a full scan at ~10 calls/second stays well under limit. The MCP adapter's p-queue with concurrency: 5 is the correct control. The adapter must expose a `readFile` method that goes through this queue — no extractor calls MCP directly.

2. **LLM calls (secondary pressure point):** Managed separately in the LLM client with its own concurrency limit and a hard cap on repo count.

3. **DuplicateCode cross-repo scan (CPU pressure point):** jscpd loading 200 repos' source files into memory at once could be CPU/memory intensive. Mitigation: only run against "interesting" file types (`.ts`, `.js`, `.py`) and cap at top 50 repos by file count if needed. Provide `--skip-extractors duplicate-code` flag.

---

## Output Serving

**Confirmed approach:** Single self-contained `.html` file.

The report generator inlines:
1. Cytoscape.js minified bundle as a `<script>` block (currently ~600KB minified, acceptable for local use)
2. Graph data as `<script>const GRAPH_DATA = {...};</script>` (at 200 repos, JSON is ~50–200KB)
3. CSS inline in `<style>`
4. Small vanilla JS for the filter panel inline in `<script>`

No assets folder. No web server. No npm serve. Open with:
```
open report-2026-04-19.html
```
or double-click in file explorer.

**Why not a folder with assets:** A single file is more portable (email-safe, shareable without zipping), easier to version (git-tracked snapshots), and eliminates path resolution issues. Cytoscape.js explicitly supports this pattern.

**File size estimate:** ~1MB total (600KB Cytoscape + 200KB data + 200KB other). Acceptable for a local development tool.

---

## Anti-Patterns to Avoid

### Anti-Pattern 1: Letting extractors call MCP directly
**What goes wrong:** A relationship extractor imports the MCP SDK and makes file reads. Now rate-limit logic is split across modules, and swapping the data source requires touching every extractor.
**Instead:** All MCP calls go through `src/mcp/client.ts`. Extractors receive `FileCache` objects, not MCP handles.

### Anti-Pattern 2: Running DuplicateCode extractor per-repo
**What goes wrong:** Cross-repo duplication requires seeing all repos at once. Per-repo runs will only detect intra-repo duplication (which is far less valuable).
**Instead:** DuplicateCode always runs as a final cross-repo pass after all file contents are cached.

### Anti-Pattern 3: Embedding criticality computation in the HTML report JS
**What goes wrong:** PageRank in the browser on every load is slow and non-reproducible. The graph changes if edge weights change client-side.
**Instead:** PageRank runs in the pipeline (Node.js) and the score is stored in SQLite and embedded as a pre-computed value in `GRAPH_DATA`. The browser only visualizes, not computes.

### Anti-Pattern 4: Always running the full pipeline on re-scan
**What goes wrong:** Re-scanning 200 repos from scratch to see one changed repo wastes time and burns rate-limit budget.
**Instead:** Phase 1 establishes the SHA-keyed cache gate. The inventory extractor checks `head_sha` against the stored value and skips unchanged repos. Phase 2+ extractors inherit this cache gate.

### Anti-Pattern 5: Using a different HTTP client or Bitbucket REST API alongside MCP
**What goes wrong:** Auth tokens, retry logic, and rate limiting multiply in complexity. Two paths to the same data source produce inconsistent results.
**Instead:** Rovo MCP is the sole integration. If a specific capability is missing (e.g., blame data), it is deferred or approximated from available MCP tools — not implemented as a parallel REST call.

---

## Scalability Considerations

This tool is designed for 50–200 repos, solo use. Scale characteristics:

| Concern | At 50 repos | At 200 repos | Notes |
|---------|-------------|--------------|-------|
| MCP calls | ~1,000 | ~4,000 | Fits authenticated rate limit; p-queue manages burst |
| SQLite size | ~5MB | ~20MB | Trivial; no pagination needed |
| Report HTML size | ~700KB | ~1MB | Acceptable for local use |
| DuplicateCode scan | ~30s | ~2–3min | Largest time cost; `--skip-extractors` escape hatch |
| PageRank computation | <1s | <2s | 200-node graph, 50 iterations = trivial |
| LLM pass (opt-in) | 5–10 repos | 10 repos (capped) | Budget guardrail enforced |

---

## Sources

- Rovo MCP Supported Tools (official): https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/ (HIGH confidence)
- Bitbucket Cloud API Rate Limits (official): https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/ (HIGH confidence)
- Cytoscape.js documentation: https://js.cytoscape.org/ (HIGH confidence)
- deprank (PageRank for codebases): https://github.com/codemix/deprank (MEDIUM confidence — validates algorithm choice)
- ngraph.pagerank: https://github.com/anvaka/ngraph.pagerank (MEDIUM confidence)
- jscpd (cross-language duplicate detection): https://github.com/kucherenko/jscpd (MEDIUM confidence)
- better-sqlite3: https://github.com/WiseLibs/better-sqlite3 (HIGH confidence)
- MCP TypeScript SDK: https://www.npmjs.com/package/@modelcontextprotocol/sdk (HIGH confidence)
- tree-sitter Python bindings: https://github.com/tree-sitter/py-tree-sitter (MEDIUM confidence)
- Identifying Critical Projects via PageRank: https://github.com/HelgeCPH/critical-projects (MEDIUM confidence — academic validation)
