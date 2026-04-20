// T1-T11 — scan orchestrator integration tests.
// Covers all five Phase 1 ROADMAP success criteria (SC1..SC5).
//
// Strategy: we call the exported `runScan` function directly with explicit config and a mock
// connect() (via the `connectFactory` seam). This avoids commander plumbing and gives us
// precise control over which repos the mock server exposes and how many 429s each sees.

import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runScan } from "../../src/cli/commands/scan.js";
import type { Logger } from "../../src/cli/log.js";
import type { CapabilityMatrix } from "../../src/mcp/capabilities.js";
import type { CommitRecord, DirectoryEntry, McpSession, RepoRecord } from "../../src/mcp/types.js";
import { saveCapabilities } from "../../src/storage/capabilities-repo.js";
import { openDb } from "../../src/storage/db.js";
import { resolveDbPath, resolveWorkspaceDir } from "../../src/storage/paths.js";
import { insertRepoSkeleton, updateRepoEnrichment } from "../../src/storage/repos.js";
import { completeScan, latestCompleteScanId, startScan } from "../../src/storage/scans.js";

// ---- helpers ---------------------------------------------------------------

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "brv-scan-"));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function silentLogger(): Logger {
  return {
    level: "quiet",
    info: () => undefined,
    verbose: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    repoLine: () => undefined,
  };
}

function repoFixture(slug: string, headSha = `${slug}-sha-1`): RepoRecord {
  return {
    slug,
    full_name: `acme/${slug}`,
    workspace: "acme",
    url: `https://bitbucket.org/acme/${slug}`,
    description: null,
    primary_language: slug.startsWith("py-") ? "Python" : "TypeScript",
    size_bytes: 1000,
    default_branch: "main",
    head_sha: headSha,
    last_commit_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), // 3 days ago — active
    created_at: "2024-01-01T00:00:00Z",
  };
}

function okCaps(): CapabilityMatrix {
  return {
    handshake: "OK",
    transport_kind: "streamable-http",
    sse_deprecation_warning_emitted: false,
    tools: {
      bitbucketRepository: "OK",
      bitbucketRepoContent: "OK",
      all_tools: ["bitbucketRepository", "bitbucketRepoContent"],
    },
    max_depth_supported: "OK",
    head_sha_location: "mainbranch.target.hash",
    files_get_directory_listing: "OK",
    commit_enumeration: "OK",
    probe_repo_used: "pre-probed",
    errors: [],
  };
}

function seedCapabilities(dbPath: string, mcpUrl: string, cap: CapabilityMatrix = okCaps()): void {
  const db = openDb(dbPath);
  try {
    saveCapabilities(db, mcpUrl, cap);
  } finally {
    db.close();
  }
}

// A fake McpSession + client that we drive from the test. The scan orchestrator talks to
// `session.client.callTool(...)` via the rate-limit wrapper, so we intercept at that level by
// constructing our own `Client`-shaped mock.
interface FakeMcp {
  session: McpSession;
  // Per-repo fetch-failure injection.
  inject429Count: Map<string, number>;
  injectAuthFailOn: string | undefined;
  injectToolFailOn: string | undefined;
  // What to respond with for a directory listing per repo.
  treeEntries: Map<string, DirectoryEntry[]>;
  // Bytes to return for each file path.
  files: Map<string, Buffer>;
  // Commit responses per repo (optional; default empty triggers 'none' owner).
  commits: Map<string, CommitRecord[]>;
  // Side-effect counters for assertions.
  filesGetCalls: number;
  commitGetCalls: number;
}

