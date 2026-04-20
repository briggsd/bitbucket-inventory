# Bitbucket Review

## What This Is

A solo-use tool that inventories active Bitbucket Cloud repositories via the Rovo MCP server, analyzes their source code, and maps the relationships between them. It produces three artifacts from a single on-demand scan: a searchable inventory, a relationship graph, and a health report — all surfaced through a static HTML report with an embedded interactive graph.

## Core Value

**Reveal the critical paths in the repo landscape.** If everything else fails, this must answer: *which repos are load-bearing across many others, and which are dark matter I've forgotten about?*

## Requirements

### Validated

<!-- Shipped and confirmed valuable. -->

(None yet — ship to validate)

### Active

<!-- Current scope. Building toward these. Weeklong v1. -->

- [ ] Fetch inventory of active Bitbucket Cloud repositories via Rovo MCP
- [ ] Define "active" as commit recency (tunable threshold, default 90 days)
- [ ] Capture per-repo metadata (language, size, owners, last-commit, manifest files)
- [ ] Parse JS/TS package manifests (package.json, yarn/pnpm lock) for dependencies
- [ ] Parse Python package manifests (pyproject.toml, requirements.txt, Pipfile) for dependencies
- [ ] AST-level import analysis for JS/TS and Python to augment manifest data
- [ ] Detect API / service-call relationships (HTTP/gRPC endpoints referenced across repos)
- [ ] Detect shared infrastructure / data relationships (shared DBs, queues, buckets, infra code)
- [ ] Detect duplicated / copy-pasted code across repos
- [ ] Optional LLM-assisted semantic pass (opt-in per-repo, default off, cached)
- [ ] Persist inventory and graph to local files (JSON/SQLite)
- [ ] Health scoring: stale/abandoned repos
- [ ] Health scoring: orphan repos (no consumers)
- [ ] Health scoring: high fan-in / bus-factor repos
- [ ] Health scoring: duplicated-code clusters
- [ ] Static HTML report: inventory table + interactive graph + health findings
- [ ] Critical-path visualization in the interactive graph (load-bearing repos highlighted)
- [ ] Manual, on-demand re-scan workflow

### Out of Scope

<!-- Explicit boundaries. Includes reasoning to prevent re-adding. -->

- Bitbucket Data Center / Server support — target is Bitbucket Cloud where Rovo MCP is first-class
- Team / multi-user dashboards — this is a solo tool; shared deployment is a future milestone
- Scheduled / cron-driven scans — manual on-demand only for v1 (scheduling adds ops surface)
- Incremental delta-scan by commit SHA — nice-to-have but not blocking v1
- Runtime telemetry / tracing-based relationship detection — static analysis only
- Languages beyond JS/TS and Python — Java/.NET/Go manifests may be read opportunistically but not treated as first-class for v1
- Persisting to a graph database (Neo4j etc.) — local files (JSON/SQLite) cover solo-use query needs

## Context

- **Domain:** internal code-intelligence / repo-inventory tooling. Similar in spirit to Backstage, Sourcegraph, CodeSee, but solo-scale and read-only.
- **Bitbucket Rovo MCP:** already configured and available in the user's environment — auth/setup is not a blocker. Rovo is the primary integration; fallbacks to REST API are only if a specific capability is missing.
- **Scale:** 50–200 active repos. Large enough to benefit from caching/batching, small enough that a single scan should complete in minutes, not hours.
- **Languages:** JS/TS and Python dominate. These drive the AST parser choice (e.g., `@babel/parser`/`ts-morph` and `ast`/`tree-sitter-python`).
- **LLM budget:** tight. The LLM pass is opt-in and should only run on repos flagged as interesting (high fan-in, orphaned, or user-selected). Cache results keyed on commit SHA so unchanged repos never re-spend.
- **Outputs:** equally weighted — inventory + graph + health report. A missing pillar means the product has failed its core promise.
- **Killer demo:** a single view that highlights the 5–10 repos everyone else depends on (critical paths), alongside the "dark matter" repos nobody depends on. That combination is the aha moment.

## Constraints

- **Tech stack**: Language TBD during planning (Node/TS or Python both plausible — Node/TS likely because Rovo MCP clients are Node-first and the JS ecosystem for static HTML + interactive graphs is mature) — reason: minimize integration friction with Rovo MCP and AST tooling.
- **Persistence**: Local files only (JSON/SQLite) — reason: solo use, zero ops, easy backup, no database to run.
- **Visualization**: Static HTML with an embedded interactive graph (Cytoscape.js / D3 candidates) — reason: portable, no server, opens in any browser, easy to share a snapshot.
- **LLM cost**: LLM pass is opt-in and cached — reason: tight budget. AST + manifests must carry the baseline; LLM adds colour only where it matters.
- **Time**: ~1 week of evening work (weeklong v1) — reason: user chose to stretch scope rather than trim. Phases must be ordered so each one is independently useful if work stops early.
- **Dependencies**: Bitbucket Rovo MCP server (already configured) — reason: sole source of truth for repo discovery and source-code access.
- **Platform**: Bitbucket Cloud only — reason: Rovo MCP is Cloud-first; Data Center is explicitly out of scope.

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Bitbucket Cloud only (not Data Center) | Rovo MCP is Cloud-first; scoping keeps integration clean | — Pending |
| Rovo MCP as primary integration (not direct REST) | Already configured; richer semantics; fewer auth hoops | — Pending |
| All three outputs equal (inventory + graph + health) | User explicitly rated them equally critical | — Pending |
| All four relationship types in v1 (deps, API, infra, dup) | User wants full relationship map; critical-path viz needs them | — Pending |
| Deep AST + opt-in LLM (not metadata-only, not always-LLM) | AST gives structure cheaply; LLM reserved for semantic gaps | — Pending |
| Local files (JSON/SQLite) over graph DB | Solo use; zero ops; portable snapshots | — Pending |
| Static HTML report (not CLI-only, not web app) | Shareable, portable, no backend to run | — Pending |
| Manual on-demand scans (not scheduled) | Avoid cron/ops surface for v1; user triggers when needed | — Pending |
| Phases ordered for incremental usefulness | Weeklong scope; user can stop early and still have value | — Pending |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `/gsd-complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

---
*Last updated: 2026-04-19 after initialization*
