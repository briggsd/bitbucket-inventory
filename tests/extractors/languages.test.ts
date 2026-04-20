// T16-T18 — INV-01 primary language heuristic.

import { describe, expect, it } from "vitest";
import { derivePrimaryLanguage } from "../../src/extractors/languages.js";
import type { ManifestFlags } from "../../src/extractors/manifests.js";
import type { RepoRecord } from "../../src/mcp/types.js";

function flags(overrides: Partial<ManifestFlags> = {}): ManifestFlags {
  return {
    has_package_json: false,
    has_pyproject_toml: false,
    has_requirements_txt: false,
    has_pipfile: false,
    has_pom_xml: false,
    has_go_mod: false,
    has_csproj: false,
    ...overrides,
  };
}

function repo(overrides: Partial<RepoRecord> = {}): RepoRecord {
  return {
    slug: "r",
    full_name: "a/r",
    workspace: "a",
    url: "https://example.com/a/r",
    description: null,
    primary_language: null,
    size_bytes: 1000,
    default_branch: "main",
    head_sha: "abc",
    last_commit_at: "2026-01-01T00:00:00Z",
    created_at: "2025-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("derivePrimaryLanguage", () => {
  it("T16: RepoRecord.primary_language='Python' is authoritative, ignores manifests", () => {
    const out = derivePrimaryLanguage(
      repo({ primary_language: "Python" }),
      flags({ has_package_json: true }),
    );
    expect(out).toBe("Python");
  });

  it("T17: repo.primary_language=null, flag has_pyproject_toml=true → Python", () => {
    const out = derivePrimaryLanguage(repo(), flags({ has_pyproject_toml: true }));
    expect(out).toBe("Python");
  });

  it("T18: no inputs match → null", () => {
    const out = derivePrimaryLanguage(repo(), flags());
    expect(out).toBeNull();
  });
});
