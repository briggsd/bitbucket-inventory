// INV-01 primary-language heuristic. `bitbucketRepository.list` returns a `language` field
// populated from Bitbucket's own detection; trust it when present. Otherwise infer from the
// manifest presence flags (manifest set is small — we get the primary-language signal "for free"
// from the already-computed ManifestFlags).

import type { RepoRecord } from "../mcp/types.js";
import type { ManifestFlags } from "./manifests.js";

export function derivePrimaryLanguage(repo: RepoRecord, flags: ManifestFlags): string | null {
  if (repo.primary_language) return repo.primary_language;
  if (flags.has_pyproject_toml || flags.has_requirements_txt || flags.has_pipfile) return "Python";
  if (flags.has_package_json) return "JavaScript"; // TS detection needs tsconfig — punted to Phase 2.
  if (flags.has_pom_xml) return "Java";
  if (flags.has_go_mod) return "Go";
  if (flags.has_csproj) return "C#";
  return null;
}
