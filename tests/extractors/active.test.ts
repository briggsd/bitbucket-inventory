// T1-T5 — INV-02 active-flag computation (Pitfall 6 UTC semantics).

import { describe, expect, it } from "vitest";
import { isActive } from "../../src/extractors/active.js";

const DAY_MS = 86_400_000;

describe("isActive", () => {
  it("T1: commit 50 days ago with activeDays=90 → true", () => {
    const now = Date.parse("2026-04-20T00:00:00Z");
    const fiftyDaysAgo = new Date(now - 50 * DAY_MS).toISOString();
    expect(isActive(fiftyDaysAgo, 90, now)).toBe(true);
  });

  it("T2: commit 120 days ago with activeDays=90 → false", () => {
    const now = Date.parse("2026-04-20T00:00:00Z");
    const tooOld = new Date(now - 120 * DAY_MS).toISOString();
    expect(isActive(tooOld, 90, now)).toBe(false);
  });

  it("T3: commit right at the boundary (89.99 days) → true", () => {
    const now = Date.parse("2026-04-20T00:00:00Z");
    const justInside = new Date(now - Math.floor(89.99 * DAY_MS)).toISOString();
    expect(isActive(justInside, 90, now)).toBe(true);
  });

  it("T4: UTC offset date used as an absolute instant, not a local-day count (Pitfall 6)", () => {
    // 2026-01-01T00:00:00+10:00 is absolute 2025-12-31T14:00:00Z (89 days before 2026-03-31T14:00Z).
    const iso = "2026-01-01T00:00:00+10:00";
    const now = Date.parse("2026-03-31T14:00:00Z");
    // 89 days < 90 — active. Naïve "local date math" would give 90 days → boundary.
    expect(isActive(iso, 90, now)).toBe(true);
  });

  it("T5: invalid ISO string throws a descriptive error", () => {
    expect(() => isActive("not-a-date", 90, Date.now())).toThrowError(/invalid.*date/i);
  });
});
