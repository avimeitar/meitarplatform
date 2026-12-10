// The client's level from what is recorded on them: meetings, calls, coming back, and what the agents wrote.
import { describe, expect, it } from "vitest";
import { scoreLead, textSignals, type ScoreInput } from "@/lib/crm/score";

const now = new Date("2026-12-10T10:00:00Z");
const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
const lead = (x: Partial<ScoreInput> = {}): ScoreInput => ({ status: "process", attempts: 0, createdAt: ago(10), inquiries: [ago(10)], activities: [], meetings: [], tasks: [], ...x });
const note = (text: string, d = 1) => ({ kind: "note", direction: null, text, auto: null, createdAt: ago(d) });
const call = (d = 1) => ({ kind: "call", direction: "out", text: "שיחה יוצאת: היה מענה", auto: null, createdAt: ago(d) });
const labels = (texts: (string | { text: string; at: Date })[]) => textSignals(texts).map((s) => s.label);

describe("what the agents wrote", () => {
  it("finds money, a mortgage and the will to move on", () => {
    expect(labels(["יש לו הון עצמי של 800 אלף ואישור עקרוני מהבנק, רוצה להתקדם"])).toEqual(["יש הון עצמי או כסף מוכן", "יש אישור משכנתא", "רוצה להתקדם עכשיו"]);
  });

  it("a negated interest is not interest", () => {
    expect(labels(["הלקוח לא מעוניין כרגע"])).toEqual(["אמר שלא מעוניין"]);
    expect(labels(["מעוניין מאוד בפרויקט"])).toEqual(["הביע עניין"]);
  });

  it("takes a Hebrew prefix, but not a phrase inside another word", () => {
    expect(labels(["והתלהב מהמיקום"])).toEqual(["הביע עניין"]);
    // "מיד" is not "מידע"
    expect(labels(["ביקש עוד מידע"])).toEqual([]);
  });

  it("budget trouble and not now", () => {
    expect(labels(["אין תקציב, אולי בשנה הבאה"])).toEqual(["בעיית תקציב", "לא בשל עכשיו"]);
  });

  it("of two opposite things, the later one holds", () => {
    const older = { text: "אין תקציב כרגע", at: ago(20) };
    const newer = { text: "מכר דירה, יש לו כסף מוכן", at: ago(1) };
    expect(labels([older, newer])).toEqual(["יש הון עצמי או כסף מוכן"]);
    expect(labels([{ ...older, at: ago(1) }, { ...newer, at: ago(20) }])).toEqual(["בעיית תקציב"]);
  });

  it("already bought, whichever way it is written", () => {
    expect(labels(["קנה כבר במקום אחר"])).toEqual(["קנה כבר במקום אחר"]);
    expect(labels(["כבר קנו דירה"])).toEqual(["קנה כבר במקום אחר"]);
  });
});

describe("the level", () => {
  it("a new client nobody spoke with yet has no level", () => {
    const r = scoreLead(lead({ status: "new" }), now);
    expect(r.level).toBe("unknown");
    expect(r.nextStep).toBe("להתקשר");
  });

  it("after three calls without an answer: WhatsApp instead", () => {
    expect(scoreLead(lead({ status: "noans", attempts: 3 }), now).nextStep).toBe("לשלוח וואטסאפ במקום להתקשר שוב");
  });

  it("came to a meeting, has money and wants to move on: hot", () => {
    const r = scoreLead(lead({ status: "held", activities: [call(5), note("יש לו הון עצמי, רוצה להתקדם")], meetings: [{ status: "held", startAt: ago(2), confirmed: true, note: null, updatedAt: ago(2) }] }), now);
    expect(r.level).toBe("hot");
    expect(r.reasons[0]).toBe("+ הגיע לפגישה");
    expect(r.nextStep).toBe("לקבוע פגישת המשך או לשלוח הצעה");
  });

  it("said he isn't interested: cold, and check whether to close", () => {
    const r = scoreLead(lead({ activities: [call(), note("לא מעוניין, קנה כבר במקום אחר")] }), now);
    expect(r.level).toBe("cold");
    expect(r.nextStep).toBe("לבדוק אם לסמן ״לא רלוונטי״");
  });

  it("talked once, nothing special: warm", () => {
    expect(scoreLead(lead({ activities: [call()] }), now).level).toBe("warm");
  });

  it("a meeting soon that isn't confirmed: confirm it", () => {
    const r = scoreLead(lead({ status: "meet", activities: [call()], meetings: [{ status: "set", startAt: new Date(now.getTime() + 86_400_000), confirmed: false, note: null, updatedAt: ago(1) }] }), now);
    expect(r.nextStep).toBe("לאשר הגעה לפגישה");
  });

  it("long without contact cools a client down", () => {
    const fresh = scoreLead(lead({ activities: [call(2)] }), now).points;
    const old = scoreLead(lead({ activities: [call(100)] }), now).points;
    expect(old).toBeLessThan(fresh);
  });

  it("a closed client is closed", () => {
    expect(scoreLead(lead({ status: "won" }), now).level).toBe("closed");
    expect(scoreLead(lead({ status: "lost" }), now).level).toBe("closed");
  });
});
