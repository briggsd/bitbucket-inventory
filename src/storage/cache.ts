// FOUND-05 atomic file-content cache (Pattern 6). Each write goes to a `.tmp-<pid>-<n>` file
// first, then rename-overwrites the final path. rename() is atomic within a filesystem, so a
// concurrent read (e.g. the sqlite3 CLI, a later scan) sees either the old bytes or the new
// bytes — never a partial file.
//
// Path-traversal guard (T-02-01): reject `relPath` values containing absolute segments or `..`
// BEFORE joining. `normalize()` on its own would let `..` escape the cache root; we must refuse
// the write outright.

import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, normalize } from "node:path";
import { resolveCachePath } from "./paths.js";

let tmpCounter = 0;

export async function writeFileAtomic(args: {
  workspace: string;
  dataDirOverride: string | null;
  sha: string;
  relPath: string;
  content: Buffer;
}): Promise<string> {
  const rel = normalize(args.relPath);
  // Reject absolute paths and any `..` segment. Split on both `/` and `\` so the check holds on
  // Windows after `normalize` (which uses `\` on win32).
  const segs = rel.split(/[\\/]/);
  if (isAbsolute(rel) || segs.some((s) => s === "..")) {
    throw new Error(`cache: rejecting path traversal attempt in relPath: ${args.relPath}`);
  }
  const finalPath = resolveCachePath(args.workspace, args.dataDirOverride, args.sha, rel);
  const tmpPath = `${finalPath}.tmp-${process.pid}-${++tmpCounter}`;
  await mkdir(dirname(finalPath), { recursive: true });
  await writeFile(tmpPath, args.content);
  await rename(tmpPath, finalPath);
  return finalPath;
}

export function cachedFileExists(
  workspace: string,
  dataDirOverride: string | null,
  sha: string,
  relPath: string,
): boolean {
  return existsSync(resolveCachePath(workspace, dataDirOverride, sha, relPath));
}
