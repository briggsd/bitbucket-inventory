# Project Research Summary

**Project:** Bitbucket Review — repo-inventory, relationship-mapping, and health-report tool
**Domain:** Solo-use code intelligence / static analysis pipeline (Bitbucket Cloud + Rovo MCP)
**Researched:** 2026-04-19
**Confidence:** MEDIUM-HIGH

---

## Executive Summary

Bitbucket Review is a single-process CLI tool that scans a Bitbucket Cloud workspace via the Rovo MCP server, extracts four relationship types (package dependencies, API/service calls, shared infrastructure, and duplicated code) through static AST analysis, scores repos on health signals, and emits a portable single-file HTML report with an embedded interactive graph. The product sits in the same conceptual space as Backstage, Sourcegraph, and CodeSee but is scoped for solo use at 50–200 repos — small enough that a SQLite + static HTML approach covers all persistence and visualization needs without any backend infrastructure. The architecture is a sequential, layered pipeline where each module touches exactly one concern and no module calls the Rovo MCP layer directly except a single adapter.

The recommended approach is Node.js 22 LTS + TypeScript 5.8, locked to the official `@modelcontextprotocol/sdk` as the sole Rovo MCP integration point. `oxc-parser` handles JS/TS AST; `tree-sitter` + `tree-sitter-python` handles Python. `better-sqlite3` is the persistence layer; Cytoscape.js renders the graph in a Vite-built single-file HTML report. The opt-in LLM pass uses the Anthropic SDK directly for aggressive prompt caching. This stack is well-validated for the target scale and eliminates the language-boundary friction that a Python-based implementation would introduce at every layer.

The three most consequential risks are: (1) silent partial-scan data from rate-limit hits or shallow file-tree fetches — mitigated by a rate-aware retry layer and `max_depth=3` on all tree reads; (2) TypeScript path-alias imports being AST-opaque regardless of parser choice — mitigated by parsing `tsconfig.json` `compilerOptions.paths` before any import analysis; and (3) LLM costs running unbounded — mitigated by a hard per-repo token budget, SHA-keyed cache, and a total-scan token ceiling. A fourth resolved tension: Architecture research initially recommended PageRank for criticality; Pitfalls research correctly argues that in-degree (direct fan-in count) is the right primary metric for "load-bearing" detection, with betweenness centrality as the "critical path" secondary. Both are stored; PageRank is not used as the primary criticality signal.

---

## Key Findings

### Recommended Stack

The stack is Node.js-first with no meaningful alternatives. The `@modelcontextprotocol/sdk` is TypeScript-only for Rovo, and the entire JS/TS AST + graph visualization ecosystem lives in Node. `oxc-parser` (Rust-backed) replaces both `ts-morph` and `@babel/parser` for import/export extraction — it is ~20x faster and returns import data as a first-class structure without traversal. Python AST is handled by `tree-sitter` + `tree-sitter-python` from within Node (no Python runtime dependency for users). `better-sqlite3` (synchronous API, no experimental flags) is the persistence layer. The Vite + `vite-plugin-singlefile` combo builds the report UI into a single inlined HTML file. Cytoscape.js provides batteries-included graph algorithms (betweenness centrality, shortest path) that would require a full `graphology` integration if D3 were chosen instead.

**Core technologies:**
- `Node.js 22 LTS + TypeScript 5.8`: Runtime and language — MCP SDK is Node-first; no viable alternative
- `@modelcontextprotocol/sdk ^1.29.0`: Rovo MCP client — only official TS SDK; sole contact point with Bitbucket data
- `oxc-parser ^0.126.0`: JS/TS/JSX/TSX AST parsing — fastest option (~20x over ts-morph), returns import data directly; requires a tsconfig alias resolver layer before import emission regardless of parser choice
- `tree-sitter ^0.23.x + tree-sitter-python`: Python AST — runs natively in Node; no Python runtime dep for end users
- `jscpd ^4.0.x`: Cross-repo duplicate-code detection — only mature multi-language programmatic clone detector in Node; requires files on disk, not in-memory strings
- `better-sqlite3 ^12.9.0`: Persistence — synchronous, fast, battle-tested; `node:sqlite` is still experimental in Node 22
- `Cytoscape.js ^3.33.2` + dagre/cose-bilkent plugins: Graph visualization — built-in centrality algorithms, DAG layout, TypeScript support; no need to implement algorithms from scratch
- `Vite ^6.x + vite-plugin-singlefile ^2.3.2`: Report build — produces a fully self-contained, shareable HTML file
- `@anthropic-ai/sdk ^0.90.0`: LLM opt-in pass — `cache_control` prompt caching is Anthropic-specific; model-agnostic wrappers may not pass it through correctly
- `Vitest ^3.x + Biome ^2.x`: Testing and linting — Vite-native, zero config for TypeScript; Biome replaces ESLint + Prettier in one binary

