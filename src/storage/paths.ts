// Storage path resolution per D-08/D-09/D-10/D-11.
// Precedence: --data-dir CLI > BITBUCKET_REVIEW_DATA_DIR env var > env-paths default.
// env-paths invoked with { suffix: "" } to match documented platform shape.

import { join, resolve } from "node:path";
import envPaths from "env-paths";

function baseDataDir(override: string | null): string {
  if (override) return resolve(override);
  return envPaths("bitbucket-review", { suffix: "" }).data;
}

export function resolveWorkspaceDir(workspace: string, override: string | null): string {
  return join(baseDataDir(override), workspace);
}

export function resolveDbPath(workspace: string, override: string | null): string {
  return join(resolveWorkspaceDir(workspace, override), "scan.db");
}

export function resolveCachePath(
  workspace: string,
  override: string | null,
  sha: string,
  relPath: string,
): string {
  const shard = sha.slice(0, 2);
  return join(resolveWorkspaceDir(workspace, override), "cache", shard, sha, relPath);
}
