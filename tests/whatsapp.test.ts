// WhatsApp, without a database: when broadcasts may go out, removal words, the template checks (the law's and Meta's),
// filling the fields, what Meta's errors mean, who a broadcast is for, and the clients' list filters it is built on.
import { describe, expect, it } from "vitest";
import { leadFilters, many } from "@/lib/crm/leadViews";
import { cleanAudience, draftProblems, reachable } from "@/lib/whatsapp/broadcast";
import { windowOpen } from "@/lib/whatsapp/chat";
import { waErrorInfo } from "@/lib/whatsapp/errors";
import { cleanRules, DEFAULT_RULES, inHours, isOptOutText, nextOpening } from "@/lib/whatsapp/rules";
import { checkTemplate, cleanContent, fieldsOf, fillBody, leadValues, metaBody, OPTOUT_PAYLOAD, orderButtons, resolveParams, sendComponents } from "@/lib/whatsapp/templates";

// Israel time (the tests run with TZ=Asia/Jerusalem): 10.12.2026 is a Thursday
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m);

describe("when broadcasts may go out", () => {
  const r = DEFAULT_RULES;
  it("Sunday to Thursday 09:00–20:00, Friday 09:00–13:00, never on Saturday", () => {
    expect(inHours(r, at(10, 8, 59))).toBe(false);
    expect(inHours(r, at(10, 9, 0))).toBe(true);
    expect(inHours(r, at(10, 19, 59))).toBe(true);
    expect(inHours(r, at(10, 20, 0))).toBe(false);
    expect(inHours(r, at(11, 12, 30))).toBe(true);
    expect(inHours(r, at(11, 13, 0))).toBe(false);
    expect(inHours(r, at(12, 12, 0))).toBe(false);
  });

  it("outside the hours, the next opening: Thursday night is Friday morning, Friday afternoon is Sunday morning", () => {
    expect(nextOpening(r, at(10, 21, 0))).toEqual(at(11, 9, 0));
    expect(nextOpening(r, at(11, 14, 0))).toEqual(at(13, 9, 0));
    expect(nextOpening(r, at(12, 10, 0))).toEqual(at(13, 9, 0));
    // inside the hours: now
    expect(nextOpening(r, at(13, 10, 15))).toEqual(at(13, 10, 15));
  });

  it("no Friday: Thursday night waits for Sunday", () => {
    expect(nextOpening({ ...r, fri: null }, at(10, 21, 0))).toEqual(at(13, 9, 0));
  });

  it("rules from a screen are cleaned: a span that ends before it starts, or a wait that is not offered, keep the default", () => {
    const c = cleanRules({ week: { from: "20:00", to: "09:00" }, fri: null, gapDays: 5, optOutReply: "  " });
    expect(c.week).toEqual(DEFAULT_RULES.week);
    expect(c.fri).toBeNull();
    expect(c.gapDays).toBe(DEFAULT_RULES.gapDays);
    expect(c.optOutReply).toBe(DEFAULT_RULES.optOutReply);
    expect(cleanRules({ week: { from: "08:30", to: "21:00" }, gapDays: 3 })).toMatchObject({ week: { from: "08:30", to: "21:00" }, gapDays: 3, fri: DEFAULT_RULES.fri });
  });
});

describe("a client who asks to be removed", () => {
  it("one of the words, alone: with or without punctuation, niqqud or capitals", () => {
    for (const t of ["הסר", "הסרה!", " הסירו אותי ", "STOP", "Unsubscribe.", "הָסֵר"]) expect(isOptOutText(t), t).toBe(true);
  });
  it("a word inside a sentence is not a request", () => {
    for (const t of ["אל תסירו אותי", "מה זה הסרה?", "הסר את הפגישה של מחר", "", null]) expect(isOptOutText(t), String(t)).toBe(false);
  });
});