**Versions to watch:** `@modelcontextprotocol/sdk` moves fast — pin to minor. `oxc-parser` is pre-1.0 semver-unstable. Biome 2.0 is a new major — validate config format on setup. HTTP+SSE MCP transport is deprecated; migrate to Streamable HTTP before June 2026.

### Expected Features

All three output pillars (inventory, graph, health) are required for v1. Missing any one means the product has not shipped its core promise. The killer demo — critical-path visualization showing load-bearing repos — is reachable by the end of Phase 2 (package deps + fan-in scoring + basic graph).

**Must have (table stakes):**
- Repo inventory: name, URL, language, last-commit date, active flag (90-day default), owner, file count — foundation for everything else
- Searchable/filterable/sortable HTML table — 200 rows is unusable without client-side filter
- Package dependency graph from manifests (package.json, pyproject.toml, requirements.txt) + light AST import analysis
- Cross-repo package-name-to-repo matching to generate graph edges
- Fan-in (in-degree) count per repo — the primary load-bearing signal
- Critical-path visualization: node size proportional to in-degree, top 10% highlighted, shortest-path overlay
- Health scoring: staleness, orphan (fan-in=0), bus-factor, duplication-cluster membership
- Static single-file HTML report with embedded Cytoscape.js graph
- SHA-keyed repo-level result cache (re-scans skip unchanged repos at ~1 MCP call per repo)

**Should have (differentiators):**
- API/service-call edges (HTTP URL + gRPC proto detection at AST call-site level — not string grep)
- Shared-infrastructure edges (Terraform, Helm, docker-compose resource name cross-reference)
- Duplicate-code clusters (jscpd programmatic API with exclusion list for node_modules/dist/generated)
- Opt-in LLM pass: repo summary paragraph + domain auto-categorization, with SHA cache, per-repo 8K input token budget, and total-scan token ceiling
- Scan delta view: what changed since the last scan (new edges, repos crossing health thresholds)
- Per-metric action guidance: every health metric has value + threshold + status + suggested action

**Defer to v2+:**
- Full file-level delta scan — repo-level SHA caching delivers 80% of the benefit
- CODEOWNERS-derived team rollups — requires team-to-repo mapping that may not exist
- Semantic clone detection via LLM on flagged clusters — v1 fingerprinting is sufficient signal
- Scan history / trend charts beyond two-scan delta

**Anti-features (never):** multi-user dashboard, scheduled/cron scans, runtime tracing, graph DB, CI integration, IDE plugin, Java/Go/.NET first-class AST support.

### Architecture Approach

The system is a strictly layered, single-process CLI pipeline with no server, daemon, or persistent background process. The MCP Client Adapter is the sole module that imports the MCP SDK or calls Rovo tools; every other module receives plain TypeScript objects and is testable without a live Bitbucket connection. The Pipeline Orchestrator drives five sequential stages: Inventory Extractor → Relationship Extractors (parallelizable per-repo, except DuplicateCode which runs once after all files are cached) → Health Scorer → optional LLM Client → Report Generator. `better-sqlite3` acts as a write-through cache throughout; if the scan crashes, the next run skips repos whose SHA is unchanged. The report generator serializes graph topology to a single inline `<script>const GRAPH_DATA = {...};</script>` block (~200KB for 200 repos) and builds the Cytoscape.js visualization entirely in the browser.

