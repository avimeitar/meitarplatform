import { describe, expect, it } from "vitest";
import { Fireberry, isActiveUser, safeId } from "@/lib/fireberryApi";
import { collect, fbDay, fbTime, matchUser, meetStatus, noteText } from "@/lib/fireberryFuture";

const REP_A = "aaaaaaaa-0000-4000-8000-000000000001";
const REP_B = "aaaaaaaa-0000-4000-8000-000000000002";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000003";
const ACC1 = "bbbbbbbb-0000-4000-8000-000000000001";
const ACC2 = "bbbbbbbb-0000-4000-8000-000000000002";

describe("reading Fireberry's values", () => {
  it("times are Israel time with no zone", () => {
    const d = fbTime("2026-12-23T16:00:00")!;
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 23, 16, 0]);
    expect(fbTime(null)).toBeNull();
    expect(fbTime("not a date")).toBeNull();
    expect(fbDay(new Date(2026, 0, 5, 23, 30))).toBe("2026-01-05");
  });

  it("notes become plain text with their line breaks", () => {
    expect(noteText("<span>עיר כלשהי , לא רכש&nbsp;קרקע</span>")).toBe("עיר כלשהי , לא רכש קרקע");
    expect(noteText("<p>שורה&nbsp;1</p><p>שורה 2<br>3 &amp; &quot;4&quot;</p>")).toBe('שורה 1\nשורה 2\n3 & "4"');
    expect(noteText("<span>\u00a0</span>")).toBe("");
  });

  it("meeting statuses", () => {
    expect(meetStatus(3)).toEqual({ status: "set", confirmed: false });
    expect(meetStatus(5)).toEqual({ status: "set", confirmed: true });
    expect(meetStatus(6).status).toBe("held");
    expect(meetStatus(9).status).toBe("cancel");
  });

  it("a user's status as a number or as its label", () => {
    expect(isActiveUser({ statuscode: 1 })).toBe(true);
    expect(isActiveUser({ statuscode: "פעיל" })).toBe(true);
    expect(isActiveUser({ statuscode: "לא פעיל" })).toBe(false);
    expect(isActiveUser({ statuscode: 2 })).toBe(false);
  });

  it("only GUIDs go into a query", () => {
    expect(safeId(REP_A)).toBe(REP_A);
    expect(() => safeId("x' OR '1'='1")).toThrow();
  });

  it("names: the full name, or a first name only one active user has", () => {
    const users = [
      { id: "a", name: "רונית דוגמה", active: true },
      { id: "b", name: "יואב שמש", active: true },
      { id: "c", name: "אבי כהן", active: true },
      { id: "d", name: "אבי לוי", active: true },
      { id: "e", name: "מיכל בר", active: false },
    ];
    expect(matchUser("יואב שמש", users)).toBe("b");
    expect(matchUser("רונית לוי", users)).toBe("a");
    expect(matchUser("אבי מזרחי", users)).toBe("");
    expect(matchUser("מיכל גולן", users)).toBe("");
    expect(matchUser("", users)).toBe("");
  });
});

/** A small Fireberry: answers queries from these tables, one page each. */
function fakeFireberry(tables: Record<number, Record<string, unknown>[]>) {
  const seen: { objecttype: number; query: string }[] = [];
  const doFetch = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    seen.push({ objecttype: body.objecttype, query: body.query });
    const rows = (tables[body.objecttype] ?? []).filter((r) => matches(r, body.query));
    return new Response(JSON.stringify({ success: true, data: { Data: rows, IsLastPage: true } }), { status: 200 });
  };
  return { fb: new Fireberry("token", doFetch, 0), seen };
}

/** Enough of Fireberry's query language for the queries collect() sends: (a = 'x') AND/OR (b >= 'y'). */
function matches(r: Record<string, unknown>, q: string): boolean {
  if (!q) return true;
  const or = q.split(/\)\s+OR\s+\(/).map((x) => x.replace(/^\(+|\)+$/g, ""));
  if (or.length > 1 && !/ AND /.test(q)) return or.some((c) => cond(r, c));
  const parts = q.split(/\s+AND\s+/).map((x) => x.replace(/^\(+|\)+$/g, ""));
  return parts.every((p) => (p.includes(" OR ") ? p.split(/\)?\s+OR\s+\(?/).some((c) => cond(r, c)) : cond(r, p)));
}
function cond(r: Record<string, unknown>, c: string): boolean {
  const m = /^\(?(\w+)\s*(>=|=)\s*'?([^')]*)'?\)?$/.exec(c.trim());
  if (!m) return true;
  const v = String(r[m[1]] ?? "");
  return m[2] === "=" ? v === m[3] : v >= m[3];
}

