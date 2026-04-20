# Roadmap: Bitbucket Review

## Overview

Three phases deliver the full product. Phase 1 builds the MCP adapter, storage foundation, and repo inventory — independently useful as a queryable SQLite database of the workspace. Phase 2 extracts package dependencies, scores health signals using in-degree and betweenness centrality, and ships the HTML report with critical-path visualization — this IS the killer demo. Phase 3 completes the relationship map with API/service-call edges and cross-repo duplicate code detection, rounding out the four edge types promised in v1.

## Phases

**Phase Numbering:**
- Integer phases (1, 2, 3): Planned milestone work
- Decimal phases (2.1, 2.2): Urgent insertions (marked with INSERTED)

Decimal phases appear between their surrounding integers in numeric order.

- [x] **Phase 1: Foundation** - MCP adapter, SQLite storage, repo inventory, scan session model (completed 2026-04-20)
- [ ] **Phase 2: Package Graph + Killer Demo** - Package dep extraction, health scoring, HTML report with critical-path visualization
- [ ] **Phase 3: Full Relationship Map** - API/service-call edges, duplicate-code detection, report filter polish

## Phase Details

### Phase 1: Foundation
**Goal**: Produce a queryable SQLite database of the workspace's repos with metadata, a crash-safe scan session model, and a fully validated MCP adapter — so everything downstream is testable without a live Bitbucket connection.
**Depends on**: Nothing (first phase)
**Requirements**: FOUND-01, FOUND-02, FOUND-03, FOUND-04, FOUND-05, FOUND-06, FOUND-07, FOUND-08, FOUND-09, INV-01, INV-02, INV-03, INV-04, INV-05, OPS-01, OPS-02, OPS-03
**Success Criteria** (what must be TRUE):
  1. Running `bitbucket-review --workspace <slug>` connects to the Rovo MCP server, fetches all repos, and writes a `status='complete'` scan record to SQLite
  2. Re-running the same scan skips repos whose `head_sha` matches the cache; only new or changed repos are fetched
  3. When a rate limit is hit (429), the scan retries with backoff and jitter rather than crashing or silently skipping repos; any unrecoverable fetch failures are marked `fetch_failed` in the database
  4. The SQLite database can be queried directly (e.g., `sqlite3 scan.db "SELECT name, language, last_commit FROM repos WHERE active=1"`) to enumerate active repos with metadata
  5. A crashed scan (process killed mid-run) leaves `status='in_progress'` and does NOT shadow the previous complete scan on the next run
**Plans:** 2/2 plans complete

Plans:
- [x] 01-01-PLAN.md — MCP adapter + rate-limit + WAL SQLite + scan-session state machine + doctor subcommand (wave 1)
- [x] 01-02-PLAN.md — Inventory extractors + SHA-cache gate + file-cache + scan orchestrator + INV-05 queryability (wave 2, depends on 01-01)

### Phase 2: Package Graph + Killer Demo
**Goal**: Extract cross-repo package dependency edges from manifests and AST imports, compute fan-in and betweenness centrality health scores, and ship a self-contained HTML report where the critical-path repos are visually prominent — the killer demo at minimum viable fidelity.
**Depends on**: Phase 1
**Requirements**: DEPS-01, DEPS-02, DEPS-03, DEPS-04, DEPS-05, DEPS-06, DEPS-07, DEPS-08, DEPS-09, HEALTH-01, HEALTH-02, HEALTH-03, HEALTH-04, HEALTH-05, HEALTH-06, HEALTH-07, HEALTH-08, REP-01, REP-02, REP-03, REP-04, REP-05, REP-06, REP-07, REP-08, REP-09, REP-10, REP-11
**Success Criteria** (what must be TRUE):
  1. The HTML report opens by double-clicking and shows a Cytoscape.js graph where node size is proportional to fan-in count and the top 10% highest fan-in repos are visually highlighted
  2. Clicking a graph node opens a side panel showing that repo's metadata, fan-in count, betweenness centrality score, and health breakdown (staleness, orphan flag, composite score)
  3. The searchable inventory table lists all repos with columns for language, owner, last-commit, active flag, fan-in count, and composite health score — and is filterable by health status
  4. The report header shows data-completeness state (rate-limit hits, failed fetches, skipped repos) so partial scans are never mistaken for complete ones
  5. TypeScript aliased imports (e.g., `@myapp/shared`) resolve correctly via tsconfig path parsing before any dependency edge is emitted — aliased shared packages appear as graph nodes with accurate in-degree counts
**Plans**: TBD

Plans:
- [ ] 02-01: Package dependency extractors (JS/TS manifest + lockfiles + oxc-parser AST + tsconfig alias resolver; Python manifest + tree-sitter AST; opportunistic Java/Go/.NET manifest)
- [ ] 02-02: Health scorer (in-degree, betweenness centrality, staleness, orphan, dup-cluster, composite score; PageRank explicitly NOT used)
- [ ] 02-03: Report generator (Vite + singlefile HTML; Cytoscape.js graph with dagre layout, critical-path highlighting, shortest-path overlay, filters, side panel, health findings panel, size budget enforcement)

**UI hint**: yes

### Phase 3: Full Relationship Map
**Goal**: Complete the four-edge-type relationship graph by adding AST-level API/service-call edges and cross-repo duplicate-code clusters, so the report surfaces the full picture of how repos interact.
**Depends on**: Phase 2
**Requirements**: API-01, API-02, API-03, API-04, API-05, DUP-01, DUP-02, DUP-03, DUP-04, DUP-05
**Success Criteria** (what must be TRUE):
  1. The graph shows API/service-call edges detected at AST call-site level (not string grep); edges referencing env-var hostnames are labeled "INFERRED" and edges with resolvable URLs are labeled "LOW confidence" — never as confirmed
  2. Running a scan without `--skip-extractors duplicate-code` produces a duplication-cluster report; repos appearing in any cluster receive a dup-cluster-membership badge in the health panel
  3. Lockfiles, `node_modules/`, `dist/`, `build/`, auto-generated files, and files under 50 LOC are excluded from duplicate-code detection — no noise from vendored or generated content
  4. gRPC service relationships appear as edges in the graph when `.proto` file imports are detected across repos
**Plans**: TBD

Plans:
- [ ] 03-01: API/service-call extractor (AST call-site HTTP URL detection, env-var hostname cross-reference, gRPC proto import detection, fuzzy repo-name matching, confidence labeling)
- [ ] 03-02: DuplicateCode extractor (jscpd cross-repo after full file cache populated, exclusion list, cluster grouping, `--skip-extractors` flag, HEALTH-05 dup-cluster badge integration)

**UI hint**: yes

## Progress

**Execution Order:**
Phases execute in numeric order: 1 → 2 → 3

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Foundation | 2/2 | Complete    | 2026-04-20 |
| 2. Package Graph + Killer Demo | 0/3 | Not started | - |
| 3. Full Relationship Map | 0/2 | Not started | - |
