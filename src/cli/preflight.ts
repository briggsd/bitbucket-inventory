// D-17 startup preflight. Reads the mcp_capabilities row populated by `bitbucket-review doctor`
// and aborts with an actionable message if the cache is missing or if `max_depth_supported` is
// FAIL without the D-18 REST fallback in place. The fallback is NOT built speculatively — the
// error message tells the user what to do.

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CapabilityMatrix } from "../mcp/capabilities.js";
import { getCapabilities } from "../storage/capabilities-repo.js";
import type { Db } from "../storage/db.js";

export type PreflightResult =
  | { ok: true; capabilities: CapabilityMatrix }
  | { ok: false; reason: string };

export function runPreflight(db: Db, mcpUrl: string): PreflightResult {
  const cap = getCapabilities(db, mcpUrl);
  if (!cap) {
    return {
      ok: false,
      reason: `No cached MCP capabilities for ${mcpUrl}. Run: bitbucket-review doctor --mcp-url ${mcpUrl} --workspace <slug>`,
    };
  }
  if (cap.max_depth_supported === "FAIL") {
    if (!hasRestFallback()) {
      return {
        ok: false,
        reason:
          "MCP max_depth probe failed and REST fallback (D-18) is not implemented. " +
          "Re-run 'bitbucket-review doctor' to confirm, then implement src/mcp/rest-fallback.ts.",
      };
    }
  }
  return { ok: true, capabilities: cap };
}

// D-18 fallback existence check. Looks for either the source-side .ts or the compiled .js
// sibling alongside src/mcp/. Keeps this check cheap and stateless — no import, just a stat.
function hasRestFallback(): boolean {
  const here = dirname(fileURLToPath(import.meta.url));
  // In dev: here = .../src/cli; rest-fallback would live at .../src/mcp/rest-fallback.ts
  // In prod (compiled): here = .../dist/src/cli; fallback at .../dist/src/mcp/rest-fallback.js
  const tsPath = join(here, "..", "mcp", "rest-fallback.ts");
  const jsPath = join(here, "..", "mcp", "rest-fallback.js");
  return existsSync(tsPath) || existsSync(jsPath);
}