**Major components:**
1. `src/mcp/client.ts` — Sole Rovo MCP contact; exposes `listRepos`, `getFileContents`, `getCommits`; owns the `p-queue` rate-limit adapter (concurrency: 5); 401/429 handling with backoff
2. `src/inventory/extractor.ts` — Enriches repo list with manifest presence, language, owner, active flag; SHA-cache gate for the whole pipeline
3. `src/relationships/` — Four extractors implementing `RelationshipExtractor` interface; PackageDeps/ApiCalls/Infra run in parallel per-repo; DuplicateCode runs once cross-repo as final step
4. `src/health/scorer.ts` — Pure computation: staleness, orphan, bus-factor, duplication, in-degree, betweenness centrality scores; writes pre-computed values to SQLite
5. `src/llm/client.ts` — Optional; SHA-keyed cache check before any API call; hard repo count cap and per-repo token budget
6. `src/report/generator.ts` — Reads all tables; serializes topology-only JSON into the HTML bundle; Vite + singlefile plugin produces the deliverable

**Key schema tables:** `scans`, `repos` (with `head_sha` cache key + pre-computed scores), `relationships` (with `edge_type`, `weight`, `evidence` JSON), `llm_summaries` (UNIQUE on `repo_id, head_sha`), `file_cache`. WAL mode enabled from initialization.

### Critical Pitfalls

1. **Shallow file-tree fetches silently miss nested manifests** — Bitbucket source tree API returns depth=1 by default. Always pass `max_depth=3`; increase only when workspace-level indicators signal deeper structure. Verify with a monorepo fixture test in Phase 1 before building further.

2. **Rate limits hit mid-scan, producing half-populated data without error** — 1,000 authenticated requests/hour is the default limit. At 200 repos × ~20 files = 4,000 calls, this limit is reachable. The MCP adapter must detect 429 responses, read `Retry-After`, backoff with jitter, track in-process call counts, and mark failed fetches explicitly — never silently skip them.

3. **TypeScript path aliases are AST-opaque regardless of parser choice** — `oxc-parser`, `ts-morph`, and `@babel/parser` all return the raw alias string without resolution. Parse `tsconfig.json` `compilerOptions.paths` and build a per-repo alias resolver before emitting any import edge. Without this, aliased internal imports produce no graph edges and centrality scores undercount heavily-aliased shared packages.

4. **LLM pass runs unbounded without a cost ceiling** — Hard 8K input token cap per repo, hard total-scan token ceiling, SHA-keyed cache skip for unchanged repos. All four guards (opt-in flag, per-repo cap, total ceiling, SHA cache) are required before the LLM client is usable. Typical cost with all guards: ~$0.40 for 200 repos.

5. **Centrality metric mismatch — PageRank is wrong for "load-bearing" detection** — PageRank inflates transitive utility libraries and is unstable across minor graph changes. Use in-degree (direct fan-in count) as the primary load-bearing signal and betweenness centrality as the critical-path signal. Both are pre-computed in the Health Scorer and stored in the `repos` table. Betweenness is O(V×E) — fine at 200 nodes, ~500 edges.

---

## Implications for Roadmap

### Phase 1: Foundation — MCP Adapter + Inventory + Storage

**Rationale:** Nothing else in the pipeline runs without a validated MCP connection, a SQLite schema with WAL mode, and the SHA-based cache gate. Isolating the adapter as the sole MCP contact point means every later phase is testable without a live Bitbucket connection. This phase also forces early discovery of Rovo MCP parameter quirks (file-tree depth, deprecated transport) before they become Phase 2/3 blockers.

**Delivers:** CLI that produces a SQLite database of all repos with metadata. Independently useful: query which repos exist, their languages, last-commit dates, and active status.

**Addresses features:** Repo inventory table, SHA-keyed cache architecture, scan progress output, `--workspace` and `--active-days` CLI flags, schema versioning table.

**Avoids pitfalls:** C1 (validate `max_depth=3` with a monorepo fixture test here), C2 (rate-limit retry wrapper built into adapter from day one), C4 (scan session model + WAL mode), H7 (401 detection, fail loudly), L3 (schema versioning from day one).

**Research flag: NEEDS EARLY VALIDATION** — confirm that Rovo MCP `bitbucketRepoContent` exposes `max_depth` or equivalent; if not, a direct Bitbucket REST API fallback for tree enumeration must be designed here. Also validate the Streamable HTTP transport (non-deprecated) against the actual Rovo server before committing to the adapter design.

---

### Phase 2: Package Dependency Graph + Critical-Path Visualization

