// The messages to a client who didn't answer, without a database: when each one is due, the times a client can pick,
// what the acting buttons carry, and the ready-made templates passing Meta's and the law's checks.
import { describe, expect, it } from "vitest";
import { nextDue, workdaysLater } from "@/lib/flows";
import { callTimes } from "@/lib/whatsapp/acts";
import { READY, READY_NO_ANSWER } from "@/lib/whatsapp/ready";
import { checkTemplate, cleanContent, sendComponents } from "@/lib/whatsapp/templates";

// Israel time (the tests run with TZ=Asia/Jerusalem): 10.12.2026 is a Thursday
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m);

describe("when the next message is due", () => {
  it("in working days, at 10:30: Friday and Saturday are skipped", () => {
    expect(workdaysLater(at(10, 12), 1)).toEqual(at(13, 10, 30));
    expect(workdaysLater(at(13, 12), 3)).toEqual(at(16, 10, 30));
    expect(workdaysLater(at(15, 19), 3)).toEqual(at(20, 10, 30));
  });
  it("the next working day after the first, three working days after the second, two more before the closing task", () => {
    expect(nextDue(1, at(14, 11))).toEqual(at(15, 10, 30));
    expect(nextDue(2, at(15, 10, 31))).toEqual(at(20, 10, 30));
    expect(nextDue(3, at(20, 10, 31))).toEqual(at(22, 10, 30));
  });
});

describe("the times a client can pick to be called back", () => {
  it("this afternoon while there is time, then the next working day", () => {
    expect(callTimes(at(13, 11)).map((t) => t.title)).toEqual(["היום אחר הצהריים", "מחר בבוקר", "מחר אחר הצהריים"]);
    expect(callTimes(at(13, 11))[0].at).toEqual(at(13, 16));
  });
  it("on Thursday the next working day is Sunday, by its name", () => {
    expect(callTimes(at(10, 10)).map((t) => t.title)).toEqual(["היום אחר הצהריים", "ראשון בבוקר", "ראשון אחר הצהריים"]);
    expect(callTimes(at(10, 15, 30)).map((t) => t.title)).toEqual(["ראשון בבוקר", "ראשון אחר הצהריים", "שני בבוקר"]);
    expect(callTimes(at(12, 10)).map((t) => t.at)).toEqual([at(13, 10), at(13, 16), at(14, 10)]);
  });
  it("every title fits a WhatsApp button (20 characters)", () => {
    for (const d of [at(10, 10), at(11, 9), at(13, 11), at(14, 16)]) for (const t of callTimes(d)) expect(t.title.length).toBeLessThanOrEqual(20);
  });
});

describe("buttons that act", () => {
  it("a quick reply keeps what it does; other kinds don't", () => {
    const c = cleanContent({ buttons: [{ kind: "reply", text: "אפשר להתקשר עכשיו", act: "call" }, { kind: "reply", text: "סתם", act: "nonsense" }, { kind: "url", text: "לאתר", url: "https://meitar.co.il", act: "call" }] });
    expect(c.buttons.map((b) => b.act)).toEqual(["call", undefined, undefined]);
  });
  it("each acting quick reply carries its action when the template is sent, as the removal button carries its own", () => {
    const comps = sendComponents({ buttons: READY.na1.buttons }, ["נועה"]);
    const payloads = comps.filter((c) => c.type === "button").map((c) => (c.parameters as { payload: string }[])[0].payload);
    expect(payloads).toEqual(["ACT:call", "ACT:when"]);
    expect(sendComponents({ buttons: [{ kind: "optout", text: "הסרה" }, { kind: "reply", text: "תודה" }] }, [])).toEqual([{ type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "OPTOUT" }] }]);
  });
});

describe("the ready-made templates", () => {
  it("pass every check, as service messages with two acting buttons (no lost answer)", () => {
    for (const k of READY_NO_ANSWER) {
      const t = READY[k];
      expect(checkTemplate(t).problems, t.title).toEqual([]);
      expect(t.category).toBe("UTILITY");
      expect(t.buttons.filter((b) => b.act)).toHaveLength(2);
    }
  });
});
