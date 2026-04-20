// INV-03 ownership resolution. Probe order is exact per Pitfall 4 — .bitbucket/ first because
// that is Bitbucket Cloud's canonical location (NOT the same as GitHub). Falls back to the
// most-frequent committer when CODEOWNERS is absent AND the MCP capability matrix says commit
// enumeration is supported (not SINGLE_ONLY). Never throws — failures degrade to source='none'.

import { parse } from "codeowners-utils";
import type { CapabilityMatrix } from "../mcp/capabilities.js";
import { getCommits, getFileOrDirectory } from "../mcp/client.js";
import { AuthExpiredError } from "../mcp/errors.js";
import type { McpSession } from "../mcp/types.js";

function isAuthError(e: unknown): boolean {
  return e instanceof AuthExpiredError;
}

// Pitfall 4: Bitbucket Cloud CODEOWNERS is at `.bitbucket/CODEOWNERS` (NOT `.github/` and NOT
// the repo root). We still probe the GitHub-style paths last as a graceful fallback for teams
// migrating from GitHub.
export const PROBE_PATHS = [
  ".bitbucket/CODEOWNERS",
  "CODEOWNERS",
  "docs/CODEOWNERS",
  ".github/CODEOWNERS",
] as const;

export interface OwnerResolution {
  owner: string | null;
  source: "codeowners" | "most_frequent_committer" | "none";
}

export async function resolveOwner(args: {
  session: McpSession;
  workspace: string;
  repoSlug: string;
  ref: string;
  capabilities: CapabilityMatrix;
  onRetryAttempt?: () => void;
}): Promise<OwnerResolution> {
  // 1. Probe each known CODEOWNERS location in strict order.
  for (const path of PROBE_PATHS) {
    try {
      const result = await getFileOrDirectory(args.session, {
        workspace: args.workspace,
        repoSlug: args.repoSlug,
        ref: args.ref,
        path,
        ...(args.onRetryAttempt ? { onRetryAttempt: args.onRetryAttempt } : {}),
      });
      if (result.kind === "file") {
        const text = result.bytes.toString("utf8");
        const owner = pickOwnerForRoot(text);
        if (owner) return { owner, source: "codeowners" };
      }
    } catch (e) {
      // 404 / McpToolError — try next probe path. BUT: AuthExpiredError must bubble up
      // so the scan orchestrator aborts (Pitfall H7 — fail loudly).
      if (isAuthError(e)) throw e;
    }
  }

  // 2. Fallback: most-frequent committer (INV-03 "or equivalent"). Skip if capability says
  //    the server cannot enumerate more than one commit.
  if (args.capabilities.commit_enumeration === "OK") {
    try {
      const commits = await getCommits(args.session, {
        workspace: args.workspace,
        repoSlug: args.repoSlug,
        limit: 100,
      });
      const freq = new Map<string, number>();
      for (const c of commits) {
        const key = c.author_email ?? c.author_name ?? "unknown";
        freq.set(key, (freq.get(key) ?? 0) + 1);
      }
      if (freq.size > 0) {
        const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1]);
        const first = sorted[0];
        if (first) return { owner: first[0], source: "most_frequent_committer" };
      }
    } catch (e) {
      // AuthExpired must still bubble up here.
      if (isAuthError(e)) throw e;
      // Otherwise fall through to 'none'.
    }
  }

  return { owner: null, source: "none" };
}

// codeowners-utils `parse()` returns entries in reverse order (last-match-wins for the
// sequential scan it is designed for). We want the rule that wins for a root-scope lookup
// `/`, so we walk the reversed list and return the first pattern that matches the root —
// `*`, `/`, or `/*`.
function pickOwnerForRoot(text: string): string | null {
  try {
    const entries = parse(text);
    for (const e of entries) {
      if (e.pattern === "*" || e.pattern === "/" || e.pattern === "/*") {
        const owner = e.owners[0];
        if (owner) return owner;
      }
    }
  } catch {
    // Fall through to naive fallback.
  }
  // Naive fallback: last non-comment line whose leading token matches root.
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#"));
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line) continue;
    const m = line.match(/^(\S+)\s+(.+)$/);
    if (m && (m[1] === "*" || m[1] === "/" || m[1] === "/*")) {
      const rest = m[2];
      if (!rest) continue;
      const firstOwner = rest.split(/\s+/)[0];
      return firstOwner ?? null;
    }
  }
  return null;
}
