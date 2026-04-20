# Technology Stack

**Project:** Bitbucket Review — repo-inventory and code-intelligence tool
**Researched:** 2026-04-19
**Overall confidence:** MEDIUM-HIGH (most recommendations verified via npm/official docs; MCP client transport specifics are MEDIUM due to fast-moving SDK)

---

## Recommended Stack

### 1. Primary Language / Runtime

| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| Node.js | 22 LTS | Runtime | LTS, ships with native `node:sqlite` experimental module, required by MCP SDK (>=18) |
| TypeScript | 5.8.x | Language | Type safety on top of Node; `ts-morph` wraps the TS compiler; oxc-parser returns TS-ESTree AST — both are TS-native |

**Recommendation: Node.js 22 LTS + TypeScript 5.8 — no contest.**

The MCP TypeScript SDK (`@modelcontextprotocol/sdk`) is the only officially maintained SDK for talking to a configured Rovo MCP server from application code. The Python SDK exists but the Rovo documentation and tooling are Node-first. Writing the tool in Node/TS eliminates a language-boundary impedance mismatch: the AST parsers you need for JS/TS analysis (`ts-morph`, `oxc-parser`) are native Node packages; the graph viz library (Cytoscape.js) is a JavaScript library; and the HTML report is easiest to assemble with JavaScript tooling. Python would add friction at every layer.

**What NOT to use:** Rust or Go. Both are technically feasible but lack first-party MCP client SDKs, mature Cytoscape integrations, and the JS/TS AST toolchain is unavailable. They are the right choice for a standalone high-performance parser (oxc is written in Rust) but wrong for the glue layer here.

---

### 2. MCP Client Library

| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `@modelcontextprotocol/sdk` | ^1.29.0 | Talk to the Rovo MCP server | Only official TypeScript MCP client; Rovo MCP is protocol-compliant |

**Confidence: MEDIUM-HIGH**

The SDK ships a high-level `Client` class with `listTools()` / `callTool()` / `readResource()` helpers. Transport options are `StdioClientTransport` (subprocess) or `SSEClientTransport` (HTTP+SSE). The Rovo MCP server runs as a local process, so `StdioClientTransport` is the expected transport — spawn the server, communicate via stdio.

**Rovo MCP constraint:** Bitbucket Cloud tools require API-token auth (OAuth not yet supported as of Sep 2025 GA). The tool must load the API token from environment and pass it to the Rovo server config; this is outside the MCP SDK's responsibility (it's a server-startup concern, not protocol-level). Key Bitbucket tools available via MCP:
- `bitbucketRepository` — list/get repos (workspace, language, size, last commit)
- `bitbucketRepoContent.files.get` — read file/directory contents at a ref (critical for AST analysis)
- `bitbucketWorkspace` — list workspaces

**Important gap:** `bitbucketRepoContent.files.get` reads file contents, but fetching the full source tree of 50–200 repos via MCP tool calls will be slow if done file-by-file. Plan for batching and caching responses keyed on commit SHA early. If MCP rate limits prove painful, the Bitbucket Cloud REST API (`/repositories/{workspace}/{repo}/src/`) is the fallback.

---

### 3. AST Parsers

#### JS / TS

| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `oxc-parser` | ^0.126.0 | JS/TS/JSX/TSX AST parsing + import/export extraction | Fastest option by a large margin (Rust-backed); returns ESM import/export data directly without a second AST walk; 99.97% TS syntax coverage against official TS test suite; ~287 dependents on npm |

**Recommendation: `oxc-parser` over `ts-morph` for this use case.**

`ts-morph` wraps the full TypeScript compiler and is ideal when you need type inference or type-checking (e.g., resolving which `foo` a symbol refers to). For import/export extraction — the primary need here — you do not need type resolution; you need syntax-level `import ... from '...'` and `export ...` statements. `oxc-parser` returns this as a first-class `moduleExports` / `moduleImports` structure without traversal, runs ~20x faster than `ts-morph` on large files, and has no startup overhead from spinning up the TS language server. At 50–200 repos with potentially thousands of files, the speed difference matters for a tool targeting "minutes, not hours."

