// INV-02 active-flag computation. UTC semantics only (Pitfall 6): we compare absolute instants,
// not local-day boundaries. Reject invalid ISO strings explicitly — silent-false would let a
// malformed last-commit date classify a live repo as inactive.
//
// WR-04: accept null (newly-created repo with no commits → no mainbranch.target.date). A null
// input is a legitimate "no data" signal from the MCP parse boundary, not a bug — treat it as
// inactive (false) rather than throwing. Malformed strings (non-null but unparseable) still
// throw, because that indicates an actual upstream data bug worth surfacing.

export function isActive(
  lastCommitIso: string | null,
  activeDays: number,
  nowMs: number = Date.now(),
): boolean {
  if (lastCommitIso === null) return false;
  const parsed = Date.parse(lastCommitIso);
  if (!Number.isFinite(parsed)) {
    throw new Error(`invalid ISO date: ${lastCommitIso}`);
  }
  const cutoff = nowMs - activeDays * 86_400_000;
  return parsed >= cutoff;
}