**Rationale:** Package dependencies (manifests + light AST) produce the most reliable and highest-volume graph edges. Fan-in counts derived from these edges directly power the killer demo. Shipping the HTML report here — even with basic styling — means the core value proposition is demonstrable before Phase 3 begins.

**Delivers:** Static HTML report showing which repos depend on which. Node sizes proportional to in-degree, top 10% critical nodes highlighted, shortest-path overlay. This IS the killer demo at minimum viable fidelity.

**Uses from STACK.md:** `oxc-parser` + tsconfig alias resolver; `tree-sitter-python`; `better-sqlite3` relationships table; Cytoscape.js with `dagre` layout; Vite + `vite-plugin-singlefile`.

**Implements architecture components:** PackageDepsExtractor, Health Scorer (in-degree + betweenness centrality + orphan detection), Report Generator v1.

**Critical constraint:** Alias resolver (`tsconfig` `paths` parsing) must be in place before any JS/TS import edge is emitted (Pitfall C3). This is a Phase 2 prerequisite — not optional, not Phase 3.

**Avoids pitfalls:** C3 (alias resolver required), H1 (in-degree + betweenness as primary scores, not PageRank), H2 (default top-20 node view + dagre layout), H4 (staleness requires fan-in context to distinguish frozen library from dark matter), M4 (indexes on source/target edge traversal directions from the start).

**Research flag:** Validate tsconfig alias patterns in the target repo fleet (especially `@/` prefix common in Next.js/Vite projects) before full extractor implementation.

---

### Phase 3: Full Relationship Map

**Rationale:** API call, shared infrastructure, and duplicate-code edges add coverage depth but the graph is already useful without them. Placing them here keeps Phase 2 shippable independently. DuplicateCode runs last within this phase — it requires the full cross-repo corpus and is the slowest extractor (~2–3 minutes at 200 repos).

**Delivers:** Complete four-edge-type relationship graph. Health scores extended with staleness, bus-factor (commit author Lorenz coefficient), and duplication-cluster membership. `--skip-extractors duplicate-code` flag for faster iteration.

**Implements architecture components:** ApiCallExtractor (AST call-site detection + confidence levels — not string grep), InfraExtractor (Terraform/Helm resource name cross-reference), DuplicateCodeExtractor (jscpd with exclusion list).

**Avoids pitfalls:** H5 (exclusion list: node_modules/, dist/, *.lock, *.generated.*, files < 50 LOC), H6 (call-site AST detection; env-var URLs recorded as "unknown-host" not fabricated edges), M1 (Python namespace packages via pyproject.toml root, not `__init__.py` walk), M2 (pnpm/yarn lockfile resolution for hoisted deps), M3 (leaf-application vs orphan heuristic via Dockerfile/entrypoint presence).

**Staleness rule:** "Stale" requires BOTH no commits beyond threshold AND fan-in > 0. A frozen shared library with dependents is different from a genuine dark-matter orphan.

**Research flag:** Validate jscpd `detectClones()` programmatic API behavior with the cross-repo file cache directory structure before building the DuplicateCode extractor.

---

### Phase 4: Report Polish + Interactive Graph

**Rationale:** Data is complete after Phase 3. Phase 4 makes it navigable and actionable: filter panel, action-oriented metric guidance, scan delta view, and HTML size budget enforcement.

**Delivers:** Full product — single-file HTML with filter panel (edge type toggles, language checkboxes, health-status filter, top-N slider), click-to-side-panel repo detail, critical-path toggle, health findings panel (top-5 per signal), scan delta summary ("3 new dependencies detected, 2 repos went stale since last scan 14 days ago"), and per-metric WARN/CRITICAL action guidance with suggested actions.

**Key constraint:** Inline JSON must be graph topology only — target < 500KB. Move verbose data (file-level import lists, LLM summaries, duplication details) to companion `data/` files loaded on demand, or deflate-compress the payload at build time. Test in Firefox and Safari, not just Chrome.

**Avoids pitfalls:** H2 (dagre layout default, edge-type layers off except PACKAGE_DEP by default, top-N slider with expand-neighborhood interaction), H3 (inline JSON size budget), M5 (scan delta if previous scan exists), M7 (every metric: value + threshold + status + suggested action).

---

### Phase 5: LLM Semantic Pass (opt-in)