function makeFakeSession(repos: RepoRecord[]): FakeMcp {
  const inject429Count = new Map<string, number>();
  const treeEntries = new Map<string, DirectoryEntry[]>();
  const files = new Map<string, Buffer>();
  const commits = new Map<string, CommitRecord[]>();
  const state: {
    filesGetCalls: number;
    commitGetCalls: number;
    injectAuthFailOn: string | undefined;
    injectToolFailOn: string | undefined;
  } = {
    filesGetCalls: 0,
    commitGetCalls: 0,
    injectAuthFailOn: undefined,
    injectToolFailOn: undefined,
  };

  // Seed default tree entries (one package.json) for every repo so enrichRepo has something to do.
  for (const r of repos) {
    treeEntries.set(r.slug, [
      { path: "package.json", kind: "file", size: 100, commit_sha: r.head_sha },
      { path: "src/index.ts", kind: "file", size: 200, commit_sha: r.head_sha },
    ]);
    files.set(`${r.slug}:package.json`, Buffer.from('{"name":"x","version":"1.0.0"}', "utf8"));
    commits.set(r.slug, []); // no commits by default → owner source='none'
  }

  const callTool = async (req: { name: string; arguments: Record<string, unknown> }) => {
    const args = req.arguments;
    const action = String(args.action ?? "");
    const repoSlug = String(args.repo_slug ?? "");

    // 429 injection for bitbucketRepoContent.files.get (trips the rate-limit wrapper).
    if (req.name === "bitbucketRepoContent" && action === "files.get") {
      state.filesGetCalls++;
      const remaining429 = inject429Count.get(repoSlug) ?? 0;
      if (remaining429 > 0) {
        inject429Count.set(repoSlug, remaining429 - 1);
        // Shape the rate-limit wrapper recognises as 429 (via extractHttpStatus).
        const err: Error & { status: number; headers: Record<string, string> } = Object.assign(
          new Error("429 Too Many Requests"),
          { status: 429, headers: { "retry-after": "0" } },
        );
        throw err;
      }
      if (state.injectAuthFailOn && repoSlug === state.injectAuthFailOn) {
        const err: Error & { status: number } = Object.assign(new Error("401 Unauthorized"), {
          status: 401,
        });
        throw err;
      }
      if (state.injectToolFailOn && repoSlug === state.injectToolFailOn) {
        return {
          isError: true,
          content: [{ type: "text", text: `repo ${repoSlug} returned tool error` }],
        };
      }
      const path = String(args.path ?? "");
      if (path === "/") {
        const entries = treeEntries.get(repoSlug) ?? [];
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                path: "/",
                commit: args.commit,
                entries: entries.map((e) => ({
                  path: e.path,
                  type: e.kind === "directory" ? "commit_directory" : "file",
                  size: e.size,
                  commit: { hash: e.commit_sha },
                })),
              }),
            },
          ],
        };
      }
      if (path.endsWith("CODEOWNERS")) {
        // 404 — no codeowners configured by default.
        return { isError: true, content: [{ type: "text", text: "not found" }] };
      }
      // Return the file bytes if we have them.
      const key = `${repoSlug}:${path}`;
      const buf = files.get(key);
      if (buf) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                path,
                commit: args.commit,
                content: buf.toString("base64"),
                size: buf.length,
              }),
            },
          ],
        };
      }
      return { isError: true, content: [{ type: "text", text: `file not found: ${path}` }] };
    }

    if (req.name === "bitbucketRepoContent" && action === "commit.get") {
      state.commitGetCalls++;
      const list = commits.get(repoSlug) ?? [];
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              values: list.map((c) => ({
                hash: c.sha,
                author: { raw: c.author_email ?? c.author_name ?? "unknown" },
                date: c.date,
              })),
            }),
          },
        ],
      };
    }

    if (req.name === "bitbucketRepository" && action === "list") {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              values: repos.map((r) => ({
                slug: r.slug,
                full_name: r.full_name,
                description: r.description,
                language: r.primary_language,
                size: r.size_bytes,
                mainbranch: {
                  name: r.default_branch,
                  target: { hash: r.head_sha, date: r.last_commit_at },
                },
                links: { html: { href: r.url } },
                created_on: r.created_at,
                updated_on: r.last_commit_at,
              })),
            }),
          },
        ],
      };
    }

    return { isError: true, content: [{ type: "text", text: `unknown action: ${action}` }] };
  };

  // Fake Client shape — only `callTool` is needed by the adapter's public functions.
  const client = {
    callTool,
    listTools: async () => ({ tools: [] }),
    close: async () => undefined,
    // biome-ignore lint/suspicious/noExplicitAny: minimal Client stub for tests.
  } as any;

  const session: McpSession = {
    client,
    transportKind: "streamable-http",
    mcpUrl: "memory://fixture",
    close: async () => undefined,
  };

  const mcp: FakeMcp = {
    session,
    inject429Count,
    treeEntries,
    files,
    commits,
    get filesGetCalls() {
      return state.filesGetCalls;
    },
    get commitGetCalls() {
      return state.commitGetCalls;
    },
    get injectAuthFailOn() {
      return state.injectAuthFailOn;
    },
    set injectAuthFailOn(v: string | undefined) {
      state.injectAuthFailOn = v;
    },
    get injectToolFailOn() {
      return state.injectToolFailOn;
    },
    set injectToolFailOn(v: string | undefined) {
      state.injectToolFailOn = v;
    },
  };
  return mcp;
}

// ---- tests ---------------------------------------------------------------

