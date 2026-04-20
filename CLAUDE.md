<!-- GSD:project-start source:PROJECT.md -->
## Project

**Bitbucket Review**

A solo-use tool that inventories active Bitbucket Cloud repositories via the Rovo MCP server, analyzes their source code, and maps the relationships between them. It produces three artifacts from a single on-demand scan: a searchable inventory, a relationship graph, and a health report — all surfaced through a static HTML report with an embedded interactive graph.

**Core Value:** **Reveal the critical paths in the repo landscape.** If everything else fails, this must answer: *which repos are load-bearing across many others, and which are dark matter I've forgotten about?*

### Constraints

- **Tech stack**: Language TBD during planning (Node/TS or Python both plausible — Node/TS likely because Rovo MCP clients are Node-first and the JS ecosystem for static HTML + interactive graphs is mature) — reason: minimize integration friction with Rovo MCP and AST tooling.
- **Persistence**: Local files only (JSON/SQLite) — reason: solo use, zero ops, easy backup, no database to run.
- **Visualization**: Static HTML with an embedded interactive graph (Cytoscape.js / D3 candidates) — reason: portable, no server, opens in any browser, easy to share a snapshot.
- **LLM cost**: LLM pass is opt-in and cached — reason: tight budget. AST + manifests must carry the baseline; LLM adds colour only where it matters.
- **Time**: ~1 week of evening work (weeklong v1) — reason: user chose to stretch scope rather than trim. Phases must be ordered so each one is independently useful if work stops early.
- **Dependencies**: Bitbucket Rovo MCP server (already configured) — reason: sole source of truth for repo discovery and source-code access.
- **Platform**: Bitbucket Cloud only — reason: Rovo MCP is Cloud-first; Data Center is explicitly out of scope.
<!-- GSD:project-end -->

<!-- GSD:stack-start source:research/STACK.md -->
## Technology Stack

