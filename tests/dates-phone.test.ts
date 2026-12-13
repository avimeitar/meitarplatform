import { describe, expect, it } from "vitest";
import { fT, laterDate, meetDays, nextWorkday, slotsFor, timeWarning, wall } from "@/lib/crm/dates";
import { formatPhone, normalizeLeadPhone, normalizePhone } from "@/lib/phone";

const thu = new Date(2026, 10, 5, 9, 20); // Thursday 5.11.2026 09:20

describe("working days", () => {
  it("the next working day after Thursday is Sunday (no Friday or Saturday)", () => {
    expect(nextWorkday(thu).getDay()).toBe(0);
  });
  it("booking days never include Saturday", () => {
    expect(meetDays(thu).some((d) => d.getDay() === 6)).toBe(false);
    expect(meetDays(thu)).toHaveLength(6);
  });
  it("Friday offers morning hours only, and warns after 13:00", () => {
    const fri = new Date(2026, 10, 6);
    expect(slotsFor(fri, thu)).toEqual(["09:00", "10:00", "11:00", "12:00"]);
    expect(timeWarning(fri, "15:30")).toContain("שבת");
    expect(timeWarning(fri, "10:00")).toBe("");
  });
  it("today only offers hours at least 30 minutes ahead", () => {
    const late = new Date(2026, 10, 5, 16, 45);
    expect(slotsFor(new Date(2026, 10, 5), late)[0]).toBe("18:00");
  });
  it("call back tomorrow morning means the next working day at 10:00", () => {
    const d = laterDate("tm", thu);
    expect(d.getDay()).toBe(0);
    expect(fT(d)).toBe("10:00");
  });
  it("times are shown in Israel time", () => {
    const utcNoon = new Date(Date.UTC(2026, 10, 5, 12, 0));
    expect(fT(utcNoon)).toBe("14:00");
    expect(wall(utcNoon).getHours()).toBe(14);
  });
});

describe("phone numbers", () => {
  it("accepts the ways people type Israeli numbers", () => {
    for (const v of ["050-1234567", "0501234567", "050 123 4567", "+972501234567", "972-50-1234567"]) expect(normalizePhone(v)).toBe("+972501234567");
  });
  it("fixes +972, 972, a missing 0 and an extra 0 on its own", () => {
    for (const v of ["501234567", "972501234567", "+9720501234567", "9720501234567", "00972501234567", "(+972) 50 123 4567", "\u200f050-123-4567\u200e"]) expect(normalizePhone(v)).toBe("+972501234567");
    expect(normalizePhone("03-1234567")).toBe("+97231234567");
    expect(normalizePhone("31234567")).toBe("+97231234567");
  });
  it("reads foreign numbers written without the +", () => {
    expect(normalizePhone("447911123456")).toBe("+447911123456");
    expect(normalizePhone("00447911123456")).toBe("+447911123456");
    expect(normalizePhone("+1 212 555 1234")).toBe("+12125551234");
  });
  it("takes the first good number when a field has two", () => {
    expect(normalizePhone("0501234567 / 0521111111")).toBe("+972501234567");
    expect(normalizePhone("050123 או 052-111-1111")).toBe("+972521111111");
  });
  it("refuses a number with a digit missing, but keeps it for an incoming lead and flags it", () => {
    expect(normalizePhone("050123456")).toBeNull();
    expect(normalizeLeadPhone("050123456")).toEqual({ phone: "+97250123456", suspect: true });
    expect(normalizeLeadPhone("501234567")).toEqual({ phone: "+972501234567", suspect: false });
    expect(normalizeLeadPhone("123")).toBeNull();
  });
  it("rejects what is not a phone number", () => {
    expect(normalizePhone("123")).toBeNull();
    expect(normalizePhone("")).toBeNull();
  });
  it("shows Israeli numbers the local way", () => {
    expect(formatPhone("+972501234567")).toBe("050-123-4567");
  });
});