**Rationale:** Entirely optional — the tool is complete without it. LLM adds human-readable repo summaries and domain auto-categorization for flagged repos (high fan-in, orphans, dup-cluster members). Placed last because it requires health scores to be correct and its cost structure demands SHA-cache and token budgets be battle-tested before any real spend occurs.

**Delivers:** `--llm` flag triggering per-repo summaries for flagged repos. Summaries appear in the node click side panel. `llm_summaries` table keyed on `(repo_id, head_sha)`. Estimated cost with all guards active: ~$0.40 for 200 repos.

**Guards required before this phase is shippable:** Hard 8K input token cap per repo (sample manifests + README + entrypoints if over budget). Hard total-scan token ceiling with `llm_skipped` marking when exhausted. `--llm-max-repos N` defaulting to 10. Actual file content always included in the prompt — never summarize from repo name alone. Structured JSON output with a `confidence` field. Token usage logged per repo to scan metadata.

**Avoids pitfalls:** C5 (unbounded LLM cost), M6 (hallucination from name-only context).

---

### Phase Ordering Rationale

- MCP adapter isolation must come first — it is the single point of failure for everything downstream, and its parameter quirks must be discovered in Phase 1, not mid-Phase 3.
- The SHA-cache gate belongs in Phase 1 — adding it retroactively after Phase 2 breaks the re-scan cost model design.
- Package dependency edges come before API/infra/dup edges because they are most reliable, produce the highest edge volume, and directly power the killer demo. The graph is useful after Phase 2 alone.
- The tsconfig alias resolver is a Phase 2 prerequisite, not a Phase 3 nice-to-have. Every import edge emitted without it is potentially wrong.
- DuplicateCode is the last extractor in Phase 3 because it needs the full cross-repo corpus and is the slowest; it must not block Phase 2 shippability.
- Report polish (Phase 4) waits until the data model is stable.
- LLM (Phase 5) is last because its cost model depends on health scores being correct and its SHA cache depends on the persistence layer being stable.

### Research Flags

Phases needing deeper research or early validation during implementation:
- **Phase 1:** Validate that `bitbucketRepoContent` exposes `max_depth` or equivalent. If not, the Bitbucket REST API fallback for tree enumeration must be designed here. Also validate the Streamable HTTP MCP transport against the actual Rovo server.
- **Phase 2:** Validate tsconfig alias patterns in the target repo fleet before full extractor implementation.
- **Phase 3:** Validate jscpd `detectClones()` programmatic API with the cross-repo file cache directory structure.

Phases with well-documented patterns (skip additional research-phase):
- **Phase 4:** Vite + singlefile + Cytoscape.js report pattern is confirmed and well-documented at this scale.
- **Phase 5:** Anthropic SDK prompt caching is fully documented. SHA-keyed cache pattern is straightforward.

---

## Confidence Assessment

| Area | Confidence | Notes |
|------|------------|-------|
| Stack | HIGH | npm versions confirmed; MCP SDK transport specifics are MEDIUM due to fast movement; Biome 2.0 config format needs validation on setup |
| Features | HIGH | Feature boundaries well-defined; accuracy expectations documented (60–80% API edges, ~50% infra edges); LLM cost estimate validated at ~$0.002/repo |
| Architecture | HIGH | Pipeline pattern, component boundaries, and SQLite schema verified against official Rovo MCP + Bitbucket API docs; rate-limit math confirmed |
| Pitfalls | HIGH | All critical and high-severity pitfalls documented with concrete prevention strategies; centrality metric tension resolved with clear recommendation |

**Overall confidence:** HIGH

The main unresolved gap is whether `bitbucketRepoContent` exposes `max_depth` as a parameter via the MCP tool wrapper. This is the single highest-risk unknown and must be probed on Day 1 of Phase 1.

### Gaps to Address

- **`max_depth` MCP parameter availability:** Unknown whether Rovo MCP `bitbucketRepoContent` exposes `max_depth`. If not, a direct Bitbucket REST API fallback for tree enumeration must be built in Phase 1.
- **Streamable HTTP transport validation:** SSE transport is deprecated (June 2026 EOL). Validate the Streamable HTTP transport against the actual Rovo server in Phase 1 before finalizing the adapter design.
- **tsconfig alias patterns in target fleet:** A quick manual survey before Phase 2 saves implementation rework.
- **jscpd path API behavior:** Validate `detectClones()` with the cross-repo file cache directory structure before building the DuplicateCode extractor.

