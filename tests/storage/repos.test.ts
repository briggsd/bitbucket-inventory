// T23-T25 — repos gateway extensions: updateRepoEnrichment, copyRepoForward, markFetchFailed.

import { describe, expect, it } from "vitest";
import type { ManifestFlags } from "../../src/extractors/manifests.js";
import type { RepoRecord } from "../../src/mcp/types.js";
import { openDb } from "../../src/storage/db.js";
import {
  copyRepoForward,
  insertRepoSkeleton,
  listReposForScan,
  markFetchFailed,
  updateRepoEnrichment,
} from "../../src/storage/repos.js";
import { completeScan, startScan } from "../../src/storage/scans.js";

function scanInput(workspace = "acme") {
  return {
    workspace,
    activeDays: 90,
    mcpUrl: "https://mcp.example.com/mcp",
    transportKind: "streamable-http" as const,
    forceFlag: false,
  };
}

function repoFixture(slug = "svc-a", headSha = "abcdef12"): RepoRecord {
  return {
    slug,
    full_name: `acme/${slug}`,
    workspace: "acme",
    url: `https://bitbucket.org/acme/${slug}`,
    description: "desc",
    primary_language: "TypeScript",
    size_bytes: 12345,
    default_branch: "main",
    head_sha: headSha,
    last_commit_at: "2026-04-01T00:00:00Z",
    created_at: "2025-01-01T00:00:00Z",
  };
}

function allFlagsTrue(): ManifestFlags {
  return {
    has_package_json: true,
    has_pyproject_toml: true,
    has_requirements_txt: true,
    has_pipfile: true,
    has_pom_xml: true,
    has_go_mod: true,
    has_csproj: true,
  };
}

describe("repos gateway extensions", () => {
  it("T23: insert+updateRepoEnrichment round-trips: is_active=1, fetch_status=ok, cache_key=head_sha", () => {
    const db = openDb(":memory:");
    try {
      const scanId = startScan(db, scanInput());
      const repoId = insertRepoSkeleton(db, scanId, repoFixture("svc-a", "headsha1"));
      updateRepoEnrichment(db, repoId, {
        isActive: true,
        owner: "@alice",
        ownerSource: "codeowners",
        primaryLanguage: "TypeScript",
        flags: allFlagsTrue(),
        fileCount: 42,
        headSha: "headsha1",
      });
      const row = db.prepare("SELECT * FROM repos WHERE id=?").get(repoId) as {
        is_active: number;
        owner: string;
        owner_source: string;
        primary_language: string;
        has_package_json: number;
        has_csproj: number;
        file_count: number;
        fetch_status: string;
        cache_key: string;
      };
      expect(row.is_active).toBe(1);
      expect(row.owner).toBe("@alice");
      expect(row.owner_source).toBe("codeowners");
      expect(row.primary_language).toBe("TypeScript");
      expect(row.has_package_json).toBe(1);
      expect(row.has_csproj).toBe(1);
      expect(row.file_count).toBe(42);
      expect(row.fetch_status).toBe("ok");
      expect(row.cache_key).toBe("headsha1");
    } finally {
      db.close();
    }
  });

  it("T24: copyRepoForward preserves head_sha/owner/has_* flags; sets fetch_status='cache_hit' and new scan_id", () => {
    const db = openDb(":memory:");
    try {
      // Prior scan (complete).
      const priorScanId = startScan(db, scanInput());
      const priorRepoId = insertRepoSkeleton(db, priorScanId, repoFixture("svc-a", "cafebabe"));
      updateRepoEnrichment(db, priorRepoId, {
        isActive: true,
        owner: "@alice",
        ownerSource: "codeowners",
        primaryLanguage: "Go",
        flags: { ...allFlagsTrue(), has_csproj: false },
        fileCount: 7,
        headSha: "cafebabe",
      });
      completeScan(db, priorScanId, { okCount: 1, failedCount: 0, cachedCount: 0, rate429s: 0 });

      // New scan — SHA matches, copy forward.
      const newScanId = startScan(db, scanInput());
      const newRepoId = copyRepoForward(db, priorRepoId, newScanId);
      expect(newRepoId).not.toBe(priorRepoId);

      const newRow = db.prepare("SELECT * FROM repos WHERE id=?").get(newRepoId) as {
        scan_id: number;
        slug: string;
        head_sha: string;
        owner: string;
        has_package_json: number;
        has_csproj: number;
        fetch_status: string;
      };
      expect(newRow.scan_id).toBe(newScanId);
      expect(newRow.slug).toBe("svc-a");
      expect(newRow.head_sha).toBe("cafebabe");
      expect(newRow.owner).toBe("@alice");
      expect(newRow.has_package_json).toBe(1);
      expect(newRow.has_csproj).toBe(0);
      expect(newRow.fetch_status).toBe("cache_hit");

      // listReposForScan picks up the new row.
      const rows = listReposForScan(db, newScanId);
      expect(rows).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("T25: markFetchFailed sets fetch_status='fetch_failed' and fetch_error is non-null", () => {
    const db = openDb(":memory:");
    try {
      const scanId = startScan(db, scanInput());
      const repoId = insertRepoSkeleton(db, scanId, repoFixture());
      markFetchFailed(db, repoId, "rate limit exceeded");
      const row = db
        .prepare("SELECT fetch_status, fetch_error FROM repos WHERE id=?")
        .get(repoId) as { fetch_status: string; fetch_error: string };
      expect(row.fetch_status).toBe("fetch_failed");
      expect(row.fetch_error).toBe("rate limit exceeded");
    } finally {
      db.close();
    }
  });
});