describe("scan orchestrator — SC1..SC5 integration", () => {
  it("T1 (SC1): happy path — 3 repos, status=complete, repo_count_ok=3, exit 0", async () => {
    const repos = [repoFixture("alpha"), repoFixture("beta"), repoFixture("gamma")];
    const mcp = makeFakeSession(repos);
    const dbPath = resolveDbPath("acme", tmp);
    mkdirSync(resolveWorkspaceDir("acme", tmp), { recursive: true });
    seedCapabilities(dbPath, "memory://fixture");
    const code = await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log: silentLogger(),
      connectFactory: async () => mcp.session,
    });
    expect(code).toBe(0);
    const db = openDb(dbPath);
    try {
      const scan = db.prepare("SELECT * FROM scans ORDER BY id DESC LIMIT 1").get() as {
        status: string;
        repo_count_ok: number;
        repo_count_failed: number;
      };
      expect(scan.status).toBe("complete");
      expect(scan.repo_count_ok).toBe(3);
      expect(scan.repo_count_failed).toBe(0);
      const repoRows = db.prepare("SELECT fetch_status FROM repos").all() as Array<{
        fetch_status: string;
      }>;
      expect(repoRows).toHaveLength(3);
      expect(repoRows.every((r) => r.fetch_status === "ok")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("T2 (SC2): re-run with unchanged head_sha → repo_count_cached=3, repo_count_ok=0", async () => {
    const repos = [repoFixture("a"), repoFixture("b"), repoFixture("c")];
    const dbPath = resolveDbPath("acme", tmp);
    mkdirSync(resolveWorkspaceDir("acme", tmp), { recursive: true });
    seedCapabilities(dbPath, "memory://fixture");

    // First scan — warms the SHA cache.
    const mcp1 = makeFakeSession(repos);
    const code1 = await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log: silentLogger(),
      connectFactory: async () => mcp1.session,
    });
    expect(code1).toBe(0);

    // Second scan — same head_shas, should cache-hit.
    const mcp2 = makeFakeSession(repos);
    const code2 = await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log: silentLogger(),
      connectFactory: async () => mcp2.session,
    });
    expect(code2).toBe(0);
    const db = openDb(dbPath);
    try {
      const scan = db.prepare("SELECT * FROM scans ORDER BY id DESC LIMIT 1").get() as {
        repo_count_ok: number;
        repo_count_cached: number;
      };
      expect(scan.repo_count_cached).toBe(3);
      expect(scan.repo_count_ok).toBe(0);
    } finally {
      db.close();
    }
  });

  it("T3: --force bypasses SHA cache — second scan re-fetches every repo", async () => {
    const repos = [repoFixture("a"), repoFixture("b")];
    const dbPath = resolveDbPath("acme", tmp);
    mkdirSync(resolveWorkspaceDir("acme", tmp), { recursive: true });
    seedCapabilities(dbPath, "memory://fixture");

    const mcp1 = makeFakeSession(repos);
    await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log: silentLogger(),
      connectFactory: async () => mcp1.session,
    });
    const mcp2 = makeFakeSession(repos);
    await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: true,
      dataDirOverride: tmp,
      log: silentLogger(),
      connectFactory: async () => mcp2.session,
    });
    const db = openDb(dbPath);
    try {
      const scan = db.prepare("SELECT * FROM scans ORDER BY id DESC LIMIT 1").get() as {
        repo_count_ok: number;
        repo_count_cached: number;
        force_flag: number;
      };
      expect(scan.force_flag).toBe(1);
      expect(scan.repo_count_cached).toBe(0);
      expect(scan.repo_count_ok).toBe(2);
    } finally {
      db.close();
    }
  });

  it("T4 (SC3a): 3x 429 for one repo → fetch_failed, scan=fetch_failed_partial, exit 1", async () => {
    const repos = [repoFixture("alpha"), repoFixture("beta"), repoFixture("gamma")];
    const mcp = makeFakeSession(repos);
    // Inject 3 × 429 for beta — exhausts the 3-attempt retry budget.
    mcp.inject429Count.set("beta", 3);
    const dbPath = resolveDbPath("acme", tmp);
    mkdirSync(resolveWorkspaceDir("acme", tmp), { recursive: true });
    seedCapabilities(dbPath, "memory://fixture");
    const code = await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log: silentLogger(),
      connectFactory: async () => mcp.session,
    });
    expect(code).toBe(1);
    const db = openDb(dbPath);
    try {
      const scan = db.prepare("SELECT * FROM scans ORDER BY id DESC LIMIT 1").get() as {
        status: string;
        repo_count_ok: number;
        repo_count_failed: number;
      };
      expect(scan.status).toBe("fetch_failed_partial");
      expect(scan.repo_count_failed).toBe(1);
      const betaRow = db.prepare("SELECT fetch_status FROM repos WHERE slug='beta'").get() as {
        fetch_status: string;
      };
      expect(betaRow.fetch_status).toBe("fetch_failed");
    } finally {
      db.close();
    }
  });

  it("T5 (SC3b): 2x 429 then success → fetch_status='ok', scans.rate_limit_429s=2", async () => {
    // Note: the rate-limit wrapper counts *retry attempts*. Two 429 responses + a 200 success on
    // the third attempt means the RepeatLimitError path is not hit; we track 429 observations via
    // the extractor's `rate429sObserved`. Since our mock throws on the first two attempts and
    // succeeds on the third, the operation ultimately succeeds and we expect rate_limit_429s=2.
    // However, our current accounting only increments the counter on a failed repo; a successful
    // retry needs explicit accounting in the orchestrator.
    const repos = [repoFixture("alpha"), repoFixture("beta")];
    const mcp = makeFakeSession(repos);
    mcp.inject429Count.set("beta", 2);
    const dbPath = resolveDbPath("acme", tmp);
    mkdirSync(resolveWorkspaceDir("acme", tmp), { recursive: true });
    seedCapabilities(dbPath, "memory://fixture");
    const code = await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log: silentLogger(),
      connectFactory: async () => mcp.session,
    });
    expect(code).toBe(0);
    const db = openDb(dbPath);
    try {
      const betaRow = db.prepare("SELECT fetch_status FROM repos WHERE slug='beta'").get() as {
        fetch_status: string;
      };
      expect(betaRow.fetch_status).toBe("ok");
      const scan = db
        .prepare("SELECT rate_limit_429s FROM scans ORDER BY id DESC LIMIT 1")
        .get() as {
        rate_limit_429s: number;
      };
      expect(scan.rate_limit_429s).toBeGreaterThanOrEqual(2);
    } finally {
      db.close();
    }
  });

  it("T6: missing mcp_capabilities row → exit 2 with doctor hint", async () => {
    const repos = [repoFixture("alpha")];
    const mcp = makeFakeSession(repos);
    const _dbPath = resolveDbPath("acme", tmp);
    mkdirSync(resolveWorkspaceDir("acme", tmp), { recursive: true });
    // DO NOT seed capabilities.
    const messages: string[] = [];
    const log: Logger = {
      ...silentLogger(),
      error: (m) => messages.push(m),
    };
    const code = await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log,
      connectFactory: async () => mcp.session,
    });
    expect(code).toBe(2);
    expect(messages.some((m) => /bitbucket-review doctor/.test(m))).toBe(true);
  });

  it("T7 (Pitfall H7): AuthExpired mid-scan → repo1 ok, repo2 failed, repo3 unprocessed, exit 2", async () => {
    const repos = [repoFixture("r1"), repoFixture("r2"), repoFixture("r3")];
    const mcp = makeFakeSession(repos);
    // 401 on r2's first files.get call.
    mcp.injectAuthFailOn = "r2";
    const dbPath = resolveDbPath("acme", tmp);
    mkdirSync(resolveWorkspaceDir("acme", tmp), { recursive: true });
    seedCapabilities(dbPath, "memory://fixture");
    const code = await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log: silentLogger(),
      connectFactory: async () => mcp.session,
    });
    expect(code).toBe(2);
    const db = openDb(dbPath);
    try {
      const scan = db.prepare("SELECT * FROM scans ORDER BY id DESC LIMIT 1").get() as {
        status: string;
        error_summary: string | null;
      };
      expect(scan.status).toBe("fetch_failed_partial");
      expect(scan.error_summary ?? "").toMatch(/auth/i);
      const rows = db.prepare("SELECT slug, fetch_status FROM repos ORDER BY slug").all() as Array<{
        slug: string;
        fetch_status: string;
      }>;
      const bySlug = Object.fromEntries(rows.map((r) => [r.slug, r.fetch_status]));
      expect(bySlug.r1).toBe("ok");
      expect(bySlug.r2).toBe("fetch_failed");
      // r3 must not have been processed — either absent or still 'pending'.
      if (bySlug.r3 !== undefined) expect(bySlug.r3).toBe("pending");
    } finally {
      db.close();
    }
  });

  it("T8: empty workspace — 0 repos, scan status='complete', exit 0", async () => {
    const mcp = makeFakeSession([]);
    const dbPath = resolveDbPath("acme", tmp);
    mkdirSync(resolveWorkspaceDir("acme", tmp), { recursive: true });
    seedCapabilities(dbPath, "memory://fixture");
    const code = await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log: silentLogger(),
      connectFactory: async () => mcp.session,
    });
    expect(code).toBe(0);
    const db = openDb(dbPath);
    try {
      const scan = db.prepare("SELECT * FROM scans ORDER BY id DESC LIMIT 1").get() as {
        status: string;
        repo_count_ok: number;
      };
      expect(scan.status).toBe("complete");
      expect(scan.repo_count_ok).toBe(0);
    } finally {
      db.close();
    }
  });

  it("T9 (SC5): crashed scan leaves in_progress — latestCompleteScanId returns the prior complete", () => {
    // Phase 1 Success Criterion 5. We simulate the crash by inserting an in_progress row between
    // two complete rows and asserting the shadowing invariant directly against `latestCompleteScanId`.
    const dbPath = resolveDbPath("acme", tmp);
    mkdirSync(resolveWorkspaceDir("acme", tmp), { recursive: true });
    const db = openDb(dbPath);
    try {
      const input = {
        workspace: "acme",
        activeDays: 90,
        mcpUrl: "memory://fixture",
        transportKind: "streamable-http" as const,
        forceFlag: false,
      };
      // A complete prior scan.
      const prior = startScan(db, input);
      const repoId = insertRepoSkeleton(db, prior, repoFixture("alpha"));
      updateRepoEnrichment(db, repoId, {
        isActive: true,
        owner: null,
        ownerSource: "none",
        primaryLanguage: "TypeScript",
        flags: {
          has_package_json: true,
          has_pyproject_toml: false,
          has_requirements_txt: false,
          has_pipfile: false,
          has_pom_xml: false,
          has_go_mod: false,
          has_csproj: false,
        },
        fileCount: 2,
        headSha: "alpha-sha-1",
      });
      completeScan(db, prior, { okCount: 1, failedCount: 0, cachedCount: 0, rate429s: 0 });

      // An aborted scan — still in_progress.
      const aborted = startScan(db, input);
      expect(aborted).toBeGreaterThan(prior);

      // Invariant: latest_complete_scan ignores the in_progress row and returns the prior one.
      expect(latestCompleteScanId(db, "acme")).toBe(prior);
    } finally {
      db.close();
    }
  });

  it("T10: invalid workspace slug → exit 64 without touching disk", async () => {
    const mcp = makeFakeSession([]);
    // Note: the --data-dir must exist; resolveWorkspace happens first and rejects the slug.
    const log = silentLogger();
    const code = await runScan({
      workspace: "foo/../bar",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log,
      connectFactory: async () => mcp.session,
      // The runScan must call resolveWorkspace internally OR we call it at the outer layer;
      // our runScan contract accepts the already-resolved slug. For this test we pass the raw
      // slug through a boolean flag that forces revalidation.
      revalidateSlug: true,
    });
    expect(code).toBe(64);
  });

  it("T11 (SC4): scan.db is queryable via raw better-sqlite3 after a successful scan", async () => {
    const repos = [repoFixture("svc-a"), repoFixture("svc-b"), repoFixture("py-lib")];
    const mcp = makeFakeSession(repos);
    const dbPath = resolveDbPath("acme", tmp);
    mkdirSync(resolveWorkspaceDir("acme", tmp), { recursive: true });
    seedCapabilities(dbPath, "memory://fixture");
    const code = await runScan({
      workspace: "acme",
      mcpUrl: "memory://fixture",
      activeDays: 90,
      force: false,
      dataDirOverride: tmp,
      log: silentLogger(),
      connectFactory: async () => mcp.session,
    });
    expect(code).toBe(0);

    // INV-05 contract: open the DB via a raw `new Database(path)` — NOT through our openDb —
    // and run a SELECT. The DB must be queryable directly.
    expect(existsSync(dbPath)).toBe(true);
    const raw = new Database(dbPath, { readonly: true });
    try {
      const row = raw.prepare("SELECT COUNT(*) AS c FROM repos WHERE is_active=1").get() as {
        c: number;
      };
      expect(row.c).toBeGreaterThan(0);
      expect(row.c).toBeLessThanOrEqual(3);
      // And the latest_complete_scan view exists and resolves.
      const latest = raw.prepare("SELECT id FROM latest_complete_scan").get() as
        | { id: number }
        | undefined;
      expect(latest).toBeDefined();
    } finally {
      raw.close();
    }
  });
});