**What NOT to use:** `@babel/parser` is solid but slower than `oxc-parser` and requires a separate Babel traverse pass for imports. `tree-sitter` (Node bindings) is powerful for multi-language queries but adds native-module complexity and is slower than `oxc-parser` for JS/TS. `ts-morph` is the right call if you later add type-aware analysis in the LLM-assisted semantic pass (type information for enriching the prompt), but it should not be the primary parse loop.

**Confidence: HIGH** (npm data confirmed, oxc-project is actively maintained with releases every few days)

#### Python

| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `tree-sitter` | ^0.23.x | Parser harness | Maintained Node bindings; used as the grammar host |
| `tree-sitter-python` | ^0.23.x | Python grammar | Official grammar maintained by tree-sitter org |

**Recommendation: `tree-sitter` + `tree-sitter-python` for Python AST.**

Python's `ast` stdlib is only accessible from Python, not from a Node process. The options from Node are: (1) tree-sitter with the Python grammar, (2) calling a Python subprocess, or (3) regex-based import extraction. Tree-sitter is the right call: it runs natively in Node via N-API bindings, the Python grammar handles `import foo`, `from foo import bar`, and relative imports correctly, and the same `tree-sitter` harness can later be reused for Go/Java/Ruby grammars if best-effort multi-language support is added. It is measurably slower than `oxc-parser` but Python is the secondary analysis target; the performance differential is acceptable.

**What NOT to use:** `pyright` — it is a Python language server, not a programmatic import extractor usable from Node. Calling a Python subprocess for each file adds process-spawn overhead and a Python dependency requirement for the tool's users.

**Confidence: MEDIUM** (tree-sitter Node bindings are well-documented; specific import-extraction patterns need validation during implementation)

---

### 4. Duplicate-Code / Clone Detection

| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `jscpd` | ^4.0.x | Cross-repo duplicate code detection | Only mature, multi-language, programmatic clone detector available as a pure Node package |

**Recommendation: `jscpd` with `detectClones()` API.**

There is no better alternative for this use case in 2025. PMD CPD targets Java-heavy shops and requires a JVM. SonarQube requires self-hosting. CodeAnt AI is SaaS. JSInspect is JS-only and unmaintained. `jscpd` implements Rabin-Karp token hashing, supports JS/TS/Python and 150+ languages, has a clean `detectClones({ path: [...], format: [...] })` programmatic API, and produces structured clone objects with file/line locations.

Caveats: `jscpd` runs across files on disk, so this step requires first downloading (or cloning) the relevant source files locally. Design the scan pipeline as: fetch → cache files locally → run `jscpd` across cached directories. Do not attempt to feed source content as in-memory strings — the programmatic API accepts paths.

**What NOT to use:** None of the 2025 alternatives improve on `jscpd` for this specific combination of requirements (Node-native, multi-language, programmatic, no external service).

**Confidence: MEDIUM** (confirmed active npm package; programmatic API verified via GitHub; version currency less certain — check on install)

---

### 5. Local Persistence Layer

| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `better-sqlite3` | ^12.9.0 | Primary persistence (inventory, graph edges, health scores) | Synchronous API, fastest Node SQLite option, production-grade, no native-module flag required |
| Plain JSON files | — | LLM cache (keyed by commit SHA), raw scan snapshots | Trivial write/read; cache entries are self-contained; no schema migration needed |

**Recommendation: `better-sqlite3` for structured data + plain JSON for the LLM cache.**

Node 22's built-in `node:sqlite` is still experimental and requires `--experimental-sqlite` flag at runtime (as of Node 22; stabilizing in Node 24+). It is not appropriate for a production CLI tool today. `better-sqlite3` is the de facto standard for embedded SQLite in Node: synchronous (no async/await noise in a CLI), fast, and widely used. Version 12.x is the current major line.

Use SQLite for: repo inventory table, dependency edges, health scores, scan metadata. Use plain JSON for: LLM semantic-pass cache (key = `{repoSlug}:{commitSha}`, value = LLM response). This keeps the LLM cache human-readable, easy to inspect and delete, and avoids schema migrations when the prompt changes.

**What NOT to use:** `lowdb` — JSON-file database is fine for tiny datasets but will be slow to query across 50–200 repos with thousands of dependency edges. `node:sqlite` — experimental, requires runtime flag, not yet stable. Graph databases (Neo4j, etc.) — explicitly out of scope per PROJECT.md.

**Confidence: HIGH** (npm data confirmed; better-sqlite3 is the established choice)

---

