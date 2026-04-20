// INV-02 active-flag computation. UTC semantics only (Pitfall 6): we compare absolute instants,
// not local-day boundaries. Reject invalid ISO strings explicitly — silent-false would let a
// malformed last-commit date classify a live repo as inactive.

export function isActive(
  lastCommitIso: string,
  activeDays: number,
  nowMs: number = Date.now(),
): boolean {
  const parsed = Date.parse(lastCommitIso);
  if (!Number.isFinite(parsed)) {
    throw new Error(`invalid ISO date: ${lastCommitIso}`);
  }
  const cutoff = nowMs - activeDays * 86_400_000;
  return parsed >= cutoff;
}