describe("a template's checks", () => {
  const base = { title: "הזמנה לאירוע", category: "MARKETING", headerKind: "none", header: "", footer: "", buttons: [{ kind: "optout", text: "הסרה מהרשימה" }] };

  it("a marketing message must start with ״פרסומת״ and offer a way out", () => {
    const bad = checkTemplate(cleanContent({ ...base, body: "היי {לקוח}, מוזמנים לאירוע שלנו.", buttons: [] }));
    expect(bad.problems.map((p) => p.text)).toEqual(expect.arrayContaining(["הודעה שיווקית צריכה להתחיל במילה ״פרסומת״", expect.stringContaining("צריך דרך להסרה")]));
    const good = checkTemplate(cleanContent({ ...base, body: "פרסומת: היי {לקוח}, מוזמנים לאירוע שלנו." }));
    expect(good.problems).toEqual([]);
  });

  it("a line about removal in the footer is a way out too", () => {
    const t = checkTemplate(cleanContent({ ...base, body: "פרסומת: היי {לקוח}, מוזמנים לאירוע.", buttons: [], footer: "להסרה השיבו הסר" }));
    expect(t.problems).toEqual([]);
  });

  it("a service message needs neither", () => {
    expect(checkTemplate(cleanContent({ ...base, category: "UTILITY", buttons: [], body: "היי {לקוח}, הפגישה שלך נקבעה." })).problems).toEqual([]);
  });

  it("Meta's rules: no field at the start or the end, no two fields together, no stray braces", () => {
    const texts = (body: string) => checkTemplate(cleanContent({ ...base, body })).problems.map((p) => p.text).join(" | ");
    expect(texts("פרסומת: נפגשים ב{יום}")).toContain("בתחילת ההודעה או בסופה");
    expect(texts("פרסומת: היי {לקוח} {פרויקט} מחכה לך.")).toContain("שני שדות צמודים");
    expect(texts("פרסומת: היי {לקוח, יש מבצע.")).toContain("סוגריים מסולסלים");
  });

  it("buttons: quick replies before links, a full https address, one removal button", () => {
    const c = cleanContent({ ...base, body: "פרסומת: היי {לקוח}, יש מבצע.", buttons: [{ kind: "url", text: "לאתר", url: "http://x" }, { kind: "reply", text: "מעניין" }, { kind: "optout", text: "הסרה" }, { kind: "optout", text: "הסרה 2" }] });
    expect(c.buttons.map((b) => b.kind)).toEqual(["reply", "optout", "optout", "url"]);
    const p = checkTemplate(c).problems.map((x) => x.text);
    expect(p).toContain("קישור בכפתור צריך להתחיל ב-https:// ולהיות כתובת מלאה");
    expect(p).toContain("מספיק כפתור הסרה אחד");
  });
});

describe("the fields", () => {
  const body = "פרסומת: היי {לקוח}, כאן {מנהל הלקוח} מ{פרויקט}. {לקוח}, נשמח לראות אותך.";

  it("each field once, in order; Meta gets numbered places", () => {
    expect(fieldsOf(body)).toEqual(["לקוח", "מנהל הלקוח", "פרויקט"]);
    expect(metaBody(body)).toBe("פרסומת: היי {{1}}, כאן {{2}} מ{{3}}. {{4}}, נשמח לראות אותך.");
  });

  it("a client's own values, a fallback when one is missing, and the fields nothing was found for", () => {
    const own = leadValues({ name: "נועה כהן", owner: null, project: "מטרו רעננה" });
    const r = resolveParams(body, own);
    expect(r.params).toEqual(["נועה", "הצוות שלנו", "מטרו רעננה", "נועה"]);
    expect(fillBody(body, r.values)).toBe("פרסומת: היי נועה, כאן הצוות שלנו ממטרו רעננה. נועה, נשמח לראות אותך.");
    // a name with no letters is not a name; with no fallback, the field is missing
    expect(resolveParams(body, leadValues({ name: "0501234567", project: "" }), { פרויקט: { from: "lead", fallback: "" } }).missing).toEqual(["לקוח", "פרויקט"]);
  });

  it("fixed text for everyone, one line", () => {
    expect(resolveParams("פרסומת: מבצע {הנחה} עד סוף החודש.", {}, { הנחה: { from: "fixed", value: "10%\n בלבד" } }).params).toEqual(["10% בלבד"]);
  });

  it("the removal button carries its answer, so a tap is known", () => {
    const comps = sendComponents({ buttons: orderButtons([{ kind: "url", text: "לאתר", url: "https://a.b" }, { kind: "optout", text: "הסרה" }]) }, ["נועה"]);
    expect(comps).toEqual([
      { type: "body", parameters: [{ type: "text", text: "נועה" }] },
      { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: OPTOUT_PAYLOAD }] },
    ]);
  });
});

