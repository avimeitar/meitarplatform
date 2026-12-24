import { describe, expect, it } from "vitest";
import { cleanAutoConfig, dailyDue, dayBeforeDue, morningDue, twoHoursDue } from "@/lib/automations";
import { meetingWordOf } from "@/lib/whatsapp/acts";
import { eventJson, hashPhone } from "@/lib/capi";
import { isMonth, monthRange, per, shiftMonth, totals } from "@/lib/crm/campaigns";

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m); // December 2026, Israel time (TZ=Asia/Jerusalem)

describe("when automations are due", () => {
  it("the day-before reminder goes on the day before from 16:00, and a Sunday meeting on Friday from 12:00", () => {
    const meet = at(15, 10); // Tuesday
    expect(dayBeforeDue(meet, at(14, 15, 59))).toBe(false);
    expect(dayBeforeDue(meet, at(14, 16))).toBe(true);
    expect(dayBeforeDue(meet, at(14, 23, 59))).toBe(true);
    expect(dayBeforeDue(meet, at(13, 18))).toBe(false);
    expect(dayBeforeDue(meet, at(15, 8))).toBe(false);
    const sunday = at(13, 11); // 13.12.2026
    expect(dayBeforeDue(sunday, at(12, 16))).toBe(false); // not on Saturday
    expect(dayBeforeDue(sunday, at(11, 11, 59))).toBe(false);
    expect(dayBeforeDue(sunday, at(11, 12))).toBe(true);
  });
  it("the morning reminder goes on the meeting day from 9:00, while the meeting is ahead", () => {
    const meet = at(15, 14);
    expect(morningDue(meet, at(15, 8, 59))).toBe(false);
    expect(morningDue(meet, at(15, 9))).toBe(true);
    expect(morningDue(meet, at(14, 9))).toBe(false);
    expect(morningDue(meet, at(15, 14, 1))).toBe(false);
  });
  it("a client's answer about the meeting: 1, a car number, no parking", () => {
    expect(meetingWordOf("1")).toEqual({ act: "confirm" });
    expect(meetingWordOf(" 1 ")).toEqual({ act: "confirm" });
    expect(meetingWordOf("מאשר")).toEqual({ act: "confirm" });
    expect(meetingWordOf("לא צריך חנייה")).toEqual({ act: "noparking" });
    expect(meetingWordOf("אין צורך בחניה")).toEqual({ act: "noparking" });
    expect(meetingWordOf("12-345-67")).toEqual({ act: "car", car: "12-345-67" });
    expect(meetingWordOf("מספר רכב 1234567")).toEqual({ act: "car", car: "12-345-67" });
    expect(meetingWordOf("123 45 678")).toEqual({ act: "car", car: "123-45-678" });
    expect(meetingWordOf("11")).toBeNull();
    expect(meetingWordOf("050-1234567")).toBeNull(); // a phone number: 10 digits
    expect(meetingWordOf("אני מגיע עם 2 חברים")).toBeNull();
  });
  it("the two-hour reminder covers the two hours before, and not a meeting that passed", () => {
    const meet = at(15, 12);
    expect(twoHoursDue(meet, at(15, 10))).toBe(true);
    expect(twoHoursDue(meet, at(15, 11, 30))).toBe(true);
    expect(twoHoursDue(meet, at(15, 9, 59))).toBe(false);
    expect(twoHoursDue(meet, at(15, 12, 1))).toBe(false);
  });
  it("the daily summary is from 19:00, and never on Saturday", () => {
    expect(dailyDue(at(13, 18, 59))).toBe(false);
    expect(dailyDue(at(13, 19))).toBe(true);
    expect(dailyDue(at(12, 20))).toBe(false); // 12.12.2026 is a Saturday
  });
  it("a stored setting is read safely", () => {
    const c = cleanAutoConfig({ welcome: { on: true, templateId: "t1", since: "2026-12-10T08:00:00.000Z" }, meet2h: { on: "yes" } });
    expect(c.welcome).toEqual({ on: true, templateId: "t1", since: "2026-12-10T08:00:00.000Z", steps: [] });
    expect(c.meet2h.on).toBe(false);
    expect(c.daily).toEqual({ on: false, templateId: null, since: null, steps: [] });
  });
  it("the messages to a client who didn't answer keep a template per message, the first being the automation's own", () => {
    const c = cleanAutoConfig({ noAnswer: { on: true, templateId: "t1", steps: ["x", 7, "t3", "t4"] } });
    expect(c.noAnswer.steps).toEqual(["t1", null, "t3"]);
    expect(cleanAutoConfig({ noAnswer: { templateId: "t1" } }).noAnswer.steps).toEqual(["t1", null, null]);
  });
});

describe("events for Meta", () => {
  it("keeps a long lead id exact and hashes the phone without the plus", () => {
    const j = eventJson("won", "9007199254740993", "+972501234567", new Date(1_765_000_000_000));
    expect(j).toContain('"lead_id":9007199254740993');
    expect(JSON.parse(j).event_name).toBe("Deal Won");
    expect(JSON.parse(j).user_data.ph[0]).toBe(hashPhone("972501234567"));
    expect(JSON.parse(j).action_source).toBe("system_generated");
    expect(() => eventJson("meet", "12a", "+972501234567", new Date())).toThrow();
  });
});

describe("campaign costs", () => {
  it("months and cost per result", () => {
    expect(isMonth("2026-12")).toBe(true);
    expect(isMonth("2026-13")).toBe(false);
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(monthRange("2026-12")[1]).toEqual(new Date(2027, 0, 1));
    expect(per(1000, 3)).toBe(333);
    expect(per(1000, 0)).toBeNull();
    expect(per(null, 5)).toBeNull();
    const t = totals([
      { name: "א", cost: 1000, leads: 10, meetings: 2, held: 1, deals: 0 },
      { name: "ב", cost: null, leads: 5, meetings: 1, held: 0, deals: 1 },
    ]);
    expect(t).toMatchObject({ cost: 1000, leads: 15, meetings: 3, deals: 1 });
  });
});
