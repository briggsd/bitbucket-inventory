// INV-04 manifest presence detection. Single bitbucketRepoContent.files.get call per repo
// at `/` with max_depth=3 when supported (Pitfall C1 — Rovo MCP behaviour varies; fallback to
// a shallow listing if the doctor probe flagged max_depth as unsupported).

import type { CapabilityMatrix } from "../mcp/capabilities.js";
import { getFileOrDirectory } from "../mcp/client.js";
import type { DirectoryEntry, McpSession } from "../mcp/types.js";

export const MANIFEST_FILENAMES = [
  "package.json",
  "pyproject.toml",
  "requirements.txt",
  "Pipfile",
  "pom.xml",
  "go.mod",
] as const;

export interface ManifestFlags {
  has_package_json: boolean;
  has_pyproject_toml: boolean;
  has_requirements_txt: boolean;
  has_pipfile: boolean;
  has_pom_xml: boolean;
  has_go_mod: boolean;
  has_csproj: boolean;
}

export function emptyFlags(): ManifestFlags {
  return {
    has_package_json: false,
    has_pyproject_toml: false,
    has_requirements_txt: false,
    has_pipfile: false,
    has_pom_xml: false,
    has_go_mod: false,
    has_csproj: false,
  };
}

export async function detectManifests(args: {
  session: McpSession;
  workspace: string;
  repoSlug: string;
  ref: string;
  capabilities: CapabilityMatrix;
  onRetryAttempt?: () => void;
}): Promise<{ flags: ManifestFlags; entries: DirectoryEntry[] }> {
  const useMaxDepth = args.capabilities.max_depth_supported === "OK";

  const tree = await getFileOrDirectory(args.session, {
    workspace: args.workspace,
    repoSlug: args.repoSlug,
    ref: args.ref,
    path: "/",
    ...(useMaxDepth ? { maxDepth: 3 } : {}),
    ...(args.onRetryAttempt ? { onRetryAttempt: args.onRetryAttempt } : {}),
  });

  const entries: DirectoryEntry[] = tree.kind === "directory" ? tree.entries : [];
  return { flags: deriveFlagsFromEntries(entries), entries };
}

export function deriveFlagsFromEntries(entries: DirectoryEntry[]): ManifestFlags {
  const flags = emptyFlags();
  for (const e of entries) {
    if (e.kind !== "file") continue;
    const basename = e.path.split("/").pop() ?? "";
    if (basename === "package.json") flags.has_package_json = true;
    else if (basename === "pyproject.toml") flags.has_pyproject_toml = true;
    else if (basename === "requirements.txt") flags.has_requirements_txt = true;
    else if (basename === "Pipfile") flags.has_pipfile = true;
    else if (basename === "pom.xml") flags.has_pom_xml = true;
    else if (basename === "go.mod") flags.has_go_mod = true;
    else if (basename.endsWith(".csproj")) flags.has_csproj = true;
  }
  return flags;
}
