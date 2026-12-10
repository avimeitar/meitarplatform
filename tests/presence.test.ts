// Active time in the system: touches a few minutes apart are one stretch of work; a longer pause is a break.
import { describe, expect, it } from "vitest";
import { GAP_MIN, mergeSpans, summarize } from "@/lib/presence";

const t = (hm: string) => new Date(`2026-12-10T${hm}:00Z`);
const span = (a: string, b: string) => ({ startAt: t(a), endAt: t(b) });

describe("active time", () => {
  it("counts a span from its first touched minute to the end of its last one", () => {
    const s = summarize([span("09:00", "09:29")]);
    expect(s.activeMin).toBe(30);
    expect(s.first).toBe(t("09:00").toISOString());
    expect(s.last).toBe(t("09:30").toISOString());
    expect(s.breaks).toEqual([]);
  });

  it("a single touch is one minute", () => {
    expect(summarize([span("10:00", "10:00")]).activeMin).toBe(1);
  });

  it("a pause longer than the gap is a break, from the end of the last touched minute", () => {
    const s = summarize([span("09:00", "09:29"), span("10:15", "10:44")]);
    expect(s.activeMin).toBe(60);
    expect(s.breaks).toEqual([{ from: t("09:30").toISOString(), to: t("10:15").toISOString(), minutes: 45 }]);
    expect(s.longestBreakMin).toBe(45);
    expect(s.breakMin).toBe(45);
  });

  it(`a pause of up to ${GAP_MIN} minutes still counts as working`, () => {
    // last touch in 09:10, next in 09:16: five whole minutes without a touch
    const s = summarize([span("09:00", "09:10"), span(`09:1${GAP_MIN + 1}`, "09:20")]);
    expect(s.breaks).toEqual([]);
    expect(s.activeMin).toBe(21);
    // one more minute is a break of six
    expect(summarize([span("09:00", "09:10"), span(`09:1${GAP_MIN + 2}`, "09:20")]).breaks[0].minutes).toBe(GAP_MIN + 1);
  });

  it("two tabs or two devices at the same time don't count twice", () => {
    const m = mergeSpans([span("09:00", "09:30"), span("09:10", "09:20"), span("09:25", "09:40")]);
    expect(m).toEqual([span("09:00", "09:40")]);
    expect(summarize([span("09:00", "09:30"), span("09:10", "09:20")]).activeMin).toBe(31);
  });

  it("an empty day has nothing", () => {
    const s = summarize([]);
    expect(s).toMatchObject({ first: null, last: null, activeMin: 0, breaks: [], longestBreakMin: 0 });
  });
});
