// Shared flag parsing + env-var resolution.
// Precedence (D-11, D-13, D-15): CLI flag > env var > default (or error if required).
// Workspace slug is validated against a strict regex to prevent path traversal (T-01-01).

const WORKSPACE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

export function resolveMcpUrl(cliValue: string | undefined): { url: string } | { error: string } {
  const raw = cliValue ?? process.env.ROVO_MCP_URL;
  if (!raw) {
    return { error: "--mcp-url <url> or ROVO_MCP_URL env var is required" };
  }
  try {
    new URL(raw);
  } catch {
    return { error: `invalid --mcp-url: ${raw}` };
  }
  return { url: raw };
}

export function resolveWorkspace(
  cliValue: string | undefined,
): { workspace: string } | { error: string } {
  const raw = cliValue ?? process.env.ROVO_WORKSPACE;
  if (!raw) {
    return { error: "--workspace <slug> or ROVO_WORKSPACE env var is required" };
  }
  if (!WORKSPACE_SLUG_RE.test(raw)) {
    return {
      error: `invalid workspace slug (must match /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/): ${raw}`,
    };
  }
  return { workspace: raw };
}

export function resolveActiveDays(cliValue: string | undefined): number {
  const raw = cliValue ?? process.env.BITBUCKET_REVIEW_ACTIVE_DAYS;
  if (!raw) return 90;
  const n = Number.parseInt(raw, 10);
  // WR-06: cap at 100 years (36,500 days). Beyond this, n * 86_400_000 approaches 2^53 and
  // loses precision in isActive()'s cutoff computation. 100y is a far-larger-than-reasonable
  // sentinel; a CLI using this flag at all typically passes values in the 30–365 range.
  if (!Number.isFinite(n) || n <= 0 || n > 36_500) {
    throw new Error(`invalid active-days: ${raw} (must be 1..36500)`);
  }
  return n;
}

export function resolveDataDir(cliValue: string | undefined): string | null {
  return cliValue ?? process.env.BITBUCKET_REVIEW_DATA_DIR ?? null;
}