describe("what is read from Fireberry", () => {
  const now = new Date(2026, 11, 22, 12, 0);
  const tables = {
    9: [
      { crmuserid: REP_A, fullname: "נציגה א", statuscode: "פעיל" },
      { crmuserid: REP_B, fullname: "סוכן ג", statuscode: "פעיל" },
      { crmuserid: OTHER, fullname: "מנהל ב", statuscode: "פעיל" },
    ],
    10: [
      // ahead: copied as a task
      { taskid: "11111111-1111-1111-1111-111111111111", ownerid: REP_A, ownername: "נציגה א", statuscode: 1, objecttypecode: 1, objectid: ACC1, subject: "לחזור אליו", scheduledend: "2026-12-24T10:00:00", createdon: "2026-12-20T09:00:00" },
      // a few days late: still work waiting
      { taskid: "22222222-2222-2222-2222-222222222222", ownerid: REP_A, ownername: "נציגה א", statuscode: 1, objecttypecode: 1, objectid: ACC1, subject: "אמ", scheduledend: "2026-12-19T10:00:00", createdon: "2026-12-18T09:00:00" },
      // long late, no date, done: history
      { taskid: "33333333-3333-3333-3333-333333333333", ownerid: REP_A, ownername: "נציגה א", statuscode: 1, objecttypecode: 1, objectid: ACC1, subject: "ישן", scheduledend: "2026-10-01T10:00:00", createdon: "2026-09-30T09:00:00" },
      { taskid: "44444444-4444-4444-4444-444444444444", ownerid: REP_A, ownername: "נציגה א", statuscode: 1, objecttypecode: 1, objectid: ACC1, subject: "לא רלוונטי", scheduledend: null, createdon: "2026-11-01T09:00:00" },
      { taskid: "55555555-5555-5555-5555-555555555555", ownerid: REP_A, ownername: "נציגה א", statuscode: 10, objecttypecode: 1, objectid: ACC1, subject: "בוצעה", scheduledend: "2026-12-30T10:00:00", createdon: "2026-11-01T09:00:00" },
      // someone else's: not copied
      { taskid: "66666666-6666-6666-6666-666666666666", ownerid: OTHER, ownername: "מנהל ב", statuscode: 1, objecttypecode: 1, objectid: ACC2, subject: "של אבי", scheduledend: "2026-12-24T10:00:00", createdon: "2026-12-20T09:00:00" },
    ],
    6: [
      // set by someone else, Dror is the agent: Dror's
      { activityid: "77777777-7777-7777-7777-777777777777", ownerid: OTHER, ownername: "מנהל ב", pcfsystemfield177: REP_B, pcfsystemfield177name: "סוכן ג", statuscode: 3, status: "תואמה", objecttypecode: 1, objectid: ACC2, objecttitle: "לקוח שני", scheduledstart: "2026-12-23T16:00:00", createdon: "2026-12-16T11:00:00", subject: "מטרו" },
      // cancelled: history only
      { activityid: "88888888-8888-8888-8888-888888888888", ownerid: REP_A, ownername: "נציגה א", statuscode: 9, status: "בוטלה", objecttypecode: 1, objectid: ACC1, objecttitle: "לקוח ראשון", scheduledstart: "2026-12-28T10:00:00", createdon: "2026-12-16T11:00:00", subject: "" },
    ],
    1: [
      { accountid: ACC1, accountname: "לקוח ראשון", telephone1: "050-000-0951", status: "בתהליך", originatinglead: "ספק- מטרו", ownerid: REP_A, ownername: "נציגה א", createdon: "2026-12-01T10:00:00" },
      { accountid: ACC2, accountname: "לקוח שני", telephone1: "+972500000952", status: "נקבעה פגישה", originatinglead: "ספק ב", ownerid: OTHER, ownername: "מנהל ב", createdon: "2026-11-23T07:00:00" },
    ],
    7: [{ noteid: "99999999-9999-9999-9999-999999999999", objectid: ACC1, notetext: "<span>עיר כלשהי</span>", createdon: "2026-12-16T11:27:03", createdbyname: "נציגה ד" }],
  };

  it("takes the tasks ahead and the meetings from today on, for the reps chosen, with each client's whole history", async () => {
    const { fb } = fakeFireberry(tables);
    const b = await collect(fb, [REP_A, REP_B], now);
    expect(b.since).toBe("2026-12-08");
    expect(b.futureTasks.sort()).toEqual(["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"]);
    expect(b.futureMeetings).toEqual(["77777777-7777-7777-7777-777777777777"]);
    expect(b.clients.map((c) => c.id).sort()).toEqual([ACC1, ACC2].sort());
    const c1 = b.clients.find((c) => c.id === ACC1)!;
    expect(c1.phone).toBe("+972500000951");
    expect(c1.tasks).toHaveLength(5);
    expect(c1.tasks.find((t) => t.subject === "בוצעה")?.done).toBe(true);
    expect(c1.meetings.map((m) => m.status)).toEqual([9]);
    expect(c1.notes).toEqual([{ id: "99999999-9999-9999-9999-999999999999", text: "עיר כלשהי", created: "2026-12-16T11:27:03", by: "נציגה ד" }]);
    expect(b.users.find((u) => u.id === REP_B)?.active).toBe(true);
  });

  it("asks Fireberry nothing with an id that is not a GUID", async () => {
    const { fb } = fakeFireberry(tables);
    await expect(collect(fb, ["x' OR '1'='1"], now)).rejects.toThrow();
  });
});