describe("a broadcast draft", () => {
  it("is ready only with recipients, an approved template, and words for every field that is not the client's", () => {
    const t = { status: "APPROVED", body: "פרסומת: היי {לקוח}, מבצע {הנחה} השבוע." };
    expect(draftProblems({ templateId: null, sendAt: null, fill: {} }, null, 0)).toEqual(["אין אף לקוח שיקבל את הדיוור", "צריך לבחור תבנית"]);
    expect(draftProblems({ templateId: "t", sendAt: null, fill: {} }, t, 5)).toEqual(["צריך לכתוב מה ייכנס בשדה {הנחה}"]);
    expect(draftProblems({ templateId: "t", sendAt: null, fill: { הנחה: { from: "fixed", value: "10%" } } }, t, 5)).toEqual([]);
    expect(draftProblems({ templateId: "t", sendAt: null, fill: {} }, { ...t, status: "PENDING" }, 5)).toContain("אפשר לשלוח רק תבנית ש-Meta אישרה");
    const now = at(10, 12, 0);
    expect(draftProblems({ templateId: "t", sendAt: at(10, 11, 0), fill: { הנחה: { from: "fixed", value: "10%" } } }, t, 5, now)).toEqual(["המועד שנבחר כבר עבר"]);
  });

  it("its audience: only real ids, or only the list's filters (never the sort)", () => {
    expect(cleanAudience({ mode: "ids", ids: ["cmxg17wrp00ckqb7d9ptzfdgd", "x", "cmxg17wrp00ckqb7d9ptzfdgd", "<script>"] })).toEqual({ mode: "ids", ids: ["cmxg17wrp00ckqb7d9ptzfdgd"] });
    expect(cleanAudience({ mode: "filter", filter: { status: "new,process", sort: "name", evil: "1", q: " נועה " } })).toEqual({ mode: "filter", filter: { status: "new,process", q: "נועה" } });
  });

  it("a landline can't get WhatsApp; a mobile, a 07 number or a number abroad can", () => {
    expect(reachable("+97235551234")).toBe(false);
    expect(reachable("+972501234567")).toBe(true);
    expect(reachable("+972732001234")).toBe(true);
    expect(reachable("+442071234567")).toBe(true);
  });
});

describe("conversations and Meta's answers", () => {
  it("a free reply only within 24 hours of the client's last message", () => {
    const now = at(10, 12, 0);
    expect(windowOpen(new Date(now.getTime() - 23.9 * 3600_000), now)).toBe(true);
    expect(windowOpen(new Date(now.getTime() - 24 * 3600_000), now)).toBe(false);
    expect(windowOpen(null, now)).toBe(false);
  });

  it("what an error means: try again, give up on this client, stop the broadcast, or the client asked out", () => {
    expect(waErrorInfo(null).kind).toBe("retry");
    expect(waErrorInfo(131026).kind).toBe("fail");
    expect(waErrorInfo(131050).kind).toBe("optout");
    expect(waErrorInfo(131047).kind).toBe("window");
    expect(waErrorInfo(190).kind).toBe("pause");
    expect(waErrorInfo(132999, "x")).toEqual({ kind: "fail", text: "בעיה בתבנית: x" });
  });
});

describe("the clients' list filters a broadcast is built on", () => {
  const now = at(10, 12, 0);
  it("several values of one filter, each once", () => {
    expect(many("new, process,new,,")).toEqual(["new", "process"]);
    expect(leadFilters({ status: "new,process,nonsense" }, true, now)).toEqual([{ status: { in: ["new", "process"] } }]);
  });

  it("a project or a client manager may be ״none״ too; the client manager only for managers", () => {
    expect(leadFilters({ project: "p1,none" }, true, now)).toEqual([{ OR: [{ projectId: { in: ["p1"] } }, { projectId: null }] }]);
    expect(leadFilters({ owner: "u1" }, false, now)).toEqual([]);
    expect(leadFilters({ owner: "none" }, true, now)).toEqual([{ ownerId: null }]);
  });

  it("last activity: within the last days, or more than that many days ago", () => {
    expect(leadFilters({ act: "d7" }, true, now)).toEqual([{ lastActivityAt: { gte: new Date(now.getTime() - 7 * 86_400_000) } }]);
    expect(leadFilters({ act: "o30" }, true, now)).toEqual([{ lastActivityAt: { lt: new Date(now.getTime() - 30 * 86_400_000) } }]);
    expect(leadFilters({ act: "o3" }, true, now)).toEqual([]);
  });

  it("by broadcast: any, none, one, and what came of it", () => {
    expect(leadFilters({ bc: "none" }, true, now)).toEqual([{ broadcasts: { none: { sentAt: { not: null } } } }]);
    expect(leadFilters({ bc: "any" }, true, now)).toEqual([{ broadcasts: { some: { sentAt: { not: null } } } }]);
    expect(leadFilters({ bc: "cmxg4aaru004fn57d9q8lu6ti", bcr: "replied" }, true, now)).toEqual([{ broadcasts: { some: { broadcastId: "cmxg4aaru004fn57d9q8lu6ti", repliedAt: { not: null } } } }]);
    expect(leadFilters({ bc: "cmxg4aaru004fn57d9q8lu6ti", bcr: "unread" }, true, now)).toEqual([{ broadcasts: { some: { broadcastId: "cmxg4aaru004fn57d9q8lu6ti", status: { in: ["SENT", "DELIVERED"] }, repliedAt: null } } }]);
    expect(leadFilters({ bc: "drop table" }, true, now)).toEqual([]);
  });
});