## Recommended Stack
### 1. Primary Language / Runtime
| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| Node.js | 22 LTS | Runtime | LTS, ships with native `node:sqlite` experimental module, required by MCP SDK (>=18) |
| TypeScript | 5.8.x | Language | Type safety on top of Node; `ts-morph` wraps the TS compiler; oxc-parser returns TS-ESTree AST — both are TS-native |
### 2. MCP Client Library
| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `@modelcontextprotocol/sdk` | ^1.29.0 | Talk to the Rovo MCP server | Only official TypeScript MCP client; Rovo MCP is protocol-compliant |
- `bitbucketRepository` — list/get repos (workspace, language, size, last commit)
- `bitbucketRepoContent.files.get` — read file/directory contents at a ref (critical for AST analysis)
- `bitbucketWorkspace` — list workspaces
### 3. AST Parsers
#### JS / TS
| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `oxc-parser` | ^0.126.0 | JS/TS/JSX/TSX AST parsing + import/export extraction | Fastest option by a large margin (Rust-backed); returns ESM import/export data directly without a second AST walk; 99.97% TS syntax coverage against official TS test suite; ~287 dependents on npm |
#### Python
| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `tree-sitter` | ^0.23.x | Parser harness | Maintained Node bindings; used as the grammar host |
| `tree-sitter-python` | ^0.23.x | Python grammar | Official grammar maintained by tree-sitter org |
### 4. Duplicate-Code / Clone Detection
| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `jscpd` | ^4.0.x | Cross-repo duplicate code detection | Only mature, multi-language, programmatic clone detector available as a pure Node package |
### 5. Local Persistence Layer
| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `better-sqlite3` | ^12.9.0 | Primary persistence (inventory, graph edges, health scores) | Synchronous API, fastest Node SQLite option, production-grade, no native-module flag required |
| Plain JSON files | — | LLM cache (keyed by commit SHA), raw scan snapshots | Trivial write/read; cache entries are self-contained; no schema migration needed |
### 6. HTML Report Generator
| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| Vite | ^6.x | Build tool for the report UI | Bundles TypeScript + Cytoscape.js into a self-contained file |
| `vite-plugin-singlefile` | ^2.3.2 | Inlines all JS/CSS into index.html | Produces a single portable .html file — no assets folder, no server needed |
| React (or Preact) | ^19.x (React) / ^10.x (Preact) | UI framework for the report | Component model for inventory table + graph panel + filter controls |
### 7. Interactive Graph Library
| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| Cytoscape.js | ^3.33.2 | Dependency graph visualization | Best balance of built-in graph algorithms, layout options, filter/search API, and TypeScript support for this scale |
- `cytoscape-dagre` — hierarchical layout (best for showing dependency direction)
- `cytoscape-cose-bilkent` — force-directed layout (better for exploring clusters)
- `cytoscape-popper` — tooltips on hover (repo metadata, health score)
### 8. LLM SDK (Opt-in Semantic Pass)
| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `@anthropic-ai/sdk` | ^0.90.0 | Claude API client for semantic analysis | Native prompt caching support via `cache_control` parameter; Claude is the tightest-budget option with caching |
### 9. Test Framework and Linter
| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| Vitest | ^3.x | Unit and integration testing | Native ESM + TypeScript support, zero config with Vite, 10-20x faster than Jest in watch mode |
| Biome | ^2.x | Linting + formatting | Single binary (no deps), replaces ESLint + Prettier, 15-50x faster; Biome 2.0 (June 2025) added type-aware rules |
## Alternatives Considered
| Category | Recommended | Alternative | Why Not |
|----------|-------------|-------------|---------|
| Runtime | Node.js + TypeScript | Python | No official MCP Python client for Rovo; Python AST stdlib is not usable from Node; JS viz ecosystem is stronger |
| Runtime | Node.js + TypeScript | Rust / Go | No first-party MCP SDK; no Cytoscape.js; wrong tool for a glue-layer CLI |
| JS/TS parser | `oxc-parser` | `ts-morph` | ts-morph spins up TS compiler (slow); overkill for syntax-level import extraction |
| JS/TS parser | `oxc-parser` | `@babel/parser` | Slower, requires separate traversal pass for imports, no performance advantage |
| Python parser | tree-sitter | Python subprocess + `ast` | Adds Python runtime dependency for users; subprocess-per-file overhead |
| Persistence | `better-sqlite3` | `node:sqlite` | Experimental, requires `--experimental-sqlite` flag, not stable in Node 22 |
| Persistence | `better-sqlite3` | `lowdb` | Too slow for relational queries across 200 repos × thousands of edges |
| Graph viz | Cytoscape.js | Sigma.js | WebGL for 100K+ nodes is overkill; sparse docs; no built-in graph algorithms |
| Graph viz | Cytoscape.js | D3 force-graph | Requires implementing centrality/layout algorithms from scratch; wrong for a 1-week build |
| Graph viz | Cytoscape.js | `@antv/g6` | English docs inconsistent; Alibaba-origin ecosystem; smaller Western community |
| Report output | Vite + singlefile | Eleventy / Astro | SSG frameworks add complexity for what is a single-page data dashboard |
| LLM SDK | `@anthropic-ai/sdk` | Vercel AI SDK | May not correctly pass `cache_control` to Anthropic; active issue in repo |
| Test | Vitest | Jest | Requires TypeScript transform config; slower watch mode; no ESM-native support |
| Lint | Biome | ESLint + Prettier | Two tools + ~127 packages vs one binary; speed difference irrelevant at this scale but DX is better |
## Installation
# Core runtime
# AST + analysis
# LLM
# Report UI (in src/report-ui/)
# Dev dependencies
# Types
## Version Pinning Summary
| Package | Version | Confidence | Source |
|---------|---------|-----------|--------|
| `@modelcontextprotocol/sdk` | ^1.29.0 | MEDIUM-HIGH | npm search result (fast-moving; pin to minor) |
| `oxc-parser` | ^0.126.0 | HIGH | npm (releases every few days; semver unstable below 1.0) |
| `ts-morph` | ^28.0.0 | HIGH | npm confirmed |
| `tree-sitter` | ^0.23.x | MEDIUM | Based on Node bindings ecosystem; verify on install |
| `tree-sitter-python` | ^0.23.x | MEDIUM | Matches tree-sitter version requirement |
| `better-sqlite3` | ^12.9.0 | HIGH | npm confirmed latest |
| `jscpd` | ^4.0.x | MEDIUM | npm active; programmatic API confirmed |
| `cytoscape` | ^3.33.2 | HIGH | npm confirmed, blog release verified |
| `vite-plugin-singlefile` | ^2.3.2 | HIGH | npm confirmed |
| `@anthropic-ai/sdk` | ^0.90.0 | HIGH | npm confirmed |
| `vitest` | ^3.x | MEDIUM-HIGH | Well-known; verify latest on install |
| `@biomejs/biome` | ^2.x | MEDIUM | v2.0 released June 2025; new major — validate config format |
## Rovo MCP Constraints (Stack-Critical Notes)
## Sources
- [@modelcontextprotocol/sdk npm](https://www.npmjs.com/package/@modelcontextprotocol/sdk) — version 1.29.0 confirmed
- [Atlassian Rovo MCP Supported Tools](https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/) — Bitbucket Cloud tools list verified
- [Atlassian Rovo MCP Bitbucket Cloud announcement](https://www.atlassian.com/blog/bitbucket/the-atlassian-rovo-mcp-server-now-supports-bitbucket-cloud) — GA Sep 2025
- [oxc-parser npm](https://www.npmjs.com/package/oxc-parser) — version 0.126.0 confirmed
- [oxc-parser architecture docs](https://oxc.rs/docs/learn/architecture/parser) — ESM import/export return confirmed
- [ts-morph npm](https://www.npmjs.com/package/ts-morph) — version 28.0.0 confirmed
- [better-sqlite3 GitHub](https://github.com/WiseLibs/better-sqlite3/issues/1266) — node:sqlite comparison confirmed
- [better-sqlite3 npm](https://www.npmjs.com/package/better-sqlite3) — version 12.9.0 confirmed
- [Cytoscape.js blog 3.33.0](https://blog.js.cytoscape.org/2025/07/28/3.33.0-release/) — version and TypeScript support confirmed
- [vite-plugin-singlefile npm](https://www.npmjs.com/package/vite-plugin-singlefile) — version 2.3.2 confirmed
- [Anthropic prompt caching docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) — cache_control API confirmed
- [@anthropic-ai/sdk npm](https://www.npmjs.com/package/@anthropic-ai/sdk) — version 0.90.0 confirmed
- [jscpd GitHub](https://github.com/kucherenko/jscpd) — detectClones() API confirmed
- [Vitest vs Jest 2025 comparison](https://betterstack.com/community/guides/scaling-nodejs/vitest-vs-jest/) — performance claims cross-referenced
- [Biome 2.0 vs ESLint 2025](https://medium.com/@harryespant/biome-vs-eslint-the-ultimate-2025-showdown-for-javascript-developers-speed-features-and-3e5130be4a3c) — Biome 2.0 type-aware rules confirmed
<!-- GSD:stack-end -->

<!-- GSD:conventions-start source:CONVENTIONS.md -->
## Conventions

Conventions not yet established. Will populate as patterns emerge during development.
<!-- GSD:conventions-end -->

<!-- GSD:architecture-start source:ARCHITECTURE.md -->
## Architecture

Architecture not yet mapped. Follow existing patterns found in the codebase.
<!-- GSD:architecture-end -->

<!-- GSD:skills-start source:skills/ -->
## Project Skills

No project skills found. Add skills to any of: `.claude/skills/`, `.agents/skills/`, `.cursor/skills/`, or `.github/skills/` with a `SKILL.md` index file.
<!-- GSD:skills-end -->

<!-- GSD:workflow-start source:GSD defaults -->
## GSD Workflow Enforcement

Before using Edit, Write, or other file-changing tools, start work through a GSD command so planning artifacts and execution context stay in sync.

Use these entry points:
- `/gsd-quick` for small fixes, doc updates, and ad-hoc tasks
- `/gsd-debug` for investigation and bug fixing
- `/gsd-execute-phase` for planned phase work

Do not make direct repo edits outside a GSD workflow unless the user explicitly asks to bypass it.
<!-- GSD:workflow-end -->



<!-- GSD:profile-start -->
## Developer Profile

> Profile not yet configured. Run `/gsd-profile-user` to generate your developer profile.
> This section is managed by `generate-claude-profile` -- do not edit manually.
<!-- GSD:profile-end -->