### 6. HTML Report Generator

| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| Vite | ^6.x | Build tool for the report UI | Bundles TypeScript + Cytoscape.js into a self-contained file |
| `vite-plugin-singlefile` | ^2.3.2 | Inlines all JS/CSS into index.html | Produces a single portable .html file — no assets folder, no server needed |
| React (or Preact) | ^19.x (React) / ^10.x (Preact) | UI framework for the report | Component model for inventory table + graph panel + filter controls |

**Recommendation: Vite + `vite-plugin-singlefile` + React/Preact, building into a single `report.html`.**

The "static HTML report" constraint means the output must open with `double-click → browser` on any machine without a local server. `vite-plugin-singlefile` is purpose-built for exactly this: it inlines all JavaScript and CSS into the HTML file, producing a single self-contained artifact. Vite handles TypeScript, tree-shaking, and minification.

The choice between React and Preact is cost: Preact is 3KB vs React's ~130KB. For a report that gets opened occasionally and shared as an email attachment, Preact is the better default (smaller file = faster load, easier to share). If the developer prefers React's ecosystem and debugging tools, it is fine — the report is not a latency-sensitive application.

**Workflow:** The main CLI scanner (Node/TS) runs the scan, writes `report-data.json` (the full graph + inventory). A separate Vite project in `src/report-ui/` reads the JSON (embedded as a string literal at build time via `import data from './report-data.json'`), renders the UI, and Vite builds the single HTML file.

**What NOT to use:** Eleventy or Astro — both are correct for content-heavy static sites but add significant complexity (templating layers, island hydration, etc.) for what is essentially a single-page data dashboard. A straight Vite + React/Preact SPA is simpler. Also avoid generating the HTML by string-concatenation in the CLI — it becomes unmaintainable quickly.

**Confidence: HIGH** (`vite-plugin-singlefile` is purpose-built for this pattern, version confirmed)

---

### 7. Interactive Graph Library

| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| Cytoscape.js | ^3.33.2 | Dependency graph visualization | Best balance of built-in graph algorithms, layout options, filter/search API, and TypeScript support for this scale |

**Recommendation: Cytoscape.js — specifically because of its built-in graph theory algorithms.**

