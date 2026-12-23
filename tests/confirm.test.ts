import { describe, expect, it } from "vitest";
import { confDay, CONF_FILTER } from "@/lib/crm/confirm";
import { leadFilters } from "@/lib/crm/leadViews";

describe("מאושר להיום / מאושר למחר", () => {
  const now = new Date(2026, 11, 23, 22, 30);
  it("by the day the meeting is on", () => {
    expect(confDay(new Date(2026, 11, 23, 9, 0), now)).toBe("today");
    expect(confDay(new Date(2026, 11, 24, 23, 59), now)).toBe("tomorrow");
    expect(confDay(new Date(2026, 11, 25, 0, 0), now)).toBeNull();
    expect(confDay(new Date(2026, 11, 22, 23, 0), now)).toBeNull();
    expect(confDay(null, now)).toBeNull();
  });
  it("as a filter: either day, or with another status, is one of them", () => {
    const f = leadFilters({ status: `${CONF_FILTER.today},${CONF_FILTER.tomorrow},new` }, true, now);
    expect(f).toHaveLength(1);
    const or = (f[0] as { OR: unknown[] }).OR;
    expect(or).toHaveLength(3);
    expect(JSON.stringify(or[1])).toContain('"confirmed":true');
  });
});