---

## Resolved Cross-Research Tensions

| Tension | Resolution |
|---------|-----------|
| Architecture says PageRank for criticality; Pitfalls says in-degree + betweenness | **Use in-degree as primary "load-bearing" score and betweenness centrality as "critical path" score. Store both. Do not use PageRank as the primary signal.** PageRank is unstable at this graph size and inflates transitive utility libraries. Betweenness is O(V×E) — fine at 200 nodes. |
| Architecture says ~4,000 file reads fits within rate limits; Pitfalls says 1,000/hr default will breach mid-scan | **Both are correct for different limit tiers.** Design for the conservative 1,000/hr default. The rate-aware retry layer is required from Phase 1. Never silently skip a failed fetch — mark it `fetch_failed` and surface data-completeness warnings in the report header. |
| Stack picks oxc-parser; Pitfalls warns tsconfig aliases are AST-opaque | **Not a conflict — both are correct.** oxc-parser is the right parser. A tsconfig alias resolver is required before any import edge is emitted, regardless of parser choice. This is a Phase 2 prerequisite. |
| Features sees LLM pass as differentiator at ~$0.40/scan; Pitfalls warns no cost ceiling | **The $0.40 estimate is achievable only with all four guards in place:** opt-in flag (default off), 8K input token hard cap per repo, total-scan token ceiling, SHA-keyed cache skip for unchanged repos. Without all four, costs balloon. |

---

## Sources

### Primary (HIGH confidence)
- Rovo MCP Supported Tools — Bitbucket Cloud tools list, auth requirements: https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/
- Bitbucket Cloud API Rate Limits (official): https://support.atlassian.com/bitbucket-cloud/docs/api-request-limits/
- Cytoscape.js documentation — algorithms, layouts, TypeScript support: https://js.cytoscape.org/
- Anthropic prompt caching docs — `cache_control` API confirmed: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- better-sqlite3 GitHub — node:sqlite comparison, version confirmation: https://github.com/WiseLibs/better-sqlite3
- `@modelcontextprotocol/sdk` npm — v1.29.0 confirmed: https://www.npmjs.com/package/@modelcontextprotocol/sdk
- oxc-parser npm + architecture docs — v0.126.0, ESM import/export return structure: https://www.npmjs.com/package/oxc-parser
- vite-plugin-singlefile npm — v2.3.2, single-file inlining pattern confirmed: https://www.npmjs.com/package/vite-plugin-singlefile
- Atlassian Rovo MCP Bitbucket Cloud GA (Sep 2025): https://www.atlassian.com/blog/bitbucket/the-atlassian-rovo-mcp-server-now-supports-bitbucket-cloud

### Secondary (MEDIUM confidence)
- deprank (PageRank for codebases) — validates algorithm choice at repo level: https://github.com/codemix/deprank
- jscpd GitHub — `detectClones()` programmatic API confirmed, path-based: https://github.com/kucherenko/jscpd
- Rovo MCP transport deprecation (SSE to Streamable HTTP, June 2026): https://support.atlassian.com/atlassian-rovo-mcp-server/docs/use-atlassian-rovo-mcp-server/
- SimHash clone detection accuracy — near-miss Type 1–2 effectiveness: https://ieeexplore.ieee.org/document/6079770/
- Static analysis dependency accuracy baseline (72–77%): https://onlinelibrary.wiley.com/doi/full/10.1002/spe.2421
- Graph centrality measures — betweenness vs PageRank pitfalls: https://memgraph.com/blog/betweenness-centrality-and-other-centrality-measures-network-analysis
- LLM API pricing 2026 — ~$0.002/repo estimate validation: https://benchlm.ai/llm-pricing
- Bitbucket source tree API pagination: https://developer.atlassian.com/cloud/bitbucket/rest/api-group-source/

### Tertiary (LOW confidence — needs implementation validation)
- tree-sitter Node bindings — Python import extraction patterns: https://github.com/tree-sitter/py-tree-sitter
- TypeScript path alias resolution pitfalls: https://github.com/vercel/turborepo/discussions/620
- Duplicate code detection false positive patterns: https://github.com/boyter/dcd

---
*Research completed: 2026-04-19*
*Ready for roadmap: yes*