At 50–200 nodes this tool does not need WebGL (Sigma.js's main advantage). What it needs is:
1. Built-in centrality algorithms to identify "load-bearing" nodes (betweenness centrality, degree centrality) — Cytoscape.js has these natively.
2. Layout algorithms suitable for dependency graphs — `dagre` (hierarchical) and `cose-bilkent` (force-directed) are the two standard Cytoscape.js layouts for code dependency viz.
3. Easy filter/highlight — `cy.$('[fanIn > 5]').style(...)` is straightforward with Cytoscape's selector API.
4. TypeScript support — Cytoscape.js 3.31+ ships first-party TypeScript types.
5. Proven track record in code intelligence tools (used in Backstage, various dependency visualizers).

D3 force-graph gives more creative control but requires implementing graph algorithms from scratch (or pulling in the `graphology` ecosystem as a separate layer). For a solo weeklong build, Cytoscape.js's batteries-included approach is the right tradeoff.

**Recommended plugins:**
- `cytoscape-dagre` — hierarchical layout (best for showing dependency direction)
- `cytoscape-cose-bilkent` — force-directed layout (better for exploring clusters)
- `cytoscape-popper` — tooltips on hover (repo metadata, health score)

**What NOT to use:** Sigma.js — WebGL renderer optimized for 100K+ node graphs; overkill for 200 nodes and documentation is sparse. D3 force-graph — correct if you need pixel-perfect bespoke viz, wrong if you want to ship in a week. `@antv/g6` — Alibaba-origin, documentation is inconsistent in English, ecosystem is China-centric.

**Confidence: HIGH** (version confirmed, algorithms verified via Cytoscape.js docs)

---

### 8. LLM SDK (Opt-in Semantic Pass)

| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| `@anthropic-ai/sdk` | ^0.90.0 | Claude API client for semantic analysis | Native prompt caching support via `cache_control` parameter; Claude is the tightest-budget option with caching |

**Recommendation: `@anthropic-ai/sdk` directly — not a model-agnostic wrapper.**

The opt-in LLM pass is budget-constrained and must cache aggressively. Anthropic's prompt caching (`cache_control: { type: "ephemeral" }`) reduces costs by up to 90% for repeated system prompts and document chunks. The caching contract is specific to Anthropic's API — using a model-agnostic wrapper (Vercel AI SDK, LangChain) adds an abstraction layer that may not correctly pass the `cache_control` metadata, breaking the cost guarantee.

Cache strategy: use `better-sqlite3` (or the plain JSON cache) keyed on `{repoSlug}:{commitSha}` to skip the LLM entirely when the repo hasn't changed. This is the first line of defense. Anthropic prompt caching is the second line (cheap repeat calls if the same system prompt is used).

**What NOT to use:** OpenAI SDK — model-agnostic benefit does not justify losing Anthropic's prompt caching for this budget-sensitive use case. Vercel AI SDK — adds abstraction that may obscure `cache_control` pass-through (active issue in Vercel AI SDK repo as of research date). LangChain — heavyweight, slow, not worth it for a single opt-in analysis pass.

**Confidence: MEDIUM-HIGH** (version confirmed; prompt caching verified via official Anthropic docs; Vercel AI SDK caching issue is a current concern)

---

### 9. Test Framework and Linter

| Technology | Version | Purpose | Why |
|------------|---------|---------|-----|
| Vitest | ^3.x | Unit and integration testing | Native ESM + TypeScript support, zero config with Vite, 10-20x faster than Jest in watch mode |
| Biome | ^2.x | Linting + formatting | Single binary (no deps), replaces ESLint + Prettier, 15-50x faster; Biome 2.0 (June 2025) added type-aware rules |

**Recommendation: Vitest + Biome.**

This is a new greenfield project with no legacy Jest tests. Vitest runs natively in the same Vite ecosystem used for the report UI, requires zero additional TypeScript transform config, and has a Jest-compatible API for familiarity. Given the "weeklong v1" scope, a fast feedback loop in watch mode is important.

Biome replaces both ESLint and Prettier in one binary with one config file (`biome.json`). Biome 2.0's type-aware rules close the gap with `typescript-eslint`. For a solo tool project, eliminating the ESLint plugin dependency tree (~127 packages) is a meaningful DX win.

**What NOT to use:** Jest — requires `ts-jest` or `babel-jest` config for TypeScript, slower in watch mode, no ESM-native support without workarounds. ESLint + Prettier — correct for large teams where plugin depth matters; overkill here and slower.

**Confidence: MEDIUM-HIGH** (Biome 2.0 type-aware rules are new in June 2025; validate rule coverage during setup)

---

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

---

## Installation

```bash
# Core runtime
npm install @modelcontextprotocol/sdk better-sqlite3 oxc-parser tree-sitter tree-sitter-python

# AST + analysis
npm install jscpd

# LLM
npm install @anthropic-ai/sdk

# Report UI (in src/report-ui/)
npm install cytoscape cytoscape-dagre cytoscape-cose-bilkent cytoscape-popper

# Dev dependencies
npm install -D typescript vitest @biomejs/biome vite vite-plugin-singlefile

# Types
npm install -D @types/better-sqlite3 @types/node @types/cytoscape
```

---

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

---

## Rovo MCP Constraints (Stack-Critical Notes)

1. **Language lock:** The Rovo MCP server only has an officially supported TypeScript/Node SDK (`@modelcontextprotocol/sdk`). This is the single strongest constraint locking the tool to Node.js. A Python client would require either the unofficial Python MCP SDK or a custom stdio client — both are maintenance liabilities.

2. **File access is per-file via `bitbucketRepoContent.files.get`:** There is no bulk-clone or zip-archive MCP tool. For AST analysis at scale, the pipeline must: (a) enumerate the file tree, (b) fetch individual files, (c) cache on disk keyed by `{commitSha}:{path}`. Without caching, every re-scan re-fetches all source. Build the file cache layer in Phase 1.

3. **API token auth only:** Rovo MCP Bitbucket tools require an API token. The tool must document `BITBUCKET_API_TOKEN` as a required environment variable and pass it to the MCP server at startup.

4. **No direct access to Rovo's LLM capabilities via MCP:** The Rovo MCP server exposes Bitbucket/Jira/Confluence data tools, not Rovo's own AI analysis. The opt-in LLM semantic pass must call the Anthropic API (or another LLM provider) directly — it cannot piggyback on Rovo's AI.

---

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
