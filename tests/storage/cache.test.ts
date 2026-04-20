// T19-T22 — FOUND-05 atomic file-content cache writes (Pattern 6).
// T-02-01: path traversal guard.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cachedFileExists, writeFileAtomic } from "../../src/storage/cache.js";
import { resolveCachePath } from "../../src/storage/paths.js";

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "brv-cache-"));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("writeFileAtomic", () => {
  it("T19: writes content to cache/{sha[0:2]}/{sha}/{path} and bytes match", async () => {
    const sha = "abcdef1234567890";
    const body = Buffer.from("hello world", "utf8");
    const written = await writeFileAtomic({
      workspace: "acme",
      dataDirOverride: tmp,
      sha,
      relPath: "foo/bar.txt",
      content: body,
    });
    expect(existsSync(written)).toBe(true);
    const expected = resolveCachePath("acme", tmp, sha, "foo/bar.txt");
    expect(written).toBe(expected);
    expect(readFileSync(written).equals(body)).toBe(true);
    expect(cachedFileExists("acme", tmp, sha, "foo/bar.txt")).toBe(true);
  });

  it("T20: relPath containing .. throws a path-traversal error", async () => {
    await expect(
      writeFileAtomic({
        workspace: "acme",
        dataDirOverride: tmp,
        sha: "abc",
        relPath: "../../etc/passwd",
        content: Buffer.from("x"),
      }),
    ).rejects.toThrowError(/path traversal/i);
  });

  it("T21: no leftover .tmp-* files after a successful write", async () => {
    const sha = "aabbccddee";
    await writeFileAtomic({
      workspace: "w",
      dataDirOverride: tmp,
      sha,
      relPath: "a/b.txt",
      content: Buffer.from("1"),
    });
    // Walk the cache dir and assert no tmp-* files linger.
    const walk = (dir: string): string[] => {
      let out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out = out.concat(walk(full));
        else out.push(full);
      }
      return out;
    };
    const allFiles = walk(tmp);
    expect(allFiles.every((p) => !/\.tmp-/.test(p))).toBe(true);
  });

  it("T22: writeFileAtomic called twice with same path is idempotent (rename overwrites)", async () => {
    const sha = "dedede";
    await writeFileAtomic({
      workspace: "w",
      dataDirOverride: tmp,
      sha,
      relPath: "a.txt",
      content: Buffer.from("v1"),
    });
    await writeFileAtomic({
      workspace: "w",
      dataDirOverride: tmp,
      sha,
      relPath: "a.txt",
      content: Buffer.from("v2"),
    });
    const finalPath = resolveCachePath("w", tmp, sha, "a.txt");
    expect(readFileSync(finalPath).toString("utf8")).toBe("v2");
  });
});
