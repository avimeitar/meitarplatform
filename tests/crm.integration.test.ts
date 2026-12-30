// Runs against a real PostgreSQL database: TEST_DATABASE_URL=... npm test
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

d("CRM rules on a real database", () => {
  let prisma: typeof import("@/lib/db").prisma;
  let crm: typeof import("@/lib/crm/service");
  let undo: typeof import("@/lib/undo");
  let by: { id: string; name: string };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma } = await import("@/lib/db"));
    crm = await import("@/lib/crm/service");
    undo = await import("@/lib/undo");
    await prisma.$executeRawUnsafe('TRUNCATE "WaMessage", "WaChat", "BroadcastRecipient", "Broadcast", "WaTemplate", "Lead", "Activity", "Meeting", "Task", "Inquiry", "ActionLog", "PushSubscription", "ArchiveRecord", "ArchiveBatch", "MetaForm", "MetaPage", "MetaInvite", "MetaLead", "SourceCode", "SavedView", "session", "account", "user", "Role" CASCADE');
    const role = await prisma.role.create({ data: { key: "agent", name: "סוכן", permissions: ["leads.view_all", "leads.create", "leads.edit"] } });
    const u = await prisma.user.create({ data: { id: "u-test", name: "סוכנת בדיקה", email: "t@users.meitar.invalid", roleId: role.id, autoAssign: true } });
    by = { id: u.id, name: u.name };
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function newLead(phone: string) {
    const { result } = await undo.withUndo(by.id, "test", (tx, rec) => crm.createOrMergeLead(tx, rec, { name: "ליד בדיקה", phone, source: "פייסבוק", owner: "auto" }, null));
    return result;
  }

  it("statuses a manager adds: shown by name, behaving like the built-in one, and gone with any other change", async () => {
    const { saveList } = await import("@/lib/lists");
    const { leadStatusName, extraOf } = await import("@/lib/crm/extraStatus");
    const mortgage = { id: "mort01", name: "ממתין לאישור משכנתא", base: "process" };
    const cold = { id: "cold01", name: "התקרר", base: "lost" };
    const waiting = { id: "wait01", name: "התקיימה, ממתינים לתשובה", base: "held" };
    await saveList("leadExtra", [mortgage, cold, { id: "bad", name: "", base: "process" }]);
    await saveList("meetingExtra", [waiting]);
    const lists = await (await import("@/lib/lists")).getLists();
    expect(lists.leadExtra.map((x) => x.id)).toEqual(["mort01", "cold01"]);

    const { leadId } = await newLead("+972500000909");
    await undo.withUndo(by.id, "x", (tx, rec) => crm.setLeadStatus(tx, rec, leadId, "process", by.id, { sub: mortgage }));
    let l = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect([l.status, l.subStatus]).toEqual(["process", "mort01"]);
    expect(leadStatusName(l.status, l.subStatus, lists.leadExtra)).toBe("ממתין לאישור משכנתא");
    let last = await prisma.activity.findFirstOrThrow({ where: { leadId, kind: "status" }, orderBy: { createdAt: "desc" } });
    expect(last.text).toBe("הסטטוס השתנה מ״חדש״ ל״ממתין לאישור משכנתא״");
    // still an open client: in the queue's statuses
    const { OPEN_STATUSES } = await import("@/lib/crm/constants");
    expect(OPEN_STATUSES).toContain(l.status);

    // a meeting with an added status; booking it takes the client to "נקבעה פגישה", which takes the added one off
    const start = new Date(Date.now() - 3600_000);
    const { result: m } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start, place: "זום", direct: true }));
    l = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect([l.status, l.subStatus]).toEqual(["meet", null]);
    const r = await undo.withUndo(by.id, "x", (tx, rec) => crm.setMeetingStatus(tx, rec, m.id, "held", by, waiting));
    expect(r.result).toContain("התקיימה, ממתינים לתשובה");
    let mt = await prisma.meeting.findUniqueOrThrow({ where: { id: m.id } });
    expect([mt.status, mt.subStatus]).toEqual(["held", "wait01"]);
    // it behaves like "held": the client went to "התקיימה פגישה" with a follow-up call
    l = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(l.status).toBe("held");
    expect(await prisma.task.count({ where: { leadId, auto: "follow", done: false } })).toBe(1);
    // the built-in "held" again: only the added one goes, nothing else happens twice
    await undo.withUndo(by.id, "x", (tx, rec) => crm.setMeetingStatus(tx, rec, m.id, "held", by));
    mt = await prisma.meeting.findUniqueOrThrow({ where: { id: m.id } });
    expect([mt.status, mt.subStatus]).toEqual(["held", null]);
    expect(await prisma.task.count({ where: { leadId, auto: "follow", done: false } })).toBe(1);
    expect(extraOf("held", "wait01", lists.meetingExtra)?.name).toBe("התקיימה, ממתינים לתשובה");
    expect(extraOf("set", "wait01", lists.meetingExtra)).toBeNull();

    // a closed one: like "לא רלוונטי", the reason is its name
    const { result: msg } = await undo.withUndo(by.id, "x", (tx, rec) => crm.logLost(tx, rec, leadId, by, cold.name, false, cold));
    expect(msg).toBe("סומן ״התקרר״");
    l = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect([l.status, l.subStatus, l.lostReason]).toEqual(["lost", "cold01", "התקרר"]);
    last = await prisma.activity.findFirstOrThrow({ where: { leadId, kind: "status" }, orderBy: { createdAt: "desc" } });
    expect(last.text).toBe("הסטטוס השתנה מ״התקיימה פגישה״ ל״התקרר״");

    // undo brings the added status back with the built-in one
    const { undoId } = await undo.withUndo(by.id, "x", (tx, rec) => crm.setLeadStatus(tx, rec, leadId, "follow", by.id));
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).subStatus).toBeNull();
    await undo.undo(by.id, undoId!);
    l = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect([l.status, l.subStatus]).toEqual(["lost", "cold01"]);
    await prisma.setting.deleteMany({ where: { key: { in: ["statuses.lead", "statuses.meeting"] } } });
  });

  it("a second inquiry from the same phone joins the existing lead", async () => {
    const a = await newLead("+972500000101");
    const b = await newLead("+972500000101");
    expect(b.duplicate).toBe(true);
    expect(b.leadId).toBe(a.leadId);
    expect(await prisma.inquiry.count({ where: { leadId: a.leadId } })).toBe(2);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: a.leadId } })).ownerId).toBe(by.id);
  });

  it("three calls without an answer move the lead to ״אין מענה״ with retry tasks", async () => {
    const { leadId } = await newLead("+972500000102");
    for (let i = 0; i < 3; i++) await undo.withUndo(by.id, "noans", (tx, rec) => crm.logNoAnswer(tx, rec, leadId, by));
    const l = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(l.attempts).toBe(3);
    expect(l.status).toBe("noans");
    expect(await prisma.task.count({ where: { leadId, auto: "retry" } })).toBe(3);
  });

  it("a cancelled meeting asks to reschedule, and reversing it removes that task", async () => {
    const { leadId } = await newLead("+972500000103");
    const start = new Date(Date.now() + 2 * 86400_000);
    const { result: m } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start, place: "זום", direct: true }));
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).status).toBe("meet");
    await undo.withUndo(by.id, "cancel", (tx, rec) => crm.setMeetingStatus(tx, rec, m.id, "cancel", by));
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).status).toBe("resched");
    expect(await prisma.task.count({ where: { leadId, auto: "resched", done: false } })).toBe(1);
    await undo.withUndo(by.id, "set", (tx, rec) => crm.setMeetingStatus(tx, rec, m.id, "set", by));
    expect(await prisma.task.count({ where: { leadId, auto: "resched", done: false } })).toBe(0);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).status).toBe("meet");
  });

  it("a meeting stands on its own: it works without a lead, and stays when its lead is deleted", async () => {
    const start = new Date(Date.now() + 3 * 86400_000);
    const alone = await prisma.meeting.create({ data: { clientName: "לקוח מפיירברי", subject: "אתונה", startAt: start, place: "", status: "set", setById: by.id } });
    const { result: msg } = await undo.withUndo(by.id, "held", (tx, rec) => crm.setMeetingStatus(tx, rec, alone.id, "held", by));
    expect(msg).toContain("לקוח");
    expect((await prisma.meeting.findUniqueOrThrow({ where: { id: alone.id } })).status).toBe("held");
    await undo.withUndo(by.id, "move", (tx, rec) => crm.moveMeeting(tx, rec, alone.id, by, new Date(start.getTime() + 3600_000)));
    await undo.withUndo(by.id, "confirm", (tx, rec) => crm.confirmMeeting(tx, rec, alone.id, by, true));
    expect((await prisma.meeting.findUniqueOrThrow({ where: { id: alone.id } })).confirmed).toBe(true);

    const { leadId } = await newLead("+972500000109");
    const { result: m } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start, place: "זום", direct: true }));
    await prisma.lead.delete({ where: { id: leadId } });
    const kept = await prisma.meeting.findUniqueOrThrow({ where: { id: m.id } });
    expect(kept.leadId).toBe(null);
  });

  it("undo puts everything back: the meeting, the status and the timeline", async () => {
    const { leadId } = await newLead("+972500000104");
    const before = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: { _count: { select: { activities: true } } } });
    const { undoId } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start: new Date(Date.now() + 86400_000), place: "זום", direct: false }));
    expect(undoId).toBeTruthy();
    const r = await undo.undo(by.id, undoId as string);
    expect(r.ok).toBe(true);
    const after = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: { _count: { select: { activities: true } } } });
    expect(after.status).toBe(before.status);
    expect(after._count.activities).toBe(before._count.activities);
    expect(await prisma.meeting.count({ where: { leadId } })).toBe(0);
    expect((await undo.undo(by.id, undoId as string)).ok).toBe(false);
  });

  it("a signed deal stays signed when its meeting is marked, moved or a new one is booked", async () => {
    const { leadId } = await newLead("+972500000201");
    const start = new Date(Date.now() + 2 * 86400_000);
    const { result: m } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start, place: "זום", direct: true }));
    await undo.withUndo(by.id, "won", (tx, rec) => crm.setLeadStatus(tx, rec, leadId, "won", by.id));
    const closedAt = (await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).closedAt;
    expect(closedAt).toBeTruthy();
    await undo.withUndo(by.id, "held", (tx, rec) => crm.setMeetingStatus(tx, rec, m.id, "held", by));
    await undo.withUndo(by.id, "move", (tx, rec) => crm.moveMeeting(tx, rec, m.id, by, new Date(start.getTime() + 3600_000)));
    await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start: new Date(start.getTime() + 86400_000), place: "זום", direct: true }));
    await undo.withUndo(by.id, "cancel", (tx, rec) => crm.setMeetingStatus(tx, rec, m.id, "cancel", by));
    const l = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(l.status).toBe("won");
    expect(l.closedAt?.getTime()).toBe(closedAt?.getTime());
    expect(await prisma.task.count({ where: { leadId, done: false, auto: { not: null } } })).toBe(0);
  });

  it("an answered call starts the count again, and a lead with a meeting doesn't become ״אין מענה״ by itself", async () => {
    const { leadId } = await newLead("+972500000202");
    await undo.withUndo(by.id, "miss", (tx, rec) => crm.logNoAnswer(tx, rec, leadId, by));
    await undo.withUndo(by.id, "miss", (tx, rec) => crm.logNoAnswer(tx, rec, leadId, by));
    await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start: new Date(Date.now() + 2 * 86400_000), place: "זום", direct: false }));
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).attempts).toBe(0);
    for (let i = 0; i < 3; i++) await undo.withUndo(by.id, "miss", (tx, rec) => crm.logNoAnswer(tx, rec, leadId, by));
    const l = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(l.status).toBe("meet");
    expect(l.attempts).toBe(3);
  });

  it("only the newest reminder stays open, and after three tries the next one is the next working day", async () => {
    const { leadId } = await newLead("+972500000203");
    for (let i = 0; i < 3; i++) await undo.withUndo(by.id, "miss", (tx, rec) => crm.logNoAnswer(tx, rec, leadId, by));
    const open = await prisma.task.findMany({ where: { leadId, done: false } });
    expect(open).toHaveLength(1);
    expect(open[0].dueAt.getHours()).toBe(10);
    expect(open[0].dueAt.getTime()).toBeGreaterThan(Date.now() + 3 * 3600_000);
    await undo.withUndo(by.id, "callback", (tx, rec) => crm.logCallback(tx, rec, leadId, by, new Date(Date.now() + 86400_000), "מחר"));
    const after = await prisma.task.findMany({ where: { leadId, done: false } });
    expect(after.map((t) => t.auto)).toEqual(["callback"]);
  });

  it("marking a lead not relevant cancels its future meetings", async () => {
    const { leadId } = await newLead("+972500000204");
    const { result: m } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start: new Date(Date.now() + 2 * 86400_000), place: "זום", direct: true }));
    const { result: msg } = await undo.withUndo(by.id, "lost", (tx, rec) => crm.logLost(tx, rec, leadId, by, "אין עניין", true));
    expect(msg).toContain("בוטלה");
    expect((await prisma.meeting.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("cancel");
  });

  it("not relevant needs no reason, and one can be added after", async () => {
    const { leadId } = await newLead("+972500000208");
    const { result: msg } = await undo.withUndo(by.id, "lost", (tx, rec) => crm.logLost(tx, rec, leadId, by, null, false));
    expect(msg).toBe("סומן ״לא רלוונטי״");
    let lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect([lead.status, lead.lostReason]).toEqual(["lost", null]);
    await undo.withUndo(by.id, "reason", (tx, rec) => crm.setLeadStatus(tx, rec, leadId, "lost", by.id, { reason: "אין עניין" }));
    lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(lead.lostReason).toBe("אין עניין");
  });

  it("an open lead with no date to come back to stays in the queue", async () => {
    const { leadId } = await newLead("+972500000205");
    await undo.withUndo(by.id, "process", (tx, rec) => crm.setLeadStatus(tx, rec, leadId, "process", by.id));
    await prisma.lead.update({ where: { id: leadId }, data: { nextAt: null } });
    const q = await crm.buildQueue(by.id);
    expect(q.some((x) => x.leadId === leadId)).toBe(true);
  });

  it("on Thursday the queue asks to confirm Friday's meetings too", async () => {
    const { leadId } = await newLead("+972500000206");
    const thu = new Date(2030, 4, 2, 9, 0); // Thursday 2.5.2030
    const fri = new Date(2030, 4, 3, 10, 0);
    expect(thu.getDay()).toBe(4);
    const { result: m } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start: fri, place: "משרד, פתח תקווה", direct: true }));
    const q = await crm.buildQueue(by.id, thu);
    expect(q.find((x) => x.meetingId === m.id)?.why).toContain("מחר");
  });

  it("a lead that comes back after its agent left goes to someone active, and automatic handing out is even", async () => {
    const role = await prisma.role.findFirstOrThrow({ where: { key: "agent" } });
    const gone = await prisma.user.create({ data: { id: "u-gone", name: "סוכן שעזב", email: "gone@users.meitar.invalid", roleId: role.id, active: false } });
    const second = await prisma.user.create({ data: { id: "u-second", name: "סוכנת שנייה", email: "second@users.meitar.invalid", roleId: role.id, autoAssign: true } });
    const { leadId } = await newLead("+972500000207");
    await prisma.lead.update({ where: { id: leadId }, data: { ownerId: gone.id } });
    await undo.withUndo(by.id, "lost", (tx, rec) => crm.logLost(tx, rec, leadId, by, "אין עניין", false));
    await newLead("+972500000207");
    const back = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
    expect(back.status).toBe("new");
    expect([by.id, second.id]).toContain(back.ownerId);
    const picks = await prisma.$transaction(async (tx) => {
      const pick = await crm.autoOwnerPicker(tx);
      return Array.from({ length: 20 }, () => pick());
    });
    const n = (id: string) => picks.filter((p) => p === id).length;
    expect(Math.abs(n(by.id) - n(second.id))).toBeLessThanOrEqual(Math.abs((await prisma.lead.count({ where: { ownerId: by.id } })) - (await prisma.lead.count({ where: { ownerId: second.id } }))) + 20);
    expect(n(second.id)).toBeGreaterThan(0);
  });

  it("performance counts what each rep received, called, booked and held, and where the leads stand", async () => {
    const perf = await import("@/lib/crm/performance");
    const SRC = "בדיקת ביצועים";
    const lead = async (phone: string) =>
      (await undo.withUndo(by.id, "test", (tx, rec) => crm.createOrMergeLead(tx, rec, { name: "ליד ביצועים", phone, source: SRC, owner: by.id }, null))).result.leadId;
    const a = await lead("+972500000301"); // called, no answer
    const b = await lead("+972500000302"); // booked on the call, and held
    const c = await lead("+972500000303"); // booked, then cancelled
    await lead("+972500000304"); // nobody touched it yet
    const e = await lead("+972500000305"); // wrong number
    await undo.withUndo(by.id, "noans", (tx, rec) => crm.logNoAnswer(tx, rec, a, by));
    const past = new Date(Date.now() - 60_000);
    const { result: mb } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, b, by, { start: past, place: "זום", direct: false }));
    await undo.withUndo(by.id, "held", (tx, rec) => crm.setMeetingStatus(tx, rec, mb.id, "held", by));
    const { result: mc } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, c, by, { start: past, place: "זום", direct: false }));
    await undo.withUndo(by.id, "cancel", (tx, rec) => crm.setMeetingStatus(tx, rec, mc.id, "cancel", by));
    await undo.withUndo(by.id, "lost", (tx, rec) => crm.logLost(tx, rec, e, by, "מספר לא תקין", true));

    const today = new Date();
    const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const r = await perf.performance(perf.periodOf({ p: "custom", from: day, to: day }), { projectId: null, source: SRC, repId: null });
    expect(r.tiles.leads).toBe(5);
    expect(r.mix).toMatchObject({ untreated: 1, unreached: 1, junk: 1, relevant: 2, met: 2, held: 1 });
    // relevant out of those we could judge: 2 relevant, 1 wrong number
    expect(r.tiles.relevantPct).toBe(67);
    expect(r.tiles).toMatchObject({ set: 2, held: 1, canceled: 1, showUpPct: 50 });
    expect(r.funnel).toEqual([5, 2, 2, 1, 0]);
    const me = r.reps.find((x) => x.id === by.id);
    expect(me).toMatchObject({ received: 5, untouched: 1, set: 2, held: 1, canceled: 1, showUpPct: 50 });
    // three answered calls (two bookings and the wrong number) and one without an answer
    expect(me?.calls).toBe(4);
    expect(me?.answered).toBe(3);
    expect(r.sources).toHaveLength(1);
    expect(r.sources[0]).toMatchObject({ key: SRC, leads: 5, won: 0, topReason: "מספר לא תקין" });
  });

  it("a no-show sends the lead back to ״לתאם מחדש״ with a task, like a cancelled meeting", async () => {
    const { leadId } = await newLead("+972500000401");
    const start = new Date(Date.now() - 3600_000);
    const { result: m } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start, place: "משרד, פתח תקווה", direct: true }));
    const msg = (await undo.withUndo(by.id, "noshow", (tx, rec) => crm.setMeetingStatus(tx, rec, m.id, "noshow", by))).result;
    expect(msg).toContain("אי-הגעה");
    expect((await prisma.meeting.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("noshow");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).status).toBe("resched");
    expect(await prisma.task.count({ where: { leadId, auto: "resched", done: false } })).toBe(1);
  });

  it("booking a meeting with someone else moves the client to them; the booker stays as the one who set it", async () => {
    const role = await prisma.role.findFirstOrThrow({ where: { key: "agent" } });
    const closer = await prisma.user.create({ data: { id: "u-closer", name: "דרור בדיקה", email: "closer@users.meitar.invalid", roleId: role.id } });
    const { leadId } = await newLead("+972500000402");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).ownerId).not.toBe(closer.id);
    const start = new Date(Date.now() + 86400_000);
    const { result: m } = await undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, leadId, by, { start, place: "משרד, פתח תקווה", direct: true, hostId: closer.id }));
    expect(m.setById).toBe(by.id);
    expect(m.hostId).toBe(closer.id);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).ownerId).toBe(closer.id);
    expect(await prisma.leadAssignment.count({ where: { leadId, userId: closer.id } })).toBe(1);
  });

  it("a task can be in progress or cancelled; cancelled closes it without counting as done", async () => {
    const { leadId } = await newLead("+972500000501");
    const { result: t } = await undo.withUndo(by.id, "task", (tx, rec) => crm.addTask(tx, rec, { leadId, userId: by.id, title: "לשלוח הצעת מחיר", dueAt: new Date(Date.now() + 3600_000), createdById: by.id }));
    const { taskState } = await import("@/lib/crm/constants");
    await undo.withUndo(by.id, "progress", (tx, rec) => crm.setTaskState(tx, rec, t.id, "progress", by));
    let row = await prisma.task.findUniqueOrThrow({ where: { id: t.id } });
    expect(taskState(row)).toBe("progress");
    expect(row.done).toBe(false);
    await undo.withUndo(by.id, "cancel", (tx, rec) => crm.setTaskState(tx, rec, t.id, "cancel", by));
    row = await prisma.task.findUniqueOrThrow({ where: { id: t.id } });
    expect(taskState(row)).toBe("cancel");
    expect(row.done && row.voided).toBe(true);
    await undo.withUndo(by.id, "open", (tx, rec) => crm.setTaskState(tx, rec, t.id, "open", by));
    row = await prisma.task.findUniqueOrThrow({ where: { id: t.id } });
    expect(taskState(row)).toBe("open");
    await undo.withUndo(by.id, "done", (tx, rec) => crm.setTaskState(tx, rec, t.id, "done", by));
    expect(taskState(await prisma.task.findUniqueOrThrow({ where: { id: t.id } }))).toBe("done");
  });

  it("a phone reminder goes out once per due task, only to people who turned reminders on", async () => {
    const push = await import("@/lib/push");
    const now = new Date();
    const mk = (title: string, userId: string, minutesAgo: number, auto: string | null = null) =>
      prisma.task.create({ data: { userId, title, dueAt: new Date(now.getTime() - minutesAgo * 60_000), auto } });
    const due = await mk("לחזור ללקוח", by.id, 5);
    const retry = await mk("לנסות שוב", by.id, 5, "retry");
    const old = await mk("ישנה", by.id, 300);
    const role = await prisma.role.findFirstOrThrow({ where: { key: "agent" } });
    const other = await prisma.user.create({ data: { id: "u-nopush", name: "בלי התראות", email: "nopush@users.meitar.invalid", roleId: role.id } });
    const theirs = await mk("של מישהו אחר", other.id, 5);
    // nobody has reminders on yet: nothing is claimed
    expect((await push.claimDueTasks(now)).length).toBe(0);
    await prisma.pushSubscription.create({ data: { userId: by.id, endpoint: "https://fcm.googleapis.com/fcm/send/test-" + Date.now(), p256dh: "x".repeat(20), auth: "y".repeat(8) } });
    const first = (await push.claimDueTasks(now)).map((t) => t.id);
    expect(first).toContain(due.id);
    expect(first).not.toContain(retry.id);
    expect(first).not.toContain(old.id);
    expect(first).not.toContain(theirs.id);
    // the second minute: already reminded
    expect((await push.claimDueTasks(now)).map((t) => t.id)).not.toContain(due.id);
    expect(push.isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(push.isPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(push.isPushEndpoint("https://evil.example.com/abc")).toBe(false);
    expect(push.isPushEndpoint("http://fcm.googleapis.com/x")).toBe(false);
  });

  it("a new task on a client takes the place of the old one, moves ״מתי לחזור״, and the old one no longer reminds", async () => {
    const push = await import("@/lib/push");
    const { leadId } = await newLead("+972500000777");
    await undo.withUndo(by.id, "x", async (tx, rec) => {
      await crm.assignLead(tx, rec, leadId, by.id, by);
      await crm.setLeadStatus(tx, rec, leadId, "process", by.id);
    });
    const now = new Date();
    // an old task that fell due a few minutes ago
    const old = await prisma.task.create({ data: { leadId, userId: by.id, title: "לחזור היום", dueAt: new Date(now.getTime() - 5 * 60_000), createdAt: new Date(now.getTime() - 86_400_000) } });
    const nextWeek = new Date(now.getTime() + 7 * 86_400_000);
    const { result: t, undoId } = await undo.withUndo(by.id, "הוספת משימה", (tx, rec) => crm.addLeadTask(tx, rec, { leadId, userId: by.id, title: "לחזור בשבוע הבא", dueAt: nextWeek, createdById: by.id }));
    const open = await prisma.task.findMany({ where: { leadId, done: false } });
    expect(open.map((x) => x.id)).toEqual([t.id]);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: old.id } })).voided).toBe(true);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).nextAt?.getTime()).toBe(nextWeek.getTime());
    const line = await prisma.activity.findFirstOrThrow({ where: { leadId, kind: "task" }, orderBy: { createdAt: "desc" } });
    expect([line.text, line.auto]).toEqual(["משימה חדשה: לחזור בשבוע הבא", "במקום ״לחזור היום״"]);
    // undo brings the old one back, and then the old one, due now, waits for the newer one: no phone reminder
    expect((await undo.undo(by.id, undoId!)).ok).toBe(true);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: old.id } })).done).toBe(false);
    await prisma.task.create({ data: { leadId, userId: by.id, title: "חדשה יותר", dueAt: nextWeek } });
    expect((await push.claimDueTasks(now)).map((x) => x.id)).not.toContain(old.id);
  });

  it("a supplier's personal link: the key in the address, a lead by GET or POST, and a check that saves nothing", async () => {
    const route = await import("@/app/api/v1/leads/route");
    const { generateApiKey } = await import("@/lib/intake");
    const g = generateApiKey();
    await prisma.apiKey.create({ data: { name: "ספק בדיקה", prefix: g.prefix, hash: g.hash, source: "ספק בדיקה" } });
    const link = `http://localhost/api/v1/leads?key=${g.key}`;
    const before = await prisma.lead.count();
    // the link alone, as when opened in a browser or previewed in WhatsApp: it works, and nothing is saved
    const check = await route.GET(new Request(link));
    expect(check.status).toBe(200);
    expect((await check.json()).check).toBe(true);
    expect((await route.HEAD()).status).toBe(204);
    expect(await prisma.lead.count()).toBe(before);
    expect((await prisma.apiKey.findUniqueOrThrow({ where: { prefix: g.prefix } })).lastUsedAt).toBeNull();
    // a lead in the address
    const byGet = await route.GET(new Request(`${link}&name=${encodeURIComponent("דנה כהן")}&phone=050-000-0901`));
    expect(byGet.status).toBe(201);
    const got = await prisma.lead.findFirstOrThrow({ where: { phone: "+972500000901" }, include: { inquiries: true } });
    expect(got.name).toBe("דנה כהן");
    expect(got.source).toBe("ספק בדיקה");
    // the key is not kept with what was sent
    expect(JSON.stringify(got.inquiries[0]?.payload ?? {})).not.toContain(g.key);
    // a post with the key in the address and the lead in the body
    const byPost = await route.POST(new Request(link, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "רון לוי", phone: "0500000902" }) }));
    expect(byPost.status).toBe(201);
    // a post with nothing in the body and the fields in the address
    const empty = await route.POST(new Request(`${link}&phone=0500000903`, { method: "POST" }));
    expect(empty.status).toBe(201);
    // the same phone again: added to the client that exists
    expect((await route.GET(new Request(`${link}&phone=0500000901`))).status).toBe(200);
    // a wrong key, or none
    expect((await route.GET(new Request(`http://localhost/api/v1/leads?key=${g.key.slice(0, -2)}xx&phone=0500000904`))).status).toBe(401);
    expect((await route.GET(new Request("http://localhost/api/v1/leads?phone=0500000904"))).status).toBe(401);
    expect(await prisma.lead.count({ where: { phone: "+972500000904" } })).toBe(0);
  });

  it("only the person who made a change can undo it", async () => {
    const { leadId } = await newLead("+972500000105");
    const { undoId } = await undo.withUndo(by.id, "note", (tx, rec) => crm.addActivity(tx, rec, leadId, { kind: "note", text: "x" }));
    expect((await undo.undo("someone-else", undoId as string)).ok).toBe(false);
  });

  it("a supplier who sent leads to Fireberry changes only the address: the source number gets its name, before or after", async () => {
    const route = await import("@/app/api/v1/leads/route");
    const codes = await import("@/lib/sourceCodes");
    const { generateApiKey } = await import("@/lib/intake");
    const g = generateApiKey();
    await prisma.apiKey.create({ data: { name: "דבוש", prefix: g.prefix, hash: g.hash, source: "דבוש" } });
    const project = await prisma.project.create({ data: { name: `מטרו רעננה ${Date.now() % 1_000_000}`, fullName: "מטרו רעננה", place: "" } });
    // exactly what the supplier sent to Fireberry (webtoaccount.aspx), as a form
    const send = (phone: string, code: string) =>
      route.POST(
        new Request(`http://localhost/api/v1/leads?key=${g.key}`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ uid: "BC4E2C45-26D7-465A-A8CA-076757A95783", statuscode: "9", originatingleadcode: code, telephone1: phone, accountname: "בדיקה מספק" }).toString(),
        }),
      );
    // a number nobody named yet: the lead still comes in, marked with the number
    expect((await send("972500000961", "138")).status).toBe(201);
    const first = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972500000961" } });
    expect(first.name).toBe("בדיקה מספק");
    expect(first.source).toBe("דבוש (קוד 138)");
    expect((await prisma.sourceCode.findUniqueOrThrow({ where: { code: "138" } })).seen).toBe(1);
    // the manager names it: the lead that came takes the name and the project
    expect(await codes.nameSourceCode("138", "מטרו רעננה - דבוש", project.id)).toBe(1);
    const renamed = await prisma.lead.findUniqueOrThrow({ where: { id: first.id }, include: { inquiries: true } });
    expect(renamed.source).toBe("מטרו רעננה - דבוש");
    expect(renamed.projectId).toBe(project.id);
    expect(renamed.inquiries[0].source).toBe("מטרו רעננה - דבוש");
    // the next lead with that number comes in named
    expect((await send("972500000962", "138")).status).toBe(201);
    const next = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972500000962" } });
    expect(next.source).toBe("מטרו רעננה - דבוש");
    expect(next.projectId).toBe(project.id);
  });

  it("Facebook Lead Ads: a lead from the webhook comes in once, a supplier's page keeps its source, and a form's leads can be pulled", async () => {
    process.env.BETTER_AUTH_SECRET ||= "test-secret-for-meta-0123456789";
    process.env.META_APP_ID = "1234";
    process.env.META_APP_SECRET = "app-secret";
    const meta = await import("@/lib/meta");
    const leads = await import("@/lib/metaLeads");
    const webhook = await import("@/app/api/meta/webhook/route");
    const t = Date.now() % 1_000_000;
    const project = await prisma.project.create({ data: { name: `חדרה מטא ${t}`, fullName: "חדרה", place: "" } });
    const supplierProject = await prisma.project.create({ data: { name: `אתונה מטא ${t}`, fullName: "אתונה", place: "" } });
    await prisma.metaPage.create({ data: { id: "111", name: "מיתר", token: meta.sealToken("PAGE-TOKEN-1") } });
    await prisma.metaPage.create({ data: { id: "222", name: "עמוד של ספק", token: meta.sealToken("PAGE-TOKEN-2"), supplier: "צביקה", source: "צביקה - פייסבוק", projectId: supplierProject.id } });
    const answers = (phone: string, name: string) => [
      { name: "full_name", values: [name] },
      { name: "phone_number", values: [phone] },
    ];
    const graph: Record<string, unknown> = {
      "9001": { id: "9001", form_id: "555", created_time: "2026-11-24T08:00:00+0000", field_data: answers("+972500000951", "דנה מפייסבוק"), campaign_name: "חדרה סתיו", platform: "fb" },
      "9002": { id: "9002", form_id: "666", created_time: "2026-11-24T08:05:00+0000", field_data: answers("+972500000952", "רון מספק"), platform: "fb" },
      "555": { name: "טופס חדרה" },
      "666": { name: "טופס הספק" },
      "111/leadgen_forms": { data: [{ id: "555", name: "טופס חדרה" }] },
      "555/leads": {
        data: [
          { id: "9001", form_id: "555", created_time: "2026-11-24T08:00:00+0000", field_data: answers("+972500000951", "דנה מפייסבוק"), platform: "fb" },
          { id: "9003", form_id: "555", created_time: "2026-11-24T09:00:00+0000", field_data: answers("+972500000953", "נועה מאינסטגרם"), platform: "ig" },
        ],
      },
    };
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      // every call is signed with the page token's proof
      if (!url.searchParams.get("appsecret_proof")) return new Response(JSON.stringify({ error: { message: "no proof" } }), { status: 400 });
      const key = url.pathname.replace(/^\/v\d+\.\d+\//, "");
      const body = graph[key];
      return body ? new Response(JSON.stringify(body)) : new Response(JSON.stringify({ error: { message: `unknown ${key}`, code: 100 } }), { status: 400 });
    });
    const deliver = async (pageId: string, leadgenId: string, secret = "app-secret") => {
      const raw = JSON.stringify({ object: "page", entry: [{ id: pageId, time: 1, changes: [{ field: "leadgen", value: { leadgen_id: leadgenId, page_id: pageId, form_id: "555", created_time: 1 } }] }] });
      const sig = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
      return webhook.POST(new Request("http://localhost/api/meta/webhook", { method: "POST", body: raw, headers: { "x-hub-signature-256": sig } }));
    };
    try {
      // Meta checks the address with the verify word
      const check = await webhook.GET(new Request(`http://localhost/api/meta/webhook?hub.mode=subscribe&hub.verify_token=${meta.metaVerifyToken()}&hub.challenge=abc`));
      expect(await check.text()).toBe("abc");
      expect((await webhook.GET(new Request("http://localhost/api/meta/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc"))).status).toBe(403);
      // a delivery signed with another secret is turned away
      expect((await deliver("111", "9001", "not-the-secret")).status).toBe(401);
      // a lead from our page: in, with Facebook as the source and the campaign
      expect((await deliver("111", "9001")).status).toBe(200);
      const dana = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972500000951" }, include: { inquiries: true } });
      expect(dana.name).toBe("דנה מפייסבוק");
      expect(dana.source).toBe("פייסבוק");
      expect(dana.inquiries[0].campaign).toBe("חדרה סתיו");
      expect(dana.inquiries[0].page).toBe("טופס חדרה");
      expect((await prisma.metaForm.findUniqueOrThrow({ where: { id: "555" } })).name).toBe("טופס חדרה");
      // the same lead again (Meta retries, or the safety net): still one inquiry
      expect((await deliver("111", "9001")).status).toBe(200);
      expect(await prisma.inquiry.count({ where: { leadId: dana.id } })).toBe(1);
      // a supplier's page: the supplier's source and project
      expect((await deliver("222", "9002")).status).toBe(200);
      const ron = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972500000952" } });
      expect(ron.source).toBe("צביקה - פייסבוק");
      expect(ron.projectId).toBe(supplierProject.id);
      // a page that is not connected: nothing happens
      expect((await deliver("333", "9009")).status).toBe(200);
      // the form goes to a project, and pulling brings what the webhook missed (from Instagram), once
      await prisma.metaForm.update({ where: { id: "555" }, data: { projectId: project.id } });
      const page = await prisma.metaPage.findUniqueOrThrow({ where: { id: "111" } });
      const pulled = await leads.pullPage(meta.metaConfig()!, page, new Date(Date.now() - 86_400_000));
      expect(pulled).toEqual({ created: 1, merged: 0, forms: 1 });
      const noa = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972500000953" } });
      expect(noa.source).toBe("אינסטגרם");
      expect(noa.projectId).toBe(project.id);
      expect((await prisma.metaForm.findUniqueOrThrow({ where: { id: "555" } })).leads).toBe(2);
      expect(calls.some((c) => c.endsWith("/555/leads"))).toBe(true);

      // the clients who came from our own Facebook page move to the archive; the supplier's client stays
      const archive = await import("@/lib/archive");
      const preview = await archive.facebookPreview();
      expect(preview.leads).toBe(2);
      const moved = await archive.archiveFacebook(by);
      expect(moved.counts.leads).toBe(2);
      expect(await prisma.lead.count({ where: { phone: { in: ["+972500000951", "+972500000953"] } } })).toBe(0);
      expect(await prisma.lead.count({ where: { phone: "+972500000952" } })).toBe(1);
      expect((await prisma.archiveBatch.findUniqueOrThrow({ where: { id: moved.batchId } })).what).toBe("facebook");
      // they never come back: not from the webhook, not from pulling 90 days
      expect((await deliver("111", "9001")).status).toBe(200);
      const again = await leads.pullPage(meta.metaConfig()!, page, new Date(Date.now() - 90 * 86_400_000));
      expect(again.created).toBe(0);
      expect(await prisma.lead.count({ where: { phone: { in: ["+972500000951", "+972500000953"] } } })).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // last: it empties the working system
  it("the archive: everything moves with its history, the chosen projects stay empty, and nothing is lost", async () => {
    const archive = await import("@/lib/archive");
    const t = Date.now() % 1_000_000;
    const keep = await prisma.project.create({ data: { name: `חדרה ${t}`, fullName: "חדרה", place: "" } });
    const leave = await prisma.project.create({ data: { name: `אתונה ${t}`, fullName: "אתונה", place: "" } });
    const key = await prisma.apiKey.create({ data: { name: "ספק", prefix: `ar${t}`, hash: "x".repeat(64), source: "ספק", projectId: leave.id } });
    const { leadId } = await newLead("+972500000801");
    await prisma.lead.update({ where: { id: leadId }, data: { projectId: keep.id } });
    await undo.withUndo(by.id, "note", (tx, rec) => crm.addActivity(tx, rec, leadId, { kind: "note", text: "הערה לארכיון" }));
    await prisma.meeting.create({ data: { leadId, startAt: new Date(), place: "משרד", projectId: leave.id, setById: by.id } });
    await prisma.task.create({ data: { leadId, userId: by.id, title: "לחזור", dueAt: new Date() } });
    await prisma.meeting.create({ data: { clientName: "מפיירברי", startAt: new Date(), place: "משרד", repName: "נציג" } });
    await prisma.task.create({ data: { userId: by.id, title: "משימה בלי לקוח", dueAt: new Date() } });
    const before = { leads: await prisma.lead.count(), meetings: await prisma.meeting.count(), tasks: await prisma.task.count(), projects: await prisma.project.count() };

    // the preview counts what would move
    const preview = await archive.archivePreview([keep.id]);
    expect(preview).toEqual({ leads: before.leads, meetings: before.meetings, tasks: before.tasks, projects: before.projects - 1 });

    const r = await archive.archiveAll(by, [keep.id]);
    expect(r.counts).toEqual(preview);
    expect(r.kept).toEqual([keep.name]);
    // the working system is clean, and the kept project is still there
    expect(await prisma.lead.count()).toBe(0);
    expect(await prisma.meeting.count()).toBe(0);
    expect(await prisma.task.count()).toBe(0);
    expect(await prisma.activity.count()).toBe(0);
    expect((await prisma.project.findMany()).map((p) => p.id)).toEqual([keep.id]);
    expect((await prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).projectId).toBeNull();
    // every record is in the archive, a client with its whole story
    const records = await prisma.archiveRecord.findMany({ where: { batchId: r.batchId } });
    expect(records.filter((x) => x.kind === "lead").length).toBe(before.leads);
    const client = records.find((x) => x.originalId === leadId)!;
    expect(client.project).toBe(keep.name);
    const data = client.data as { activities: { text: string }[]; meetings: { project: string }[]; tasks: { title: string }[] };
    expect(data.activities.some((a) => a.text === "הערה לארכיון")).toBe(true);
    expect(data.meetings[0].project).toBe(leave.name);
    expect(data.tasks[0].title).toBe("לחזור");
    expect(records.some((x) => x.kind === "meeting" && x.name === "מפיירברי" && x.owner === "נציג")).toBe(true);
    expect(records.some((x) => x.kind === "task" && x.name === "משימה בלי לקוח")).toBe(true);
    expect(records.some((x) => x.kind === "project" && x.name === leave.name)).toBe(true);
    // every meeting and task is found on its own too, the client's ones pointing back to the client
    expect(records.filter((x) => x.kind === "meeting").length).toBe(before.meetings);
    expect(records.filter((x) => x.kind === "task").length).toBe(before.tasks);
    const clientTask = records.find((x) => x.kind === "task" && x.name === "לחזור")!;
    expect((clientTask.data as { clientId: string }).clientId).toBe(leadId);
    // the same client comes back: a new client, and the archive still knows the old one
    expect((await archive.archivedClient("+972500000801"))?.id).toBe(client.id);
    expect((await newLead("+972500000801")).duplicate).toBe(false);
  });

  it("saved views: who sees which, who may change them, and the clients each one shows", async () => {
    const sv = await import("@/lib/savedViews");
    const { leadsQuery } = await import("@/lib/crm/leadViews");
    type Me = import("@/lib/session").CurrentUser;
    const role = await prisma.role.findFirstOrThrow();
    const person = async (id: string, name: string, permissions: string[]): Promise<Me> => {
      await prisma.user.create({ data: { id, name, email: `${id}@users.meitar.invalid`, roleId: role.id } });
      return { id, name, firstName: name, phone: null, email: `${id}@users.meitar.invalid`, roleId: role.id, roleName: "", roleKey: null, permissions } as Me;
    };
    const boss = await person("u-sv-boss", "מנהלת", ["leads.view_all", "leads.assign"]);
    const dana = await person("u-sv-dana", "דנה", ["leads.view_all"]);
    const yoni = await person("u-sv-yoni", "יוני", ["leads.view_all"]);
    for (const [i, owner, status] of [
      [1, dana.id, "new"],
      [2, dana.id, "new"],
      [3, dana.id, "process"],
      [4, yoni.id, "new"],
    ] as const)
      await prisma.lead.create({ data: { name: "לקוח תצוגה", phone: `+97250000097${i}`, source: "בדיקת תצוגות", ownerId: owner, status } });
    const shown = (u: Me, params: unknown) => prisma.lead.count({ where: { AND: [leadsQuery(u, sv.cleanParams(params)).where, { source: "בדיקת תצוגות" }] } });

    // an agent's own view, saved on "הלקוחות שלי": kept on that agent, the built-in view left out
    const danaParams = sv.ownedParams(sv.cleanParams({ view: "mine", status: "new", junk: "x", sort: "next" }), dana.id);
    expect(danaParams).toEqual({ status: "new", sort: "next", owner: dana.id });
    const danaView = await prisma.savedView.create({ data: { name: "החדשים שלי", createdById: dana.id, params: danaParams } });
    // made by the manager: for Yoni, for the team, and for herself
    const forYoni = await prisma.savedView.create({ data: { name: "חדשים ליוני", shareWith: "user", createdById: boss.id, forUserId: yoni.id, params: sv.ownedParams({ status: "new" }, yoni.id) } });
    const team = await prisma.savedView.create({ data: { name: "בטיפול", shareWith: "team", createdById: boss.id, params: { status: "process" } } });
    const bossOwn = await prisma.savedView.create({ data: { name: "של המנהלת", createdById: boss.id, params: { view: "all" } } });

    const ids = (vs: { id: string }[]) => vs.map((v) => v.id).sort();
    const d = await sv.visibleViews(dana);
    expect(ids(d.mine)).toEqual([danaView.id]);
    expect(ids(d.team)).toEqual([team.id]);
    expect(d.people).toEqual([]);
    const y = await sv.visibleViews(yoni);
    expect(ids(y.mine)).toEqual([forYoni.id]);
    expect(y.mine[0].from).toBe("מנהלת");
    const b = await sv.visibleViews(boss);
    expect(ids(b.mine)).toEqual([bossOwn.id]);
    expect(ids(b.team)).toEqual([team.id]);
    expect(b.people.map((p) => [p.name, ids(p.views)])).toEqual([
      ["דנה", [danaView.id]],
      ["יוני", [forYoni.id]],
    ]);

    // nobody opens a view they may not see
    expect(await sv.findVisibleView(dana, bossOwn.id)).toBeNull();
    expect(await sv.findVisibleView(dana, forYoni.id)).toBeNull();
    expect((await sv.findVisibleView(dana, team.id))?.id).toBe(team.id);
    expect((await sv.findVisibleView(boss, danaView.id))?.id).toBe(danaView.id);
    // an agent changes only their own; a manager changes any
    expect(sv.canEditView(danaView, dana)).toBe(true);
    expect(sv.canEditView(team, dana)).toBe(false);
    expect(sv.canEditView(forYoni, yoni)).toBe(false);
    expect(sv.canEditView(danaView, boss)).toBe(true);

    // each view shows the clients it is about, for whoever opens it
    expect(await shown(dana, danaView.params)).toBe(2);
    expect(await shown(boss, danaView.params)).toBe(2);
    expect(await shown(yoni, forYoni.params)).toBe(1);
    expect(await shown(boss, forYoni.params)).toBe(1);
    expect(await shown(dana, team.params)).toBe(1);
    expect(await shown(yoni, team.params)).toBe(0);
    expect(await shown(boss, team.params)).toBe(1);
    // an agent cannot widen a view to someone else's clients through the address
    expect(await shown(dana, { owner: yoni.id })).toBe(3);

    // the same filters are the same view, whatever the address says about the client manager or the built-in view
    expect(sv.sameParams({ view: "mine", status: "new", sort: "next" }, danaParams, false)).toBe(true);
    expect(sv.sameParams({ status: "process" }, danaParams, false)).toBe(false);
    expect(sv.sameParams({ status: "new", sort: "next" }, danaParams, true)).toBe(false);
    expect(sv.viewHref(danaView)).toBe(`/leads?sv=${danaView.id}&status=new&owner=${dana.id}&sort=next`);
  });

  it("bulk changes: every chosen client changes, with a line in its history, and one undo brings them all back", async () => {
    const bulk = await import("@/lib/crm/bulk");
    type Me = import("@/lib/session").CurrentUser;
    const role = await prisma.role.findFirstOrThrow();
    const me = { id: by.id, name: by.name, firstName: "סוכנת", phone: null, email: "t@users.meitar.invalid", roleId: role.id, roleName: "", roleKey: null, permissions: ["leads.view_all", "leads.edit", "leads.assign", "leads.bulk"] } as Me;
    const proj = await prisma.project.create({ data: { name: "פרויקט לכמה", fullName: "פרויקט לכמה", place: "" } });
    const ids: string[] = [];
    for (const i of [1, 2, 3]) ids.push((await newLead(`+97250000094${i}`)).leadId);
    // one client added by hand has no inquiry to keep a campaign on
    await prisma.inquiry.deleteMany({ where: { leadId: ids[2] } });
    const future = await prisma.meeting.create({ data: { leadId: ids[0], startAt: new Date(Date.now() + 5 * 86400_000), place: "", status: "set", setById: by.id } });
    const run = (op: import("@/lib/crm/bulk").BulkOp) => undo.withUndo(by.id, "bulk", (tx, rec) => bulk.applyBulk(tx, rec, ids, op, by));
    const leads = () => prisma.lead.findMany({ where: { id: { in: ids } }, orderBy: { phone: "asc" } });

    // not relevant, with a reason: the coming meeting is cancelled
    const lost = await run({ kind: "status", status: "lost", reason: "לא מעוניין" });
    expect((await leads()).map((l) => [l.status, l.lostReason])).toEqual(ids.map(() => ["lost", "לא מעוניין"]));
    expect((await prisma.meeting.findUniqueOrThrow({ where: { id: future.id } })).status).toBe("cancel");
    expect(await prisma.activity.count({ where: { leadId: { in: ids }, text: { contains: "ל״לא רלוונטי״. סיבה: לא מעוניין" } } })).toBe(3);
    // one undo brings every client back, the meeting too
    expect((await undo.undo(by.id, lost.undoId!)).ok).toBe(true);
    expect((await leads()).map((l) => l.status)).toEqual(["new", "new", "new"]);
    expect((await prisma.meeting.findUniqueOrThrow({ where: { id: future.id } })).status).toBe("set");

    await run({ kind: "project", projectId: proj.id });
    expect((await leads()).every((l) => l.projectId === proj.id)).toBe(true);
    expect(await prisma.activity.count({ where: { leadId: { in: ids }, text: "הפרויקט שונה ל״פרויקט לכמה״" } })).toBe(3);
    await run({ kind: "source", source: "גוגל" });
    await run({ kind: "consent", consent: true });
    const at = new Date(2027, 0, 5, 9, 30);
    await run({ kind: "next", at });
    await run({ kind: "note", text: "הערה לכולם" });
    for (const l of await leads()) expect([l.source, l.consent, l.nextAt?.getTime()]).toEqual(["גוגל", true, at.getTime()]);
    expect(await prisma.activity.count({ where: { leadId: { in: ids }, kind: "note", text: "הערה לכולם" } })).toBe(3);
    // the campaign: on every inquiry, and a client without one gets one
    const camp = await run({ kind: "campaign", campaign: "חורף 2027" });
    expect(await prisma.inquiry.count({ where: { leadId: { in: ids }, campaign: "חורף 2027" } })).toBe(3);
    expect(await prisma.lead.count({ where: { id: { in: ids }, inquiries: { some: { campaign: "חורף 2027" } } } })).toBe(3);
    expect((await undo.undo(by.id, camp.undoId!)).ok).toBe(true);
    expect(await prisma.inquiry.count({ where: { leadId: { in: ids }, campaign: "חורף 2027" } })).toBe(0);
    expect(await prisma.inquiry.count({ where: { leadId: ids[2] } })).toBe(0);
    // the same change again changes nothing and adds no history
    const before = await prisma.activity.count({ where: { leadId: { in: ids } } });
    await run({ kind: "source", source: "גוגל" });
    expect(await prisma.activity.count({ where: { leadId: { in: ids } } })).toBe(before);

    // which clients a change reaches: the chosen ones, or the whole filter, never beyond what the person may see
    expect((await bulk.bulkLeadIds(me, { ids: [...ids, "no-such-client"] }))?.sort()).toEqual([...ids].sort());
    expect((await bulk.bulkLeadIds(me, { filter: { view: "all", project: proj.id } }))?.sort()).toEqual([...ids].sort());
    const other = await prisma.user.create({ data: { id: "u-bulk-other", name: "סוכן אחר", email: "o@users.meitar.invalid", roleId: role.id } });
    const agent = { ...me, id: other.id, permissions: ["leads.edit"] } as Me;
    expect(await bulk.bulkLeadIds(agent, { ids })).toEqual([]);
    expect(await bulk.bulkLeadIds(agent, { filter: { view: "all", project: proj.id } })).toEqual([]);
  });

  it("the ready templates drop the ״כבר לא רלוונטי״ answer, also from ones already kept", async () => {
    const { freshLinks, READY } = await import("@/lib/whatsapp/ready");
    expect(JSON.stringify(READY.na1.buttons)).not.toContain("lost");
    const old = [{ kind: "reply", text: "אפשר להתקשר עכשיו", act: "call" }, { kind: "reply", text: "כבר לא רלוונטי", act: "lost" }, { kind: "optout", text: "הסרה" }];
    expect(freshLinks(old)).toEqual([old[0], old[2]]);
    expect(freshLinks([old[0]])).toBeNull();
    // a kept draft of the old "לסגור את הפנייה?" takes the new words, title and buttons
    delete process.env.WHATSAPP_FAKE;
    const role = await prisma.role.findFirstOrThrow();
    await prisma.user.create({ data: { id: "u-ready", name: "מנהל", email: "u-ready@users.meitar.invalid", roleId: role.id } });
    const lib = await import("@/lib/whatsapp/library");
    const t = await prisma.waTemplate.create({
      data: { name: "old_na3", title: "לסגור את הפנייה?", category: "UTILITY", body: "היי {לקוח}, לא הצלחנו לתפוס אותך. לסגור את הפנייה שלך על {פרויקט}, או שנחזור אליך בזמן שנוח לך?", buttons: [{ kind: "reply", text: "תחזרו אליי", act: "call" }, { kind: "reply", text: "אפשר לסגור", act: "lost" }], createdById: "u-ready" },
    });
    const r = await lib.addReadyTemplates({ id: "u-ready", name: "מנהל" }, ["na3"]);
    expect(r.ids.na3).toBe(t.id);
    const now3 = await prisma.waTemplate.findUniqueOrThrow({ where: { id: t.id } });
    expect(now3.title).toBe(READY.na3.title);
    expect(now3.body).not.toContain("לסגור");
    expect(JSON.stringify(now3.buttons)).not.toContain("lost");
  });

  it("a template sent by hand is in the sender's name, also where it signs with the client's manager", async () => {
    process.env.WHATSAPP_FAKE = "1";
    const chat = await import("@/lib/whatsapp/chat");
    const role = await prisma.role.findFirstOrThrow();
    await prisma.user.create({ data: { id: "u-own", name: "אורנה לוי", email: "u-own@users.meitar.invalid", roleId: role.id } });
    const lead = await prisma.lead.create({ data: { name: "דנה כהן", phone: "0521112233", source: "בדיקה", ownerId: "u-own" } });
    const t = await prisma.waTemplate.create({ data: { name: "na_by_hand", title: "ניסינו", category: "UTILITY", status: "APPROVED", body: "היי {לקוח}, כאן {מנהל הלקוח} מקבוצת מיתר" } });
    const c = await chat.chatFor(lead.phone, lead.id);
    await chat.sendChatTemplate({ id: "u-own", name: "אבי אבוטבול" }, c.id, t.id);
    const m = await prisma.waMessage.findFirstOrThrow({ where: { chatId: c.id }, orderBy: { createdAt: "desc" } });
    expect(m.text).toBe("היי דנה, כאן אבי מקבוצת מיתר");
  });

  it("archive access: a person sees only archived clients created from the chosen day, to read", async () => {
    const acc = await import("@/lib/archiveAccess");
    const { archiveQuery, archivePageIds } = await import("@/app/(app)/archive/query");
    type Me = import("@/lib/session").CurrentUser;
    const role = await prisma.role.findFirstOrThrow();
    await prisma.user.create({ data: { id: "u-arch", name: "אורנה", email: "u-arch@users.meitar.invalid", roleId: role.id } });
    const orna = { id: "u-arch", name: "אורנה", firstName: "אורנה", phone: null, email: "", roleId: role.id, roleName: "", roleKey: null, permissions: ["leads.edit"] } as Me;
    const admin = { ...orna, id: "u-admin-x", permissions: ["archive.manage"] } as Me;
    expect(await acc.archiveScope(orna)).toBeNull();
    expect(await acc.archiveScope(admin)).toEqual({ full: true });
    const b = await prisma.archiveBatch.create({ data: { byName: "מנהל", kept: [], counts: {} } });
    await prisma.archiveRecord.createMany({
      data: [
        { batchId: b.id, kind: "lead", originalId: "a", name: "ישן", at: new Date("2026-09-30T10:00:00Z"), data: {} },
        { batchId: b.id, kind: "lead", originalId: "b", name: "חדש", at: new Date("2026-10-01T08:00:00Z"), data: {} },
        { batchId: b.id, kind: "meeting", originalId: "c", name: "פגישה", at: new Date("2026-11-01T08:00:00Z"), data: {} },
      ],
    });
    await acc.setArchiveAccess("u-arch", "2026-10-01");
    const scope = await acc.archiveScope(orna);
    expect(scope && !scope.full && scope.from.toISOString()).toBe("2026-09-30T22:00:00.000Z");
    const from = scope && !scope.full ? scope.from : undefined;
    // asking for meetings still gets clients only
    const { where, kind } = archiveQuery({ kind: "meeting" }, from);
    expect(kind).toBe("lead");
    // other tests leave archived records too: look at this batch
    expect((await prisma.archiveRecord.findMany({ where: { AND: [where, { batchId: b.id }] } })).map((r) => r.name)).toEqual(["חדש"]);
    const ids = await archivePageIds({ kind: "meeting", q: "חדש" }, 0, 50, from);
    expect((await prisma.archiveRecord.findMany({ where: { id: { in: ids }, batchId: b.id } })).map((r) => r.name)).toEqual(["חדש"]);
    expect(await archivePageIds({ q: "ישן" }, 0, 50, from).then((x) => prisma.archiveRecord.count({ where: { id: { in: x }, batchId: b.id } }))).toBe(0);
    expect(await acc.archiveAccessList()).toEqual([{ userId: "u-arch", name: "אורנה", from: "2026-10-01" }]);
    await acc.setArchiveAccess("u-arch", null);
    expect(await acc.archiveScope(orna)).toBeNull();
  });

  it("an archived client comes back as a regular client of whoever pressed, from the source ארכיון, and leaves the archive", async () => {
    const { restoreFromArchive } = await import("@/lib/archive");
    const role = await prisma.role.findFirstOrThrow();
    await prisma.user.create({ data: { id: "u-rest", name: "מחזירה", email: "u-rest@users.meitar.invalid", roleId: role.id } });
    const b = await prisma.archiveBatch.create({ data: { byName: "מנהל", kept: [], counts: {} } });
    const rec = await prisma.archiveRecord.create({
      data: {
        batchId: b.id, kind: "lead", originalId: "old1", name: "חוזר", phone: "+972521777001", at: new Date("2026-10-10T08:00:00Z"),
        data: { email: "x@y.z", consent: true, activities: [{ at: "2026-10-11T08:00:00.000Z", kind: "call", text: "שיחה ישנה", by: "מחזירה", auto: null }], meetings: [{ startAt: "2026-10-12T08:00:00.000Z", status: "held" }] },
      },
    });
    const r = await restoreFromArchive({ id: "u-rest", name: "מחזירה" }, rec.id);
    if (!("leadId" in r)) throw new Error("not restored");
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: r.leadId }, include: { activities: { orderBy: { createdAt: "asc" } }, assignments: true } });
    expect([lead.source, lead.ownerId, lead.status, lead.email, lead.consent]).toEqual(["ארכיון", "u-rest", "new", "x@y.z", true]);
    expect(lead.activities[0]).toMatchObject({ kind: "call", text: "שיחה ישנה", userId: "u-rest" });
    expect(lead.activities.some((x) => x.text.startsWith("פגישות מלפני הארכיון") && x.text.includes("התקיימה"))).toBe(true);
    expect(lead.assignments.map((x) => x.userId)).toEqual(["u-rest"]);
    expect(await prisma.archiveRecord.count({ where: { id: rec.id } })).toBe(0);
    // the same phone again: the client is already in the system
    const again = await prisma.archiveRecord.create({ data: { batchId: b.id, kind: "lead", originalId: "old2", name: "חוזר", phone: "+972521777001", at: new Date(), data: {} } });
    expect(await restoreFromArchive({ id: "u-rest", name: "מחזירה" }, again.id)).toEqual({ exists: r.leadId });
    expect(await prisma.archiveRecord.count({ where: { id: again.id } })).toBe(1);
  });

  it("the number's guard stops broadcasts when the quality drops, and a broadcast people push back on", async () => {
    const g = await import("@/lib/whatsapp/guard");
    const bc = await import("@/lib/whatsapp/broadcast");
    const role = await prisma.role.findFirstOrThrow();
    await prisma.user.create({ data: { id: "u-guard", name: "מנהל", email: "u-guard@users.meitar.invalid", roleId: role.id } });
    const phone = (v: object) => prisma.setting.upsert({ where: { key: "whatsapp.phone" }, create: { key: "whatsapp.phone", value: v }, update: { value: v } });
    const tpl = await prisma.waTemplate.create({ data: { name: "guard_t", title: "בדיקה", category: "MARKETING", status: "APPROVED", body: "שלום" } });
    const mk = (status: string) => prisma.broadcast.create({ data: { name: "דיוור", status, templateId: tpl.id, createdById: "u-guard", startedAt: status === "SENDING" ? new Date() : null } });

    await prisma.setting.deleteMany({ where: { key: g.GUARD_KEY } });
    // the first look at a green number, with an old warning: nothing stops
    await phone({ quality_rating: "GREEN", qualityEvent: "FLAGGED" });
    const a = await mk("SENDING");
    expect(await g.guardCheck()).toBeNull();
    expect((await prisma.broadcast.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("SENDING");

    // yellow: every running or scheduled broadcast stops, once
    const b = await mk("SCHEDULED");
    const draft = await mk("DRAFT");
    await phone({ quality_rating: "YELLOW", qualityEvent: "FLAGGED" });
    expect(await g.guardCheck()).toMatch(/בינונית/);
    for (const id of [a.id, b.id]) expect((await prisma.broadcast.findUniqueOrThrow({ where: { id } })).pausedWhy).toMatch(/^שומר המספר/);
    expect((await prisma.broadcast.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
    // a manager goes on by hand, and the same yellow doesn't stop it again
    await bc.resumeBroadcast(a.id);
    expect(await g.guardCheck()).toBeNull();
    expect((await prisma.broadcast.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("SENDING");
    // red: stops again, and can't go on until it recovers
    await phone({ quality_rating: "RED", qualityEvent: "FLAGGED" });
    expect(await g.guardCheck()).toMatch(/אדום/);
    await expect(bc.resumeBroadcast(a.id)).rejects.toThrow(/אדום/);
    await phone({ quality_rating: "GREEN", qualityEvent: "UNFLAGGED" });
    expect(await g.guardCheck()).toBeNull();
    await bc.resumeBroadcast(a.id);

    // the brake: 50 sent, 2 asked to be removed (4%): this broadcast stops
    expect(g.brakeWhy({ sent: 30, optedOut: 10, pushback: 0 })).toBeNull();
    expect(g.brakeWhy({ sent: 100, optedOut: 2, pushback: 5 })).toBeNull();
    expect(g.brakeWhy({ sent: 100, optedOut: 0, pushback: 12 })).toMatch(/לא מעוניינים/);
    const c = await mk("SENDING");
    const leads = await Promise.all(Array.from({ length: 50 }, (_, i) => prisma.lead.create({ data: { name: `ל${i}`, phone: `05090${String(i).padStart(5, "0")}`, source: "בדיקה" } })));
    await prisma.broadcastRecipient.createMany({ data: leads.map((l, i) => ({ broadcastId: c.id, leadId: l.id, phone: l.phone, status: "SENT", sentAt: new Date(), optedOutAt: i < 2 ? new Date() : null })) });
    expect(await g.brakeCheck(c.id)).toMatch(/ביקשו הסרה/);
    expect((await prisma.broadcast.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("PAUSED");
    // going on by hand: the brake leaves it alone
    await bc.resumeBroadcast(c.id);
    expect(await g.brakeCheck(c.id)).toBeNull();
    expect((await prisma.broadcast.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("SENDING");
  });

  it("WhatsApp: a new number becomes a client, a removal word removes, and a broadcast reaches only who may get it", async () => {
    process.env.WHATSAPP_FAKE = "1";
    const inbound = await import("@/lib/whatsapp/inbound");
    const bc = await import("@/lib/whatsapp/broadcast");
    const { DEFAULT_RULES } = await import("@/lib/whatsapp/rules");
    const { leadFilters } = await import("@/lib/crm/leadViews");
    type Me = import("@/lib/session").CurrentUser;
    const role = await prisma.role.findFirstOrThrow();
    await prisma.user.create({ data: { id: "u-wa", name: "אורנה לוי", email: "u-wa@users.meitar.invalid", roleId: role.id } });
    const me = { id: "u-wa", name: "אורנה לוי", firstName: "אורנה", phone: null, email: "u-wa@users.meitar.invalid", roleId: role.id, roleName: "", roleKey: null, permissions: ["leads.view_all", "leads.assign", "whatsapp.send", "whatsapp.chat"] } as Me;
    const delivery = (from: string, m: Record<string, unknown>) => ({
      object: "whatsapp_business_account",
      entry: [{ changes: [{ field: "messages", value: { contacts: [{ wa_id: from, profile: { name: "רונית שמש" } }], messages: [{ from, timestamp: String(Math.floor(Date.now() / 1000)), ...m }] } }] }],
    });

    // with the settings keeping such messages: someone writes from a number the system doesn't know, and it stays only
    // a conversation, under "לא משויכים". No client, no card
    const { setUnknownMode } = await import("@/lib/whatsapp/unassigned");
    await setUnknownMode("keep");
    const hello = delivery("972501119900", { id: "wamid.IN1", type: "text", text: { body: "שלום, אפשר פרטים?" } });
    expect(await inbound.takeDelivery(hello)).toBe(0);
    // Meta sent it twice: taken once
    expect(await inbound.takeDelivery(hello)).toBe(0);
    expect(await prisma.lead.count({ where: { phone: "+972501119900" } })).toBe(0);
    const chat = await prisma.waChat.findUniqueOrThrow({ where: { phone: "+972501119900" } });
    expect(chat).toMatchObject({ leadId: null, unread: 1, listed: true, profileName: "רונית שמש" });
    expect(await prisma.waMessage.count({ where: { chatId: chat.id, direction: "in" } })).toBe(1);

    // "הסר" from a number that isn't a client: kept, with nothing to remove from yet and no reply
    await inbound.takeDelivery(delivery("972501119900", { id: "wamid.IN1b", type: "text", text: { body: "הסר" } }));
    expect(await prisma.waMessage.count({ where: { chatId: chat.id, direction: "out" } })).toBe(0);

    // someone adds the conversation as a client: the name from WhatsApp, source "וואטסאפ", the conversation on the card
    const { addChatAsLead } = await import("@/lib/whatsapp/unassigned");
    const { Recorder } = await import("@/lib/undo");
    const added = await prisma.$transaction((tx) => addChatAsLead(tx, new Recorder(tx), chat.id, { id: "u-wa", name: "אורנה לוי" }));
    expect(added).toMatchObject({ name: "רונית שמש", created: true, optOut: true });
    const ronit = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972501119900" } });
    expect(ronit).toMatchObject({ id: added.leadId, name: "רונית שמש", source: "וואטסאפ", createdById: "u-wa" });
    expect((await prisma.waChat.findUniqueOrThrow({ where: { id: chat.id } })).leadId).toBe(ronit.id);
    expect(await prisma.activity.count({ where: { leadId: ronit.id, kind: "wa", direction: "in" } })).toBe(2);
    await expect(prisma.$transaction((tx) => addChatAsLead(tx, new Recorder(tx), chat.id, { id: "u-wa", name: "אורנה לוי" }))).rejects.toThrow("כבר משויכת");

    // a client now: "הסר" alone removes at once, and the confirmation goes back to the client
    await inbound.takeDelivery(delivery("972501119900", { id: "wamid.IN2", type: "text", text: { body: "הסר" } }));
    expect(await prisma.lead.findUniqueOrThrow({ where: { id: ronit.id } })).toMatchObject({ optOutHow: "word", optOutAt: expect.any(Date) });
    expect(await prisma.waMessage.count({ where: { chatId: chat.id, direction: "out", kind: "text" } })).toBe(1);

    // a broadcast to one source: consent, a removal, no consent, a landline, and a number that is not on WhatsApp
    const t = await prisma.waTemplate.create({
      data: { name: "event_test", title: "הזמנה לאירוע", status: "APPROVED", category: "MARKETING", body: "פרסומת: היי {לקוח}, מוזמנים לאירוע ב{פרויקט}.", buttons: [{ kind: "optout", text: "הסרה מהרשימה" }] },
    });
    const mk = (name: string, phone: string, data: Record<string, unknown> = {}) => prisma.lead.create({ data: { name, phone, source: "בדיקת דיוור", consent: true, ...data } });
    const noa = await mk("נועה כהן", "+972501110001");
    const dan = await mk("דן לוי", "+972501110002");
    await mk("אין אישור", "+972501110003", { consent: false });
    await mk("ביקשה הסרה", "+972501110004", { optOutAt: new Date(), optOutHow: "manual" });
    await mk("טלפון קווי", "+97235550005");
    const gone = await mk("לא בוואטסאפ", "+972501110000");
    const audience = { mode: "filter", filter: { source: "בדיקת דיוור" } } as const;
    const plan = await bc.planAudience(me, { audience, skipRecent: true, marketing: true }, DEFAULT_RULES);
    expect(plan.total).toBe(6);
    expect(plan.excluded).toEqual({ optout: 1, consent: 1, bad: 1, recent: 0 });
    expect([...plan.ids].sort()).toEqual([noa.id, dan.id, gone.id].sort());

    const id = await bc.createDraft(me, audience);
    await expect(bc.confirmBroadcast(me, id)).rejects.toThrow("צריך לבחור תבנית");
    await bc.saveDraft(id, { templateId: t.id, fill: { פרויקט: { from: "lead", fallback: "הפרויקטים שלנו" } } });
    // a Sunday morning, within the hours; after confirming there are a few seconds to change one's mind
    const now = new Date(2026, 11, 13, 10, 0);
    const first = await bc.confirmBroadcast(me, id, now);
    expect(first).toEqual({ count: 3, sendAt: new Date(now.getTime() + bc.CANCEL_MS) });
    await bc.tick(now);
    expect((await prisma.broadcast.findUniqueOrThrow({ where: { id } })).status).toBe("SCHEDULED");
    await bc.unconfirm(id);
    expect(await prisma.broadcastRecipient.count({ where: { broadcastId: id } })).toBe(0);
    expect((await prisma.broadcast.findUniqueOrThrow({ where: { id } })).status).toBe("DRAFT");

    // confirmed again; outside the hours nothing goes out, inside it all does
    await bc.confirmBroadcast(me, id, now);
    await bc.tick(new Date(2026, 11, 13, 21, 0));
    expect(await prisma.broadcastRecipient.count({ where: { broadcastId: id, status: "QUEUED" } })).toBe(3);
    await bc.tick(new Date(now.getTime() + 15_000));
    expect(await prisma.broadcastRecipient.count({ where: { broadcastId: id, status: "SENT" } })).toBe(3);
    expect((await prisma.broadcast.findUniqueOrThrow({ where: { id } })).status).toBe("DONE");
    const words = await prisma.waMessage.findFirstOrThrow({ where: { broadcastId: id, chat: { leadId: noa.id } } });
    expect(words.text).toBe("פרסומת: היי נועה, מוזמנים לאירוע בהפרויקטים שלנו.");
    expect(await prisma.activity.count({ where: { leadId: noa.id, kind: "wa", text: "נשלח הדיוור ״דיוור חדש״" } })).toBe(1);

    // Meta's answers (pretended): delivered, and "not on WhatsApp" for the number that ends in 0000
    await new Promise((r) => setTimeout(r, 1800));
    const after = new Map((await prisma.broadcastRecipient.findMany({ where: { broadcastId: id } })).map((r) => [r.leadId, r]));
    expect(after.get(noa.id)?.status).toBe("DELIVERED");
    expect(after.get(gone.id)).toMatchObject({ status: "FAILED", errorCode: 131026 });

    // Dan taps the removal button: an answer to the broadcast, and a removal
    await inbound.takeDelivery(delivery("972501110002", { id: "wamid.IN3", type: "button", context: { id: after.get(dan.id)?.waId }, button: { text: "הסרה מהרשימה", payload: "OPTOUT" } }));
    expect(await prisma.broadcastRecipient.findUniqueOrThrow({ where: { id: after.get(dan.id)!.id } })).toMatchObject({ repliedAt: expect.any(Date), optedOutAt: expect.any(Date) });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: dan.id } })).optOutHow).toBe("button");
    expect((await bc.countsOf([id])).get(id)).toMatchObject({ total: 3, sent: 3, failed: 1, replied: 1, optedOut: 1 });
    // the clients' list finds them by what came of the broadcast
    const found = async (bcr: string) => (await prisma.lead.findMany({ where: { AND: leadFilters({ bc: id, bcr }, true) }, select: { id: true } })).map((l) => l.id);
    expect(await found("failed")).toEqual([gone.id]);
    expect(await found("optout")).toEqual([dan.id]);

    // the next broadcast leaves them all out: two removals, no consent, two numbers WhatsApp can't reach, and Noa got one this week
    const again = await bc.planAudience(me, { audience, skipRecent: true, marketing: true }, DEFAULT_RULES);
    expect(again.excluded).toEqual({ optout: 2, consent: 1, bad: 2, recent: 1 });
    expect(again.ids).toEqual([]);
  });
});

d("automations, campaign costs and Meta events on a real database", () => {
  let prisma: typeof import("@/lib/db").prisma;
  let auto: typeof import("@/lib/automations");
  let capi: typeof import("@/lib/capi");
  let camp: typeof import("@/lib/crm/campaigns");
  // Sunday 13.12.2026 at 10:00, inside the sending hours
  const now = new Date(2026, 11, 13, 10, 0);
  const ago = (min: number) => new Date(now.getTime() - min * 60_000);
  let tplId = "";
  let mktId = "";

  beforeAll(async () => {
    process.env.WHATSAPP_FAKE = "1";
    process.env.META_CAPI_FAKE = "1";
    process.env.DATABASE_URL = url;
    ({ prisma } = await import("@/lib/db"));
    auto = await import("@/lib/automations");
    capi = await import("@/lib/capi");
    camp = await import("@/lib/crm/campaigns");
    await prisma.$executeRawUnsafe('TRUNCATE "AutomationRun", "CampaignCost", "WaMessage", "WaChat", "WaTemplate", "Lead", "Meeting", "Inquiry", "Setting" CASCADE');
    tplId = (await prisma.waTemplate.create({ data: { name: "auto_t", title: "שירות", category: "UTILITY", status: "APPROVED", body: "שלום {לקוח}, נתראה ב{יום} בשעה {שעה}" } })).id;
    mktId = (await prisma.waTemplate.create({ data: { name: "auto_m", title: "שיווק", category: "MARKETING", status: "APPROVED", body: "שלום {לקוח}, תודה שפנית" } })).id;
  });

  const lead = (phone: string, x: Record<string, unknown> = {}) =>
    prisma.lead.create({ data: { name: "דנה כהן", phone, source: "פייסבוק", createdAt: ago(30), ...x, inquiries: { create: { source: "פייסבוק", createdAt: (x.createdAt as Date) ?? ago(30) } } } });

  it("a welcome goes once to each new lead, and a marketing one skips a lead without consent", async () => {
    await auto.setAuto("welcome", { on: true, templateId: mktId }, ago(120));
    const old = await lead("+972500000201", { createdAt: ago(200) });
    const yes = await lead("+972500000202", { consent: true });
    const no = await lead("+972500000203");
    await auto.runAutomations(now);
    await auto.runAutomations(now);
    const runs = await prisma.automationRun.findMany({ where: { kind: "welcome" } });
    expect(runs.find((r) => r.leadId === old.id)).toBeUndefined();
    expect(runs.find((r) => r.leadId === yes.id)?.status).toBe("SENT");
    expect(runs.find((r) => r.leadId === no.id)?.status).toBe("SKIPPED");
    expect(await prisma.waMessage.count({ where: { chat: { leadId: yes.id } } })).toBe(1);
    const act = await prisma.activity.findFirst({ where: { leadId: yes.id, kind: "wa" } });
    expect(act?.auto).toContain("אוטומציה");
    await auto.setAuto("welcome", { on: false, templateId: mktId });
  });

  it("the welcome skips a lead typed in by a person or already handled, and comes again for a new inquiry after 30 days", async () => {
    await auto.setAuto("welcome", { on: true, templateId: tplId }, ago(120));
    const agent = await prisma.user.findFirstOrThrow();
    const typed = await lead("+972500000211");
    await prisma.activity.create({ data: { leadId: typed.id, kind: "in", text: "לקוח חדש נוסף ידנית", userId: agent.id, createdAt: ago(30) } });
    const called = await lead("+972500000212");
    await prisma.activity.create({ data: { leadId: called.id, kind: "call", text: "שיחה יוצאת: היה מענה", userId: agent.id, createdAt: ago(10) } });
    const handed = await lead("+972500000213");
    await prisma.activity.create({ data: { leadId: handed.id, kind: "status", text: "הלקוח שויך לדנה", userId: agent.id, createdAt: ago(10) } });
    await auto.runAutomations(now);
    const sent = async (id: string) => (await prisma.automationRun.findMany({ where: { kind: "welcome", leadId: id } })).length;
    expect([await sent(typed.id), await sent(called.id), await sent(handed.id)]).toEqual([0, 0, 1]);
    // asks again the same day: nothing; 40 days later: again
    await prisma.inquiry.create({ data: { leadId: handed.id, source: "אתר", createdAt: ago(5) } });
    await auto.runAutomations(now);
    expect(await sent(handed.id)).toBe(1);
    const later = new Date(now.getTime() + 40 * 86400_000);
    // the run is kept with the real clock's time: put it at the test's time
    await prisma.automationRun.updateMany({ where: { kind: "welcome", leadId: handed.id }, data: { createdAt: now } });
    await prisma.inquiry.create({ data: { leadId: handed.id, source: "אתר", createdAt: new Date(later.getTime() - 5 * 60_000) } });
    await auto.runAutomations(later);
    expect(await sent(handed.id)).toBe(2);
    await auto.setAuto("welcome", { on: false, templateId: tplId });
  });

  it("a meeting gets its confirmation, again when moved, and no 2-hour reminder right after", async () => {
    await auto.setAuto("meetSet", { on: true, templateId: tplId }, ago(60));
    await auto.setAuto("meet2h", { on: true, templateId: tplId }, ago(60));
    const l = await lead("+972500000204");
    const m = await prisma.meeting.create({ data: { leadId: l.id, startAt: new Date(now.getTime() + 90 * 60_000), place: "זום", createdAt: ago(5), updatedAt: ago(5) } });
    await auto.runAutomations(now);
    const msgs = await prisma.waMessage.findMany({ where: { chat: { leadId: l.id } } });
    expect(msgs).toHaveLength(1);
    expect(msgs[0].text).toContain("11:30");
    expect((await prisma.automationRun.findFirst({ where: { kind: "meet2h", meetingId: m.id } }))?.status).toBe("SKIPPED");
    await prisma.meeting.update({ where: { id: m.id }, data: { startAt: new Date(now.getTime() + 26 * 3600_000), updatedAt: ago(1) } });
    await auto.runAutomations(now);
    expect(await prisma.automationRun.count({ where: { kind: "meetSet", meetingId: m.id, status: "SENT" } })).toBe(2);
    await auto.setAuto("meetSet", { on: false, templateId: tplId });
    await auto.setAuto("meet2h", { on: false, templateId: tplId });
  });

  it("the campaign report counts each lead in its month and campaign, with the cost", async () => {
    const month = camp.monthOf(now);
    const a = await lead("+972500000205", { status: "won", closedAt: ago(5) });
    await prisma.inquiry.create({ data: { leadId: a.id, source: "פייסבוק", campaign: "דירות בכפר סבא", payload: { meta: { leadgen_id: "1234567890123456" } } } });
    const b = await lead("+972500000206", { status: "meet" });
    await prisma.inquiry.create({ data: { leadId: b.id, source: "פייסבוק", campaign: "דירות בכפר סבא" } });
    await prisma.meeting.create({ data: { leadId: b.id, startAt: new Date(now.getTime() + 3 * 86400_000), place: "זום", createdAt: ago(10), updatedAt: ago(10) } });
    await camp.setCost("campaign", "דירות בכפר סבא", month, 2000);
    const rows = await camp.campaignReport("campaign", month);
    const r = rows.find((x) => x.name === "דירות בכפר סבא")!;
    expect(r).toMatchObject({ cost: 2000, leads: 2, meetings: 2, held: 1, deals: 1 });
    expect(camp.per(r.cost, r.leads)).toBe(1000);
    const bySource = await camp.campaignReport("source", month);
    const fb = bySource.find((x) => x.name === "פייסבוק")!;
    expect(fb.leads).toBeGreaterThanOrEqual(2);
    // by source, Facebook carries its Meta campaigns' cost
    expect(fb).toMatchObject({ cost: 2000, from: "campaigns" });

    // a lead supplier's price for each lead, from a month on: the month's cost is that times its leads
    await lead("+972500000207", { source: "ספק לידים" });
    await lead("+972500000208", { source: "ספק לידים" });
    await camp.setLeadPrice("ספק לידים", camp.shiftMonth(month, -2), 150);
    let sup = (await camp.campaignReport("source", month)).find((x) => x.name === "ספק לידים")!;
    expect(sup).toMatchObject({ leads: 2, price: 150, cost: 300, from: "price" });
    // a newer price from this month; a cost written for the month wins
    await camp.setLeadPrice("ספק לידים", month, 200);
    expect((await camp.campaignReport("source", month)).find((x) => x.name === "ספק לידים")!.cost).toBe(400);
    expect((await camp.leadPrices(camp.shiftMonth(month, -1))).get("ספק לידים")).toBe(150);
    await camp.setCost("source", "ספק לידים", month, 999);
    sup = (await camp.campaignReport("source", month)).find((x) => x.name === "ספק לידים")!;
    expect(sup).toMatchObject({ cost: 999, from: "manual", price: 200 });
    // stopping the price from a later month
    await camp.setLeadPrice("ספק לידים", camp.shiftMonth(month, 1), null);
    expect((await camp.leadPrices(camp.shiftMonth(month, 1))).has("ספק לידים")).toBe(false);
    expect((await camp.leadPrices(month)).get("ספק לידים")).toBe(200);

    // the deal goes back to Meta once, only for the client from a Meta form
    await capi.saveCapi({ on: true, datasetId: "111", token: "tok", testCode: "" }, ago(60));
    expect(await capi.capiTick(now)).toBe(1);
    expect(await capi.capiTick(now)).toBe(0);
    const run = await prisma.automationRun.findUnique({ where: { key: `capi:won:${a.id}` } });
    expect(run?.status).toBe("SENT");
    expect(await prisma.automationRun.count({ where: { kind: "capi", leadId: b.id } })).toBe(0);
  });

});

d("copying from Fireberry on a real database", () => {
  let prisma: typeof import("@/lib/db").prisma;
  let by: { id: string; name: string };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma } = await import("@/lib/db"));
    await prisma.$executeRawUnsafe('TRUNCATE "Lead", "Activity", "Meeting", "Task", "Inquiry", "ActionLog", "ArchiveRecord", "ArchiveBatch", "Setting" CASCADE');
    const role = await prisma.role.upsert({ where: { key: "fb-agent" }, update: {}, create: { key: "fb-agent", name: "סוכן פיירברי", permissions: [] } });
    const u = await prisma.user.upsert({ where: { email: "fb@users.meitar.invalid" }, update: {}, create: { id: "u-fb", name: "סוכנת פיירברי", email: "fb@users.meitar.invalid", roleId: role.id } });
    by = { id: u.id, name: u.name };
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("Fireberry copy: tasks and meetings ahead, the client here, out of the archive or new, and never twice", async () => {
    const fbf = await import("@/lib/fireberryFuture");
    const archive = await import("@/lib/archive");
    const repId = "aaaaaaaa-0000-4000-8000-000000000001";
    const hostFb = "aaaaaaaa-0000-4000-8000-000000000002";
    const host = await prisma.user.create({ data: { id: "u-fb-dror", name: "דרור פיירברי", email: "fb-dror@users.meitar.invalid", roleId: (await prisma.user.findUniqueOrThrow({ where: { id: by.id } })).roleId } });
    // one client already here, one in the archive (with a note from before), one new
    const here = await prisma.lead.create({ data: { name: "כבר כאן", phone: "+972500000901", source: "פייסבוק" } });
    const gone = await prisma.lead.create({ data: { name: "בארכיון", phone: "+972500000902", source: "פייסבוק", status: "lost", activities: { create: { kind: "note", text: "הערה מלפני הארכיון" } } } });
    await archive.archiveSelected(by, [gone.id]);
    const task = (id: string, client: string, due: string | null, done = false) => ({ id, clientId: client, owner: repId, ownerName: "סוכנת פיירברי", subject: `משימה ${id.slice(0, 1)}`, description: "", due, created: "2026-12-01T10:00:00", done, doneAt: null });
    const g = (n: number) => `${n}`.repeat(8) + "-0000-0000-0000-000000000000";
    const client = (id: string, phone: string, name: string, extra: Partial<import("@/lib/fireberryFuture").FbClient> = {}) => ({ id, name, phone, rawPhone: phone, email: "", status: "בתהליך", source: "ספק ב", owner: repId, ownerName: "סוכנת פיירברי", created: "2026-11-01T10:00:00", next: null, notes: [], tasks: [], meetings: [], ...extra });
    const b: import("@/lib/fireberryFuture").Bundle = {
      at: new Date().toISOString(),
      reps: [repId],
      since: "2026-12-01",
      users: [{ id: repId, name: "סוכנת פיירברי", active: true }, { id: hostFb, name: "דרור פיירברי", active: true }],
      futureTasks: [g(1), g(2), g(3)],
      futureMeetings: [g(7)],
      loose: 0,
      clients: [
        client(g(11), here.phone, "כבר כאן", { tasks: [task(g(1), g(11), "2099-01-05T10:00:00"), task(g(4), g(11), null)], notes: [{ id: g(5), text: "הערה מפיירברי", created: "2026-11-02T10:00:00", by: "סוכנת פיירברי" }] }),
        client(g(12), "+972500000902", "בארכיון", { tasks: [task(g(2), g(12), "2099-01-06T10:00:00")] }),
        client(g(13), "+972500000903", "חדש", {
          tasks: [task(g(3), g(13), "2099-01-07T10:00:00"), task(g(6), g(13), "2026-11-01T10:00:00", true)],
          meetings: [{ id: g(7), clientId: g(13), clientName: "חדש", owner: repId, ownerName: "סוכנת פיירברי", agent: hostFb, agentName: "דרור פיירברי", start: "2099-01-08T16:00:00", end: null, status: 5, statusName: "אושר למחר", place: "", subject: "מטרו", description: "", created: "2026-12-01T10:00:00" },
            { id: g(8), clientId: g(13), clientName: "חדש", owner: repId, ownerName: "סוכנת פיירברי", agent: null, agentName: null, start: "2026-11-20T10:00:00", end: null, status: 3, statusName: "תואמה", place: "", subject: "ישנה", description: "", created: "2026-11-10T10:00:00" },
          ],
        }),
        client(g(14), "", "בלי טלפון", { phone: null }),
      ],
    };
    const plan = await fbf.makePlan(b);
    expect(plan.clients.map((c) => [c.name, c.where])).toEqual(
      expect.arrayContaining([["כבר כאן", "active"], ["בארכיון", "archive"], ["חדש", "new"], ["בלי טלפון", "nophone"]]),
    );
    const map = Object.fromEntries(plan.people.map((p) => [p.name, p.userId]));
    expect(map["סוכנת פיירברי"]).toBe(by.id);
    expect(map["דרור פיירברי"]).toBe(host.id);

    const r = await fbf.applyBundle(b, map, by);
    expect(r).toMatchObject({ clients: 3, restored: 1, created: 1, tasks: 3, meetings: 1, skipped: 1, failed: [] });
    // the tasks ahead are the rep's; the rest is history, with no user so it doesn't count as today's work
    expect(await prisma.task.count({ where: { externalId: { startsWith: "fbt:" }, userId: by.id } })).toBe(3);
    const hist = await prisma.activity.findMany({ where: { externalId: { not: null } }, select: { userId: true, kind: true } });
    expect(hist.length).toBe(4);
    // a meeting that was is a line in the history, not a meeting waiting to be marked
    expect(hist.filter((a) => a.kind === "meeting")).toHaveLength(1);
    expect(await prisma.meeting.count({ where: { startAt: { lt: new Date() }, lead: { phone: "+972500000903" } } })).toBe(0);
    // no extra notice on the cards: they look like any lead
    expect(await prisma.activity.count({ where: { kind: "system" } })).toBe(0);
    expect(hist.every((a) => a.userId === null)).toBe(true);
    // out of the archive, with what it had there, and no longer in the archive
    const back = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972500000902" }, include: { activities: true, inquiries: true } });
    expect(back.activities.some((a) => a.text === "הערה מלפני הארכיון")).toBe(true);
    expect(back.status).toBe("process");
    expect(back.ownerId).toBe(by.id);
    expect(await prisma.archiveRecord.count({ where: { kind: "lead", phone: "+972500000902" } })).toBe(0);
    // the new one: marked as copied, so the automations leave it alone; its meeting is confirmed, with Dror as host
    const fresh = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972500000903" }, include: { inquiries: true, meetings: true } });
    expect(fresh.inquiries.some((i) => (i.payload as { fireberry?: boolean })?.fireberry === true)).toBe(true);
    expect(fresh.meetings[0]).toMatchObject({ status: "set", confirmed: true, hostId: host.id, setById: by.id });
    expect(fresh.nextAt?.getFullYear()).toBe(2099);
    // the client already here keeps its card
    expect(await prisma.lead.count({ where: { phone: here.phone } })).toBe(1);

    // again: nothing is added twice
    const again = await fbf.applyBundle(b, map, by);
    expect(again).toMatchObject({ restored: 0, created: 0, tasks: 0, meetings: 0, history: 0 });
    expect((await fbf.makePlan(b)).fresh).toEqual({ tasks: 0, meetings: 0, history: 0 });
  });

  it("Fireberry copy: a lead new in Fireberry goes to its rep there, even when someone else has it here", async () => {
    const fbf = await import("@/lib/fireberryFuture");
    const repId = "aaaaaaaa-0000-4000-8000-000000000001";
    const other = await prisma.user.create({ data: { id: "u-fb-other", name: "מישהי אחרת", email: "fb-other@users.meitar.invalid", roleId: (await prisma.user.findUniqueOrThrow({ where: { id: by.id } })).roleId } });
    // came in through the new system too, and the round went to someone else
    const twice = await prisma.lead.create({ data: { name: "ליד כפול", phone: "+972500000911", source: "פייסבוק", ownerId: other.id } });
    const g = (n: number) => `${n}`.repeat(8) + "-1111-1111-1111-111111111111";
    const client = (id: string, phone: string, name: string) => ({ id, name, phone, rawPhone: phone, email: "", status: "חדש", source: "ספק ב", owner: repId, ownerName: "סוכנת פיירברי", created: "2026-12-20T10:00:00", next: null, notes: [], tasks: [], meetings: [] });
    const b: import("@/lib/fireberryFuture").Bundle = {
      at: new Date().toISOString(),
      reps: [repId],
      since: "2026-12-01",
      users: [{ id: repId, name: "סוכנת פיירברי", active: true }],
      futureTasks: [],
      futureMeetings: [],
      loose: 0,
      newLeads: [g(1), g(2)],
      newSince: "2026-12-08",
      clients: [client(g(1), twice.phone, "ליד כפול"), client(g(2), "+972500000912", "ליד חדש לגמרי")],
    };
    const plan = await fbf.makePlan(b);
    expect(plan.totals).toMatchObject({ newLeads: 2, moves: 1 });
    expect(plan.clients.find((c) => c.name === "ליד כפול")).toMatchObject({ isNew: true, moveFrom: "מישהי אחרת", owner: "סוכנת פיירברי" });
    const map = Object.fromEntries(plan.people.map((p) => [p.name, p.userId]));
    const r = await fbf.applyBundle(b, map, by);
    expect(r).toMatchObject({ clients: 2, created: 1, failed: [] });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: twice.id } })).ownerId).toBe(by.id);
    expect(await prisma.leadAssignment.count({ where: { leadId: twice.id, userId: by.id } })).toBe(1);
    const fresh = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972500000912" } });
    expect(fresh).toMatchObject({ ownerId: by.id, status: "new" });
    // nothing more the second time
    expect((await fbf.makePlan(b)).totals.moves).toBe(0);
  });
});

d("tax refunds on a real database", () => {
  let prisma: typeof import("@/lib/db").prisma;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma } = await import("@/lib/db"));
    await prisma.$executeRawUnsafe('TRUNCATE "TaxLead", "TaxNote", "TaxCost" CASCADE');
    await prisma.setting.deleteMany({ where: { key: { startsWith: "tax." } } });
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("a lead from Make comes in once, the same phone again is a note, and nothing reaches the real estate clients", async () => {
    const tax = await import("@/lib/tax");
    const leadsBefore = await prisma.lead.count();
    const a = await tax.takeTaxLead({ full_name: "דנה בדיקה", phone_number: "+972521110001", campaign_name: "שכירים", adset_name: "נשים", ad_name: "סרטון 1", "כמה שנים": "8" });
    expect(a).toMatchObject({ ok: true, created: true });
    const again = await tax.takeTaxLead({ full_name: "דנה בדיקה", phone_number: "052-111-0001", campaign_name: "שכירים" });
    expect(again).toMatchObject({ ok: true, created: false });
    expect(await tax.takeTaxLead({ full_name: "בלי טלפון" })).toMatchObject({ ok: false });
    const l = await prisma.taxLead.findUniqueOrThrow({ where: { phone: "+972521110001" }, include: { notes: true } });
    expect(l).toMatchObject({ name: "דנה בדיקה", campaign: "שכירים", adset: "נשים", ad: "סרטון 1", status: "new" });
    expect(l.notes.map((n) => n.kind)).toEqual(["in"]);
    expect(await prisma.lead.count()).toBe(leadsBefore);

    // the numbers of the month: leads, cost, cost per lead, refunds and fees
    await prisma.taxLead.update({ where: { id: l.id }, data: { status: "refunded", fee: 1500 } });
    await tax.takeTaxLead({ full_name: "שני", phone_number: "+972521110002", campaign_name: "שכירים" });
    const month = (await import("@/lib/crm/campaigns")).monthOf(new Date());
    await tax.setTaxCost("שכירים", month, 600);
    const r = await tax.taxReport(month);
    expect(r.lines.find((x) => x.campaign === "שכירים")).toMatchObject({ leads: 2, cost: 600, cpl: 300, refunded: 1, fees: 1500, working: 1 });
    expect(r.byStatus.refunded).toBe(1);
  });

  it("a row of the sheet keeps the time it came in, in the sheet's ways of writing it", async () => {
    const tax = await import("@/lib/tax");
    const now = new Date(2026, 11, 23, 12, 0);
    expect(tax.rowTime({ created_time: "2026-12-01T10:00:00+0200" }, now)?.toISOString()).toBe("2026-12-01T08:00:00.000Z");
    expect(tax.rowTime({ "תאריך": "21/12/2026 14:05" }, now)?.getHours()).toBe(14);
    expect(tax.rowTime({ "תאריך": "21/12/2026 14:05" }, now)?.getDate()).toBe(21);
    expect(tax.rowTime({ Date: "2030-01-01" }, now)).toBeUndefined();
    expect(tax.rowTime({ name: "2026-12-01" }, now)).toBeUndefined();
    const r = await tax.takeTaxLead({ "שם מלא": "רחל גיליון", "טלפון": "054-999-1111", "קמפיין": "פנסיונרים", "תאריך": "20/12/2026 09:30" }, { at: tax.rowTime({ "תאריך": "20/12/2026 09:30" }, now), by: "Google Sheets" });
    expect(r).toMatchObject({ ok: true, created: true });
    const l = await prisma.taxLead.findUniqueOrThrow({ where: { phone: "+972549991111" } });
    expect(l).toMatchObject({ name: "רחל גיליון", campaign: "פנסיונרים" });
    expect(l.createdAt.getDate()).toBe(20);
  });

  it("only system administrators, and once it is someone's, only theirs", async () => {
    const tax = await import("@/lib/tax");
    const { ALL_PERMISSIONS } = await import("@/lib/permissions");
    const admin = { id: "a1", permissions: [...ALL_PERMISSIONS] };
    const other = { id: "a2", permissions: [...ALL_PERMISSIONS] };
    const rep = { id: "r1", permissions: ["leads.view_all", "leads.edit"] as typeof ALL_PERMISSIONS };
    expect(await tax.taxAllowed(rep)).toBe(false);
    expect(await tax.taxAllowed(admin)).toBe(true);
    await tax.setTaxOwners(["a1"]);
    expect(await tax.taxAllowed(admin)).toBe(true);
    expect(await tax.taxAllowed(other)).toBe(false);
    // the intake address works with its key only
    const key = await tax.newTaxKey();
    expect(await tax.taxKeyMatches(key)).toBe(true);
    expect(await tax.taxKeyMatches(key + "x")).toBe(false);
    expect(await tax.taxKeyMatches(null)).toBe(false);
  });
});

d("tax refunds: a Google Sheet the system reads by itself", () => {
  let prisma: typeof import("@/lib/db").prisma;
  const real = globalThis.fetch;
  let csv = "";
  let shared = true;
  let reads = 0;
  const HEAD = "תאריך,שם מלא,טלפון,מקור,מזהה ליד,האם שכיר/ה,משכורת ברוטו,סטטוס פלנדו,פירוט פלנדו\n";
  const row = (d: string, name: string, phone: string, id: string) => `${d},${name},${phone},פייסבוק,${id},"כן,_שכיר/ה",עד_6000_₪,נשלח,New contact\n`;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma } = await import("@/lib/db"));
    await prisma.$executeRawUnsafe('TRUNCATE "TaxLead" CASCADE');
    await prisma.setting.deleteMany({ where: { key: { startsWith: "tax.sheet" } } });
    globalThis.fetch = (async (input: string | URL) => {
      const u = new URL(String(input));
      if (!u.hostname.endsWith("docs.google.com")) return new Response("no", { status: 500 });
      reads++;
      if (!shared) return new Response("<html>sign in</html>", { status: 200, headers: { "content-type": "text/html" } });
      return new Response(csv, { status: 200, headers: { "content-type": "text/csv; charset=utf-8" } });
    }) as typeof fetch;
  });
  afterAll(async () => {
    globalThis.fetch = real;
    await prisma?.$disconnect();
  });

  it("reads the link and the tab, and keeps money and other systems' columns out", async () => {
    const m = await import("@/lib/taxSheets");
    expect(m.parseSheetUrl("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit?pli=1&gid=77#gid=77")).toEqual({ doc: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd", gid: "77" });
    expect(m.parseSheetUrl("https://example.com/x")).toBeNull();
    const r = m.sheetRow(["תאריך", "שם מלא", "טלפון", "משכורת ברוטו", "סטטוס פלנדו", "האם שכיר/ה"], ["2026-12-01 10:00", "דנה", "0521234567", "עד_6000_₪", "נשלח", "כן,_שכיר/ה"], "פייסבוק");
    expect(r?.body).toEqual({ תאריך: "2026-12-01 10:00", "שם מלא": "דנה", טלפון: "0521234567", "האם שכיר/ה": "כן, שכיר/ה", פלטפורמה: "פייסבוק" });
    expect(m.sheetRow(["שם", "טלפון"], ["<test lead: dummy data for x>", "0521234567"], "")).toBeNull();
  });

  it("brings in what is in the sheet once, then only new rows, and says when it can't read it", async () => {
    const m = await import("@/lib/taxSheets");
    // one lead already came in from the file import, at the same moment
    const tax = await import("@/lib/tax");
    await tax.takeTaxLead({ "שם מלא": "יוסי כהן", טלפון: "0521110001" }, { at: new Date(2026, 11, 1, 9, 0) });
    csv = HEAD + row("2026-12-01 09:00", "יוסי כהן", "0521110001", "L1") + row("2026-12-02 11:30", "רונית לוי", "0521110002", "L2") + row("2026-12-02 12:00", "פסול", "12", "L3");
    await expect(m.addTaxSheet("not a link", "x", "")).rejects.toThrow(/קישור/);
    const s = await m.addTaxSheet("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit#gid=0", "לידים מפייסבוק", "פייסבוק");
    await expect(m.addTaxSheet("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit#gid=0", "שוב", "")).rejects.toThrow(/כבר מחובר/);
    const r1 = await m.syncTaxSheets(new Date(2026, 11, 3, 10, 0));
    expect(r1).toMatchObject({ rows: 3, created: 1, skipped: 1, failed: 1, again: 0 });
    const ronit = await prisma.taxLead.findUniqueOrThrow({ where: { phone: "+972521110002" } });
    expect(ronit.platform).toBe("פייסבוק");
    expect(ronit.createdAt.getTime()).toBe(new Date(2026, 11, 2, 11, 30).getTime());
    expect(JSON.stringify(ronit.payload)).not.toMatch(/6000|פלנדו|נשלח/);
    // the lead from the import got no "came in again"
    const yossi = await prisma.taxLead.findUniqueOrThrow({ where: { phone: "+972521110001" }, include: { notes: true } });
    expect(yossi.notes.filter((n) => n.kind === "in")).toHaveLength(0);

    // nothing new: nothing happens; a new row, and someone who wrote again
    expect(await m.syncTaxSheets(new Date(2026, 11, 3, 10, 6))).toMatchObject({ created: 0, again: 0 });
    csv += row("2026-12-03 10:10", "משה", "0521110003", "L4") + row("2026-12-03 10:12", "רונית לוי", "0521110002", "L5");
    expect(await m.syncTaxSheets(new Date(2026, 11, 3, 10, 15))).toMatchObject({ created: 1, again: 1 });
    expect((await m.taxSheets())[0]).toMatchObject({ rows: 5, taken: 2, error: null });

    // read on its own every few minutes, not on every page
    const n = reads;
    await m.syncTaxSheetsIfStale(new Date(2026, 11, 3, 10, 17));
    expect(reads).toBe(n);
    shared = false;
    await m.syncTaxSheetsIfStale(new Date(2026, 11, 3, 10, 21));
    expect(reads).toBe(n + 1);
    expect((await m.taxSheets())[0].error).toMatch(/שיתוף/);

    await m.removeTaxSheet(s.id);
    expect(await m.taxSheets()).toHaveLength(0);
    expect(await prisma.taxLead.count()).toBe(3);
    shared = true;
  });
});

d("tax refunds: costs from the ad account on Facebook", () => {
  let prisma: typeof import("@/lib/db").prisma;
  const real = globalThis.fetch;
  const calls: string[] = [];
  let insights: { campaign_name: string; spend: string; date_start: string }[] = [];
  let fail: { code: number; message: string } | null = null;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma } = await import("@/lib/db"));
    await prisma.$executeRawUnsafe('TRUNCATE "TaxCost" CASCADE');
    await prisma.setting.deleteMany({ where: { key: "tax.meta" } });
    globalThis.fetch = (async (input: string | URL) => {
      const u = new URL(String(input));
      calls.push(u.pathname + "?" + u.searchParams.toString());
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (fail) return json({ error: fail }, 400);
      if (u.pathname.endsWith("/me/adaccounts")) return json({ data: [{ account_id: "111", name: "נדל״ן", currency: "ILS", account_status: 1 }, { account_id: "222", name: "החזרי מס", currency: "ILS", account_status: 1 }] });
      if (u.pathname.endsWith("/act_222/insights")) return json({ data: insights });
      return json({ error: { message: "unknown", code: 100 } }, 400);
    }) as typeof fetch;
  });
  afterAll(async () => {
    globalThis.fetch = real;
    await prisma?.$disconnect();
  });

  it("connects with a token, pulls a year at first and two months after, and leaves typed costs alone", async () => {
    const m = await import("@/lib/taxMeta");
    const tax = await import("@/lib/tax");
    await expect(m.setTaxMetaToken("short")).rejects.toThrow();
    const accounts = await m.setTaxMetaToken("EAAB" + "x".repeat(40));
    expect(accounts.map((a) => a.id)).toEqual(["111", "222"]);
    // the token is kept sealed
    const raw = JSON.stringify((await prisma.setting.findUniqueOrThrow({ where: { key: "tax.meta" } })).value);
    expect(raw).not.toContain("EAAB");
    await expect(m.setTaxMetaAccount("999")).rejects.toThrow();
    await m.setTaxMetaAccount("222");

    await tax.setTaxCost("ידני", "2026-12", 300);
    insights = [
      { campaign_name: "שכירים", spend: "1234.56", date_start: "2026-12-01" },
      { campaign_name: "פנסיונרים", spend: "400.2", date_start: "2026-12-01" },
      { campaign_name: "שכירים", spend: "999", date_start: "2026-03-01" },
    ];
    const now = new Date(2026, 11, 23, 12, 0);
    const r1 = await m.syncTaxMeta(now);
    expect(r1.months).toHaveLength(12);
    expect(calls.at(-1)).toContain("2026-01-01");
    expect(calls.at(-1)).toContain("level=campaign");
    const dec = await prisma.taxCost.findMany({ where: { month: "2026-12" }, orderBy: { campaign: "asc" } });
    expect(dec.map((c) => [c.campaign, c.amount, c.source])).toEqual([
      ["ידני", 300, "manual"],
      ["פנסיונרים", 400, "meta"],
      ["שכירים", 1235, "meta"],
    ]);
    expect((await prisma.taxCost.findUniqueOrThrow({ where: { campaign_month: { campaign: "שכירים", month: "2026-03" } } })).amount).toBe(999);

    // later: only this month and the one before; a campaign Facebook no longer reports goes, March stays
    insights = [{ campaign_name: "שכירים", spend: "1500", date_start: "2026-12-01" }];
    const r2 = await m.syncTaxMeta(new Date(2026, 11, 23, 13, 0));
    expect(r2.months).toEqual(["2026-11", "2026-12"]);
    expect(calls.at(-1)).toContain("2026-11-01");
    const dec2 = await prisma.taxCost.findMany({ where: { month: "2026-12" }, orderBy: { campaign: "asc" } });
    expect(dec2.map((c) => [c.campaign, c.amount])).toEqual([["ידני", 300], ["שכירים", 1500]]);
    expect(await prisma.taxCost.count({ where: { month: "2026-03" } })).toBe(1);

    // the report uses them
    expect((await tax.taxReport("2026-12", now)).lines.find((l) => l.campaign === "שכירים")?.cost).toBe(1500);
  });

  it("tax refunds and betterment tax: each campaign has a kind, and the costs split by it", async () => {
    const tax = await import("@/lib/tax");
    const tt = await import("@/lib/taxTypes");
    const m = "2025-03";
    await prisma.taxCost.deleteMany({ where: { month: m } });
    await prisma.setting.deleteMany({ where: { key: "tax.campaignTypes" } });
    await prisma.taxCost.createMany({ data: [{ campaign: "שכירים מרץ", month: m, amount: 1000 }, { campaign: "מס שבח מרץ", month: m, amount: 600 }, { campaign: "דירה שנמכרה", month: m, amount: 400 }] });
    await prisma.taxLead.createMany({
      data: [
        { name: "א", phone: "+972521000101", campaign: "שכירים מרץ", createdAt: new Date("2025-03-05T10:00:00Z") },
        { name: "ב", phone: "+972521000102", campaign: "שכירים מרץ", createdAt: new Date("2025-03-06T10:00:00Z") },
        { name: "ג", phone: "+972521000103", campaign: "מס שבח מרץ", createdAt: new Date("2025-03-07T10:00:00Z"), status: "refunded", fee: 900 },
        { name: "ד", phone: "+972521000104", campaign: "דירה שנמכרה", createdAt: new Date("2025-03-08T10:00:00Z") },
      ],
    });
    // the name gives the guess
    let r = await tax.taxReport(m, new Date("2025-03-31T12:00:00Z"));
    expect([r.byType.refund.cost, r.byType.refund.leads, r.byType.gain.cost, r.byType.gain.leads]).toEqual([1400, 3, 600, 1]);
    // a campaign without the word is set by hand
    await tt.setCampaignType("דירה שנמכרה", "gain");
    r = await tax.taxReport(m, new Date("2025-03-31T12:00:00Z"));
    expect([r.byType.refund.cost, r.byType.refund.cpl, r.byType.gain.cost, r.byType.gain.cpl, r.byType.gain.fees]).toEqual([1000, 500, 1000, 500, 900]);
    expect(r.total.cost).toBe(2000);
    const h = await tax.taxHistory(new Date("2025-03-31T12:00:00Z"));
    expect(h.byType.gain.cost).toBeGreaterThanOrEqual(1000);
    // back to the guess: nothing kept
    await tt.setCampaignType("דירה שנמכרה", "refund");
    expect(await tt.taxTypeMap()).toEqual({});
  });

  it("costs sent from outside (the daily pull through Claude) need the key, replace their months and leave typed ones", async () => {
    const tax = await import("@/lib/tax");
    const { POST } = await import("@/app/api/tax/costs/route");
    const key = await tax.newTaxKey();
    const send = (body: unknown, k: string | null = key) =>
      POST(new Request("http://x/api/tax/costs", { method: "POST", headers: { "content-type": "application/json", ...(k ? { authorization: `Bearer ${k}` } : {}) }, body: JSON.stringify(body) }));
    expect((await send({ months: ["2027-01"], costs: [] }, null)).status).toBe(401);
    expect((await send({ months: ["2027-01"], costs: [] }, key + "x")).status).toBe(401);
    expect(await (await send({ months: ["2027-01"], costs: [] }, key + "x")).json()).toMatchObject({ error: expect.stringMatching(/starts with tx_/) });
    // a key in the address wins over a header that is not a tx_ key
    const viaUrl = await POST(new Request(`http://x/api/tax/costs?key=${key}`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer stale-value" }, body: JSON.stringify({ months: ["2027-01"], costs: [] }) }));
    expect(viaUrl.status).toBe(200);
    // the whole intake address pasted as the key works too
    expect((await send({ months: ["2027-01"], costs: [] }, `https://crm.example/api/tax/leads?key=${key}`)).status).toBe(200);
    expect((await send({ months: ["bad"], costs: [] })).status).toBe(400);
    expect((await send({ months: ["2027-01"], costs: [{ campaign: "x", month: "2027-02", amount: 1 }] })).status).toBe(400);
    await tax.setTaxCost("ידני ינואר", "2027-01", 70);
    const ok = await send({ months: ["2027-01"], costs: [{ campaign: "עברית", month: "2027-01", amount: 1522.35 }, { campaign: "טריגרים", month: "2027-01", amount: "484.04" }] });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, total: 2006, campaigns: 2 });
    // the next day: a campaign Facebook no longer reports goes, the typed one stays
    await send({ months: ["2027-01"], costs: [{ campaign: "עברית", month: "2027-01", amount: 1600 }] });
    const jan = await prisma.taxCost.findMany({ where: { month: "2027-01" }, orderBy: { campaign: "asc" } });
    expect(jan.map((c) => [c.campaign, c.amount, c.source])).toEqual([
      ["ידני ינואר", 70, "manual"],
      ["עברית", 1600, "meta"],
    ]);
    const m = await import("@/lib/taxMeta");
    expect(await m.metaCostsPushedAt()).toBeInstanceOf(Date);
  });

  it("a failure is kept and shown, and opening the pages does not ask Facebook again right away", async () => {
    const m = await import("@/lib/taxMeta");
    fail = { code: 190, message: "Error validating access token" };
    const n = calls.length;
    await m.syncTaxMetaIfStale(new Date(2026, 11, 23, 14, 0));
    expect(calls.length).toBe(n + 1);
    expect((await m.taxMetaState()).error).toMatch(/מפתח/);
    await m.syncTaxMetaIfStale(new Date(2026, 11, 23, 14, 10));
    expect(calls.length).toBe(n + 1);
    fail = null;
    await m.syncTaxMetaIfStale(new Date(2026, 11, 23, 14, 45));
    expect(calls.length).toBe(n + 2);
    expect((await m.taxMetaState()).error).toBeNull();
  });
});

d("the messages to a client who didn't answer, on a real database", () => {
  let prisma: typeof import("@/lib/db").prisma;
  let auto: typeof import("@/lib/automations");
  let flows: typeof import("@/lib/flows");
  let inbound: typeof import("@/lib/whatsapp/inbound");
  let acts: typeof import("@/lib/whatsapp/acts");
  let crm: typeof import("@/lib/crm/service");
  let undo: typeof import("@/lib/undo");
  let owner: { id: string; name: string };
  // Monday 14.12.2026 at 11:00, inside the sending hours
  const mon = new Date(2026, 11, 14, 11, 0);
  const plus = (d: Date, min: number) => new Date(d.getTime() + min * 60_000);
  const delivery = (from: string, m: Record<string, unknown>) => ({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ field: "messages", value: { contacts: [{ wa_id: from, profile: { name: "נועה כהן" } }], messages: [{ from, timestamp: String(Math.floor(Date.now() / 1000)), ...m }] } }] }],
  });

  beforeAll(async () => {
    process.env.WHATSAPP_FAKE = "1";
    process.env.DATABASE_URL = url;
    ({ prisma } = await import("@/lib/db"));
    auto = await import("@/lib/automations");
    flows = await import("@/lib/flows");
    inbound = await import("@/lib/whatsapp/inbound");
    acts = await import("@/lib/whatsapp/acts");
    crm = await import("@/lib/crm/service");
    undo = await import("@/lib/undo");
    await prisma.$executeRawUnsafe('TRUNCATE "AutomationRun", "LeadFlow", "WaMessage", "WaChat", "WaTemplate", "Lead", "Activity", "Task", "Meeting", "Setting" CASCADE');
    const role = await prisma.role.upsert({ where: { key: "na-agent" }, update: {}, create: { key: "na-agent", name: "סוכן בדיקה", permissions: [] } });
    const u = await prisma.user.upsert({ where: { email: "na@users.meitar.invalid" }, update: {}, create: { id: "u-na", name: "אורנה לוי", email: "na@users.meitar.invalid", roleId: role.id } });
    owner = { id: u.id, name: u.name };
    // the three ready-made templates, approved
    const { READY, READY_NO_ANSWER } = await import("@/lib/whatsapp/ready");
    const steps: string[] = [];
    for (const k of READY_NO_ANSWER) {
      const c = READY[k];
      steps.push((await prisma.waTemplate.create({ data: { name: `na_${k}`, title: c.title, category: c.category, status: "APPROVED", body: c.body, buttons: c.buttons, examples: c.examples } })).id);
    }
    await auto.setAuto("noAnswer", { on: true, templateId: steps[0], steps }, plus(mon, -600));
  });

  /** A client in "בתהליך" whose call went unanswered at `at`. */
  async function missed(phone: string, at: Date) {
    const l = await prisma.lead.create({ data: { name: "נועה כהן", phone, source: "פייסבוק", status: "process", ownerId: owner.id, createdAt: plus(at, -60) } });
    await prisma.activity.create({ data: { leadId: l.id, kind: "miss", text: "שיחה יוצאת: אין מענה (ניסיון 1)", userId: owner.id, createdAt: at } });
    return l;
  }
  const flowOf = (leadId: string) => prisma.leadFlow.findFirstOrThrow({ where: { leadId } });
  const sentTo = (leadId: string) => prisma.waMessage.findMany({ where: { chat: { leadId }, direction: "out" }, orderBy: { createdAt: "asc" } });

  it("starts a few minutes after the missed call, then the next working day and three days later, and asks the client manager at the end", async () => {
    const l = await missed("+972500000301", mon);
    // too soon: the call can still be undone
    await auto.runAutomations(plus(mon, 1));
    expect(await prisma.leadFlow.count({ where: { leadId: l.id } })).toBe(0);
    await auto.runAutomations(plus(mon, 3));
    let f = await flowOf(l.id);
    expect(f.step).toBe(1);
    expect(f.nextAt).toEqual(new Date(2026, 11, 15, 10, 30));
    let sent = await sentTo(l.id);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toBe("היי נועה, כאן אורנה מקבוצת מיתר. ניסינו להשיג אותך בטלפון בקשר לפנייה שלך על הפרויקטים שלנו. מתי נוח לך שנדבר?");
    expect(sent[0].buttons).toEqual(["אפשר להתקשר עכשיו", "מתי נוח לכם?"]);
    // nothing more until it is due
    await auto.runAutomations(plus(mon, 30));
    expect(await sentTo(l.id)).toHaveLength(1);
    await auto.runAutomations(new Date(2026, 11, 15, 10, 31));
    f = await flowOf(l.id);
    expect(f.step).toBe(2);
    expect(f.nextAt).toEqual(new Date(2026, 11, 20, 10, 30));
    await auto.runAutomations(new Date(2026, 11, 20, 10, 31));
    f = await flowOf(l.id);
    expect(f.step).toBe(3);
    sent = await sentTo(l.id);
    expect(sent.map((m) => m.text.slice(0, 12))).toEqual(["היי נועה, כא", "היי נועה, עד", "היי נועה, לא"]);
    // still nothing back two working days later: a task to close the client or keep trying
    await auto.runAutomations(new Date(2026, 11, 22, 10, 31));
    expect((await flowOf(l.id)).status).toBe("DONE");
    const task = await prisma.task.findFirstOrThrow({ where: { leadId: l.id, auto: "closecheck" } });
    expect(task.userId).toBe(owner.id);
    expect(task.title).toContain("לסגור את הפנייה");
    expect(await prisma.automationRun.count({ where: { kind: "noAnswer", status: "SENT", leadId: l.id } })).toBe(3);
  });

  it("״אפשר להתקשר עכשיו״ stops the messages, opens an urgent task, puts the client first in the queue and answers the client", async () => {
    const l = await missed("+972500000302", mon);
    await auto.runAutomations(plus(mon, 3));
    const first = (await sentTo(l.id))[0];
    expect(await inbound.takeDelivery(delivery("972500000302", { id: "wamid.NA1", type: "button", context: { id: first.waId }, button: { text: "אפשר להתקשר עכשיו", payload: "ACT:call" } }))).toBe(0);
    const f = await flowOf(l.id);
    expect([f.status, f.stopWhy]).toEqual(["STOPPED", "replied"]);
    const task = await prisma.task.findFirstOrThrow({ where: { leadId: l.id, auto: "callnow" } });
    expect(task.userId).toBe(owner.id);
    const q = await crm.buildQueue(owner.id, new Date());
    expect(q[0].leadId).toBe(l.id);
    expect(q[0].why).toContain("ביקשו בוואטסאפ שנתקשר עכשיו");
    const answer = (await sentTo(l.id)).find((m) => m.kind === "text");
    expect(answer?.text).toMatch(/^תודה! נתקשר אליך/);
    // the tap is on the card, and the next round sends nothing more
    expect(await prisma.activity.count({ where: { leadId: l.id, kind: "wa", direction: "in" } })).toBe(1);
    await auto.runAutomations(new Date(2026, 11, 15, 10, 31));
    expect((await sentTo(l.id)).filter((m) => m.kind === "template")).toHaveLength(1);
    // a logged call closes the request
    await undo.withUndo(owner.id, "noans", (tx, rec) => crm.logNoAnswer(tx, rec, l.id, owner));
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).done).toBe(true);
  });

  it("״מתי נוח לכם?״ offers three times, and the client's pick sets a call-back task at that time", async () => {
    const l = await missed("+972500000303", mon);
    await auto.runAutomations(plus(mon, 3));
    await inbound.takeDelivery(delivery("972500000303", { id: "wamid.NA2", type: "button", button: { text: "מתי נוח לכם?", payload: "ACT:when" } }));
    const choice = await prisma.waMessage.findFirstOrThrow({ where: { chat: { leadId: l.id }, kind: "interactive" } });
    expect(choice.text).toBe("מתי נוח שנתקשר?");
    expect(choice.buttons).toHaveLength(3);
    const when = acts.callTimes(new Date())[1];
    await inbound.takeDelivery(delivery("972500000303", { id: "wamid.NA3", type: "interactive", interactive: { type: "button_reply", button_reply: { id: `ACT:at:${when.at.toISOString()}`, title: when.title } } }));
    const task = await prisma.task.findFirstOrThrow({ where: { leadId: l.id, auto: "callback", done: false } });
    expect(task.dueAt).toEqual(when.at);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: l.id } })).nextAt).toEqual(when.at);
    expect((await flowOf(l.id)).status).toBe("STOPPED");
    expect((await sentTo(l.id)).at(-1)?.text).toMatch(/^סגרנו, נתקשר אליך/);
  });

  it("״כבר לא רלוונטי״ asks why, and the client manager gets a task to check and close, with the reason", async () => {
    const l = await missed("+972500000304", mon);
    await auto.runAutomations(plus(mon, 3));
    await inbound.takeDelivery(delivery("972500000304", { id: "wamid.NA4", type: "button", button: { text: "כבר לא רלוונטי", payload: "ACT:lost" } }));
    const task = await prisma.task.findFirstOrThrow({ where: { leadId: l.id, auto: "closecheck", done: false } });
    const list = await prisma.waMessage.findFirstOrThrow({ where: { chat: { leadId: l.id }, kind: "interactive" } });
    const reason = list.buttons[0];
    expect(reason).toBeTruthy();
    await inbound.takeDelivery(delivery("972500000304", { id: "wamid.NA5", type: "interactive", interactive: { type: "list_reply", list_reply: { id: "ACT:why:0", title: reason } } }));
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).title).toContain(`(${reason})`);
    expect(await prisma.activity.count({ where: { leadId: l.id, kind: "status", text: { contains: reason } } })).toBe(1);
    // the status itself stays for the client manager to decide
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: l.id } })).status).toBe("process");
  });

  it("״כן, אשמח לפרטים״ on a marketing message brings a closed client back, to an active rep, with a task; ״לא כרגע״ is noted", async () => {
    const gone = await prisma.user.create({ data: { id: "u-left-rep", name: "נציגה שעזבה", email: "left@users.meitar.invalid", roleId: (await prisma.role.findFirstOrThrow({ where: { key: "agent" } })).id, active: false } });
    const l = await prisma.lead.create({ data: { name: "רון לוי", phone: "+972500000309", source: "פייסבוק", status: "lost", lostReason: "אין עניין", ownerId: gone.id } });
    await inbound.takeDelivery(delivery("972500000309", { id: "wamid.MK1", type: "button", button: { text: "כן, אשמח לפרטים", payload: "ACT:details" } }));
    const back = await prisma.lead.findUniqueOrThrow({ where: { id: l.id } });
    expect(back.status).toBe("new");
    expect(back.ownerId).not.toBe(gone.id);
    const task = await prisma.task.findFirstOrThrow({ where: { leadId: l.id, auto: "details", done: false } });
    expect(task.userId).toBe(back.ownerId);
    expect((await sentTo(l.id)).at(-1)?.text).toMatch(/^מעולה, תודה!/);
    const o = await prisma.lead.create({ data: { name: "גל", phone: "+972500000310", source: "פייסבוק", status: "lost" } });
    await inbound.takeDelivery(delivery("972500000310", { id: "wamid.MK2", type: "button", button: { text: "לא כרגע", payload: "ACT:notnow" } }));
    expect(await prisma.activity.count({ where: { leadId: o.id, kind: "note", text: { contains: "לא כרגע" } } })).toBe(1);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("lost");
  });

  it("the day before a meeting: the template by the car number, and the client's answers confirm, record the car or ask for a new time", async () => {
    const { READY } = await import("@/lib/whatsapp/ready");
    const mk = async (k: "dayCar" | "dayNoCar") => (await prisma.waTemplate.create({ data: { name: `rem_${k}`, title: READY[k].title, category: "UTILITY", status: "APPROVED", body: READY[k].body, buttons: READY[k].buttons, examples: READY[k].examples } })).id;
    const car = await mk("dayCar");
    const noCar = await mk("dayNoCar");
    await auto.setAuto("meetDayBefore", { on: true, templateId: car, steps: [car, noCar] }, plus(mon, -600));
    const wed = new Date(2026, 11, 16, 11, 0);
    const client = async (phone: string, carNumber: string | null) => {
      const l = await prisma.lead.create({ data: { name: "נועה כהן", phone, source: "פייסבוק", status: "meet", ownerId: owner.id } });
      const m = await prisma.meeting.create({ data: { leadId: l.id, startAt: wed, place: "משרד", setById: owner.id, carNumber, createdAt: mon, updatedAt: mon } });
      return { l, m };
    };
    const a = await client("+972500000401", "12-345-67");
    const b = await client("+972500000402", null);
    // Tuesday before 16:00: nothing; from 16:00: the reminder, with the car number or asking for it
    await auto.runAutomations(new Date(2026, 11, 15, 15, 30));
    expect((await sentTo(a.l.id)).map((m) => m.text)).toEqual([]);
    await auto.runAutomations(new Date(2026, 11, 15, 16, 5));
    // once only
    await auto.runAutomations(new Date(2026, 11, 15, 18, 0));
    expect(await sentTo(a.l.id)).toHaveLength(1);
    const [ra] = await sentTo(a.l.id);
    const [rb] = await sentTo(b.l.id);
    expect(ra.text).toContain("12-345-67");
    expect(ra.text).toContain("אורנה, קבוצת מיתר");
    expect(rb.text).toContain("שלחו לנו כאן את מספר הרכב");
    // the answers come in now (the real clock): the meetings are ahead of it
    await prisma.meeting.updateMany({ where: { id: { in: [a.m.id, b.m.id] } }, data: { startAt: new Date(Date.now() + 86_400_000) } });
    // b types a car number, then "1"
    await inbound.takeDelivery(delivery("972500000402", { id: "wamid.MR1", type: "text", text: { body: "1234567" } }));
    expect((await prisma.meeting.findUniqueOrThrow({ where: { id: b.m.id } })).carNumber).toBe("12-345-67");
    expect((await sentTo(b.l.id)).at(-1)?.text).toContain("רשמנו את מספר הרכב 12-345-67");
    await inbound.takeDelivery(delivery("972500000402", { id: "wamid.MR2", type: "text", text: { body: "1" } }));
    expect((await prisma.meeting.findUniqueOrThrow({ where: { id: b.m.id } })).confirmed).toBe(true);
    expect((await sentTo(b.l.id)).at(-1)?.text).toMatch(/^מעולה, ההגעה שלך אושרה/);
    // a taps "לא צריך חנייה", then asks for another time
    await inbound.takeDelivery(delivery("972500000401", { id: "wamid.MR3", type: "button", button: { text: "לא צריך חנייה", payload: "ACT:noparking" } }));
    const am = await prisma.meeting.findUniqueOrThrow({ where: { id: a.m.id } });
    expect([am.carNumber, am.note]).toEqual([null, "לא צריך חנייה"]);
    await inbound.takeDelivery(delivery("972500000401", { id: "wamid.MR4", type: "button", button: { text: "צריך לשנות מועד", payload: "ACT:reschedule" } }));
    const t = await prisma.task.findFirstOrThrow({ where: { leadId: a.l.id, auto: "reschedule" } });
    expect(t.userId).toBe(owner.id);
    // a "1" from a client with no meeting coming is just a message
    const c = await prisma.lead.create({ data: { name: "דן", phone: "+972500000403", source: "פייסבוק", ownerId: owner.id } });
    await inbound.takeDelivery(delivery("972500000403", { id: "wamid.MR5", type: "text", text: { body: "1" } }));
    expect(await sentTo(c.id)).toHaveLength(0);
  });

  it("an answered call stops the messages, a client reached lately doesn't start again, and an agent can stop them", async () => {
    const l = await missed("+972500000305", mon);
    await auto.runAutomations(plus(mon, 3));
    await prisma.activity.create({ data: { leadId: l.id, kind: "call", text: "שיחה יוצאת: היה מענה", userId: owner.id, createdAt: plus(mon, 30) } });
    await auto.runAutomations(new Date(2026, 11, 15, 10, 31));
    const f = await flowOf(l.id);
    expect([f.status, f.stopWhy]).toEqual(["STOPPED", "answered"]);
    expect(await sentTo(l.id)).toHaveLength(1);
    await prisma.activity.create({ data: { leadId: l.id, kind: "miss", text: "שיחה יוצאת: אין מענה (ניסיון 2)", userId: owner.id, createdAt: new Date(2026, 11, 15, 12, 0) } });
    await auto.runAutomations(new Date(2026, 11, 15, 12, 5));
    expect(await prisma.leadFlow.count({ where: { leadId: l.id } })).toBe(1);

    const m = await missed("+972500000306", mon);
    await auto.runAutomations(plus(mon, 3));
    expect(await flows.stopFlow(m.id, "manual", { byId: owner.id })).toBe(true);
    await auto.runAutomations(new Date(2026, 11, 15, 10, 31));
    expect(await sentTo(m.id)).toHaveLength(1);
    expect((await flowOf(m.id)).stopWhy).toBe("manual");
  });

  it("outside the sending hours the first message waits, and a client in a meeting stage gets none", async () => {
    const late = await missed("+972500000307", new Date(2026, 11, 14, 21, 0));
    await auto.runAutomations(new Date(2026, 11, 14, 21, 5));
    expect((await flowOf(late.id)).step).toBe(0);
    expect(await sentTo(late.id)).toHaveLength(0);
    await auto.runAutomations(new Date(2026, 11, 15, 9, 1));
    expect((await flowOf(late.id)).step).toBe(1);

    const met = await missed("+972500000308", mon);
    await prisma.lead.update({ where: { id: met.id }, data: { status: "meet" } });
    await auto.runAutomations(plus(mon, 3));
    expect(await prisma.leadFlow.count({ where: { leadId: met.id } })).toBe(0);
  });
});

d("a number that works in the WhatsApp app too, and the log of deliveries, on a real database", () => {
  let prisma: typeof import("@/lib/db").prisma;
  let inbound: typeof import("@/lib/whatsapp/inbound");
  const env = { ...process.env };
  const change = (field: string, value: Record<string, unknown>) => ({ object: "whatsapp_business_account", entry: [{ changes: [{ field, value }] }] });
  const ts = () => String(Math.floor(Date.now() / 1000));

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    // a real number's settings (nothing here calls Meta): deliveries about another number are left alone
    process.env.WHATSAPP_FAKE = "0";
    process.env.WHATSAPP_TOKEN = "test-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "1024669384070249";
    process.env.WHATSAPP_BUSINESS_ACCOUNT_ID = "1402797924469084";
    ({ prisma } = await import("@/lib/db"));
    inbound = await import("@/lib/whatsapp/inbound");
    await prisma.$executeRawUnsafe('TRUNCATE "LeadFlow", "WaMessage", "WaChat", "Lead", "Activity", "Setting" CASCADE');
    // these tests look at conversations with numbers that aren't clients, so the settings keep them
    await (await import("@/lib/whatsapp/unassigned")).setUnknownMode("keep");
  });
  afterAll(() => {
    for (const k of ["WHATSAPP_FAKE", "WHATSAPP_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_BUSINESS_ACCOUNT_ID"]) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
  });

  it("a client's message to our number is taken and noted; one to another number of the app is left alone", async () => {
    const ours = change("messages", { metadata: { phone_number_id: "1024669384070249" }, contacts: [{ wa_id: "972501117001", profile: { name: "גלית" } }], messages: [{ from: "972501117001", id: "wamid.CO1", timestamp: ts(), type: "text", text: { body: "שלום" } }] });
    const note = inbound.newNote();
    expect(await inbound.takeDelivery(ours, note)).toBe(0);
    expect(note).toMatchObject({ fields: ["messages"], messages: 1, skipped: [], errors: [] });
    expect(await prisma.waMessage.count({ where: { waId: "wamid.CO1" } })).toBe(1);
    expect((await prisma.waChat.findFirstOrThrow({ where: { phone: "+972501117001" } })).listed).toBe(true);

    const other = change("messages", { metadata: { phone_number_id: "1517683844764395" }, messages: [{ from: "972501117002", id: "wamid.CO2", timestamp: ts(), type: "text", text: { body: "בדיקה" } }] });
    const n2 = inbound.newNote();
    await inbound.takeDelivery(other, n2);
    expect(n2.skipped[0]).toContain("מספר אחר");
    expect(await prisma.waMessage.count({ where: { waId: "wamid.CO2" } })).toBe(0);

    // a client who hides the number: noted, not taken
    const hidden = inbound.newNote();
    await inbound.takeDelivery(change("messages", { metadata: { phone_number_id: "1024669384070249" }, messages: [{ id: "wamid.CO3", timestamp: ts(), type: "text", text: { body: "היי" } }] }), hidden);
    expect(hidden.skipped).toEqual(["הודעה מלקוח שמסתיר את מספר הטלפון"]);
  });

  it("a message sent from the app on the phone joins the client's conversation as sent from the app, and stops the automatic messages", async () => {
    const lead = await prisma.lead.create({ data: { name: "גלית לוי", phone: "+972501117010", source: "פייסבוק", status: "process" } });
    await prisma.leadFlow.create({ data: { leadId: lead.id, kind: "noAnswer", startedAt: new Date(Date.now() - 3600_000), step: 1 } });
    const note = inbound.newNote();
    await inbound.takeDelivery(change("smb_message_echoes", { metadata: { phone_number_id: "1024669384070249" }, message_echoes: [{ from: "972534727008", to: "972501117010", id: "wamid.EC1", timestamp: ts(), type: "text", text: { body: "היי גלית, מתי נוח לדבר?" } }] }), note);
    expect(note.echoes).toBe(1);
    const m = await prisma.waMessage.findUniqueOrThrow({ where: { waId: "wamid.EC1" } });
    expect([m.direction, m.via, m.text, m.userId]).toEqual(["out", "app", "היי גלית, מתי נוח לדבר?", null]);
    const chat = await prisma.waChat.findUniqueOrThrow({ where: { id: m.chatId } });
    expect([chat.leadId, chat.listed, chat.unread, chat.lastInAt]).toEqual([lead.id, true, 0, null]);
    expect((await prisma.activity.findFirstOrThrow({ where: { leadId: lead.id, kind: "wa" } })).auto).toBe("נשלח מאפליקציית וואטסאפ בטלפון");
    expect((await prisma.leadFlow.findFirstOrThrow({ where: { leadId: lead.id } })).stopWhy).toBe("app");

    // edited, then deleted in the app
    await inbound.takeDelivery(change("smb_message_echoes", { metadata: { phone_number_id: "1024669384070249" }, message_echoes: [{ from: "972534727008", to: "972501117010", id: "wamid.EC2", timestamp: ts(), type: "edit", edit: { original_message_id: "wamid.EC1", message: { type: "text", text: { body: "היי גלית, מתי נוח לך לדבר?" } } } }] }));
    expect((await prisma.waMessage.findUniqueOrThrow({ where: { waId: "wamid.EC1" } })).text).toBe("היי גלית, מתי נוח לך לדבר?");
    await inbound.takeDelivery(change("smb_message_echoes", { metadata: { phone_number_id: "1024669384070249" }, message_echoes: [{ from: "972534727008", to: "972501117010", id: "wamid.EC3", timestamp: ts(), type: "revoke", revoke: { original_message_id: "wamid.EC1" } }] }));
    expect((await prisma.waMessage.findUniqueOrThrow({ where: { waId: "wamid.EC1" } })).text).toBe("ההודעה נמחקה באפליקציה");

    // to a number that is not a client: kept in a conversation under "לא משויכים", and no client is made
    await inbound.takeDelivery(change("smb_message_echoes", { metadata: { phone_number_id: "1024669384070249" }, message_echoes: [{ from: "972534727008", to: "972501117099", id: "wamid.EC4", timestamp: ts(), type: "text", text: { body: "אני בדרך" } }] }));
    expect(await prisma.lead.count({ where: { phone: "+972501117099" } })).toBe(0);
    expect(await prisma.waChat.findUniqueOrThrow({ where: { phone: "+972501117099" } })).toMatchObject({ leadId: null, listed: true, unread: 0 });
  });

  it("Meta's word that it disconnected the number is kept, and the log keeps the last 30 deliveries", async () => {
    await inbound.takeDelivery(change("account_update", { event: "PARTNER_REMOVED", reason: "PRIMARY_INACTIVITY" }));
    const acc = (await prisma.setting.findUniqueOrThrow({ where: { key: inbound.ACCOUNT_KEY } })).value as { event: string; reason: string };
    expect([acc.event, acc.reason]).toEqual(["PARTNER_REMOVED", "PRIMARY_INACTIVITY"]);
    for (let i = 0; i < 32; i++) await inbound.logDelivery({ ...inbound.newNote(), statuses: i });
    const log = (await prisma.setting.findUniqueOrThrow({ where: { key: inbound.HOOK_LOG_KEY } })).value as { statuses: number }[];
    expect(log).toHaveLength(30);
    expect(log[0].statuses).toBe(31);
  });

  it("deliveries with a signature that doesn't match are counted, writing at most once a minute", async () => {
    const t0 = Date.now() + 30 * 86400_000;
    const count = async () => ((await prisma.setting.findUnique({ where: { key: inbound.BAD_SIG_KEY } }))?.value as { count?: number } | undefined)?.count ?? 0;
    const before = await count();
    await inbound.noteBadSignature(t0);
    expect(await count()).toBe(before + 1);
    await inbound.noteBadSignature(t0 + 1_000);
    await inbound.noteBadSignature(t0 + 2_000);
    expect(await count()).toBe(before + 1);
    await inbound.noteBadSignature(t0 + 61_000);
    expect(await count()).toBe(before + 4);
  });
});

d("conversations with numbers that aren't clients (לא משויכים), on a real database", () => {
  let prisma: typeof import("@/lib/db").prisma;
  let inbound: typeof import("@/lib/whatsapp/inbound");
  let un: typeof import("@/lib/whatsapp/unassigned");
  let crm: typeof import("@/lib/crm/service");
  let undo: typeof import("@/lib/undo");
  let views: typeof import("@/lib/crm/views");
  let chatLib: typeof import("@/lib/whatsapp/chat");
  type Me = import("@/lib/session").CurrentUser;
  const person = (permissions: string[]) => ({ id: "u-un", name: "שירה בן דוד", firstName: "שירה", phone: null, email: "u-un@users.meitar.invalid", roleId: "", roleName: "", roleKey: null, permissions }) as unknown as Me;
  const msg = (from: string, id: string, body: string, name = "DNA Group") => ({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ field: "messages", value: { contacts: [{ wa_id: from, profile: { name } }], messages: [{ from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } }] } }] }],
  });

  beforeAll(async () => {
    process.env.WHATSAPP_FAKE = "1";
    process.env.DATABASE_URL = url;
    ({ prisma } = await import("@/lib/db"));
    inbound = await import("@/lib/whatsapp/inbound");
    un = await import("@/lib/whatsapp/unassigned");
    crm = await import("@/lib/crm/service");
    undo = await import("@/lib/undo");
    views = await import("@/lib/crm/views");
    chatLib = await import("@/lib/whatsapp/chat");
    await prisma.$executeRawUnsafe('TRUNCATE "LeadFlow", "WaMessage", "WaChat", "Lead", "Activity", "Task", "Meeting", "ActionLog" CASCADE');
    const role = await prisma.role.findFirstOrThrow();
    await prisma.user.upsert({ where: { id: "u-un" }, create: { id: "u-un", name: "שירה בן דוד", email: "u-un@users.meitar.invalid", roleId: role.id }, update: {} });
  });

  it("by default nothing from a number that isn't a client is saved: not its messages, not messages to it from the phone", async () => {
    await prisma.setting.deleteMany({ where: { key: un.UNKNOWN_KEY } });
    expect(await un.unknownMode()).toBe("drop");
    const note = inbound.newNote();
    await inbound.takeDelivery(msg("972501118090", "wamid.PV1", "אחי, מה קורה? הודעה פרטית", "קובי"), note);
    expect(note.skipped).toEqual(["הודעה ממספר שאינו לקוח: לא נשמרה"]);
    await inbound.takeDelivery({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "smb_message_echoes", value: { message_echoes: [{ from: "972534727008", to: "972501118090", id: "wamid.PV2", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "סבבה, נדבר" } }] } }] }] });
    expect(await prisma.waChat.count({ where: { phone: "+972501118090" } })).toBe(0);
    expect(await prisma.waMessage.count({ where: { waId: { in: ["wamid.PV1", "wamid.PV2"] } } })).toBe(0);
    // a client's message is saved as always
    const client = await prisma.lead.create({ data: { name: "מיכל לוי", phone: "+972501118091", source: "פייסבוק" } });
    await inbound.takeDelivery(msg("972501118091", "wamid.PV3", "שלום, אשמח לפרטים", "מיכל"));
    expect((await prisma.waChat.findUniqueOrThrow({ where: { phone: "+972501118091" } })).leadId).toBe(client.id);
    // what was saved before can be deleted: only conversations with numbers that aren't clients
    await un.setUnknownMode("keep");
    await inbound.takeDelivery(msg("972501118092", "wamid.PV4", "הודעה פרטית נוספת", "דני"));
    const priv = await prisma.waChat.findUniqueOrThrow({ where: { phone: "+972501118092" } });
    expect(await un.deleteUnassignedChats([priv.id, (await prisma.waChat.findUniqueOrThrow({ where: { phone: "+972501118091" } })).id])).toBe(1);
    expect(await prisma.waChat.count({ where: { phone: "+972501118092" } })).toBe(0);
    expect(await prisma.waMessage.count({ where: { waId: "wamid.PV4" } })).toBe(0);
    expect(await prisma.waChat.count({ where: { phone: "+972501118091" } })).toBe(1);
    await prisma.lead.delete({ where: { id: client.id } });
    await prisma.waChat.deleteMany({ where: { phone: "+972501118091" } });
  });

  it("a message from an unknown number stays a conversation (when kept), seen only by who may; a client's message goes to the card as before", async () => {
    await un.setUnknownMode("keep");
    await inbound.takeDelivery(msg("972501118001", "wamid.UN1", "שלום, מדברים מ-DNA Group"));
    expect(await prisma.lead.count({ where: { phone: "+972501118001" } })).toBe(0);
    const chat = await prisma.waChat.findUniqueOrThrow({ where: { phone: "+972501118001" } });
    expect(chat).toMatchObject({ leadId: null, listed: true, unread: 1, profileName: "DNA Group" });
    expect(await prisma.activity.count()).toBe(0);

    // who sees it: with the permission, yes; seeing every client is not enough
    const sees = async (p: string[]) => (await prisma.waChat.count({ where: { AND: [{ id: chat.id }, views.chatScope(person(p))] } })) === 1;
    expect(await sees(["leads.view_all", "whatsapp.chat"])).toBe(false);
    expect(await sees(["leads.view_all", "whatsapp.chat", "whatsapp.unassigned"])).toBe(true);
    expect(await sees(["whatsapp.chat", "whatsapp.unassigned"])).toBe(true);

    // a client of the system writes: into the card, as before
    const lead = await prisma.lead.create({ data: { name: "גלעד אור", phone: "+972501118002", source: "פייסבוק", ownerId: "u-un" } });
    await inbound.takeDelivery(msg("972501118002", "wamid.UN2", "היי, אפשר פרטים?", "גלעד"));
    expect((await prisma.waChat.findUniqueOrThrow({ where: { phone: "+972501118002" } })).leadId).toBe(lead.id);
    expect(await prisma.activity.count({ where: { leadId: lead.id, kind: "wa", direction: "in" } })).toBe(1);
    // an agent sees their own client's conversation, and not the unknown number's
    const agent = ["whatsapp.chat"];
    expect(await prisma.waChat.count({ where: { AND: [{ phone: { in: ["+972501118001", "+972501118002"] } }, views.chatScope(person(agent))] } })).toBe(1);
  });

  it("adding as a client: a card from WhatsApp, assigned by the rules, the conversation on it; and it can be undone", async () => {
    const chat = await prisma.waChat.findUniqueOrThrow({ where: { phone: "+972501118001" } });
    const { result, undoId } = await undo.withUndo("u-un", "הוספת שיחה מוואטסאפ כליד", (tx, rec) => un.addChatAsLead(tx, rec, chat.id, { id: "u-un", name: "שירה בן דוד" }));
    expect(result).toMatchObject({ name: "DNA Group", created: true, optOut: false });
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: result.leadId } });
    expect(lead).toMatchObject({ phone: "+972501118001", source: "וואטסאפ", createdById: "u-un" });
    expect((await prisma.waChat.findUniqueOrThrow({ where: { id: chat.id } })).leadId).toBe(lead.id);
    const wa = await prisma.activity.findMany({ where: { leadId: lead.id, kind: "wa" } });
    expect(wa.map((a) => a.text)).toEqual(["שלום, מדברים מ-DNA Group"]);
    // the card's own first line says a person added it
    expect(await prisma.activity.count({ where: { leadId: lead.id, kind: "in", text: { contains: "נוסף ידנית" } } })).toBe(1);

    // undone: no card, and the conversation waits under "לא משויכים" again
    expect(undoId).toBeTruthy();
    expect(await undo.undo("u-un", undoId!)).toMatchObject({ ok: true });
    expect(await prisma.lead.count({ where: { phone: "+972501118001" } })).toBe(0);
    expect((await prisma.waChat.findUniqueOrThrow({ where: { id: chat.id } })).leadId).toBe(null);
    expect(await prisma.waMessage.count({ where: { chatId: chat.id } })).toBe(1);
  });

  it("a number that becomes a client some other way takes its waiting conversation along", async () => {
    await inbound.takeDelivery(msg("972501118003", "wamid.UN3", "ראיתי את המודעה", "יעל"));
    const chat = await prisma.waChat.findUniqueOrThrow({ where: { phone: "+972501118003" } });
    expect(chat.leadId).toBe(null);
    // the same person leaves details in a Facebook form
    const made = await prisma.$transaction((tx) => crm.createOrMergeLead(tx, new undo.Recorder(tx), { name: "יעל מזרחי", phone: "+972501118003", source: "פייסבוק", owner: null }, null));
    expect((await prisma.waChat.findUniqueOrThrow({ where: { id: chat.id } })).leadId).toBe(made.leadId);
    // and adding a conversation whose number is already a client links it to that card
    await inbound.takeDelivery(msg("972501118004", "wamid.UN4", "שלום", "רון"));
    const c4 = await prisma.waChat.findUniqueOrThrow({ where: { phone: "+972501118004" } });
    const ron = await prisma.lead.create({ data: { name: "רון כץ", phone: "+972501118004", source: "אתר" } });
    const linked = await prisma.$transaction((tx) => un.addChatAsLead(tx, new undo.Recorder(tx), c4.id, { id: "u-un", name: "שירה בן דוד" }));
    expect(linked).toMatchObject({ leadId: ron.id, created: false, name: "רון כץ" });
    expect(await prisma.lead.count({ where: { phone: "+972501118004" } })).toBe(1);
  });

  it("the cards WhatsApp opened by itself are listed, and removed only when chosen: the conversation stays", async () => {
    // as before the change: a message opened a card with no one behind it, and its conversation in the same moment
    const old = await prisma.$transaction((tx) => crm.createOrMergeLead(tx, new undo.Recorder(tx), { name: "סוכנות נסיעות", phone: "+972501118010", source: "וואטסאפ", owner: null }, null));
    const oldChat = await chatLib.chatFor("+972501118010", old.leadId);
    await prisma.waMessage.create({ data: { chatId: oldChat.id, direction: "in", kind: "text", text: "הצעה לשיתוף פעולה", status: "RECEIVED" } });
    await prisma.meeting.create({ data: { leadId: old.leadId, startAt: new Date(Date.now() + 86_400_000), place: "במשרד", status: "set" } });
    // a person who added a client from WhatsApp by hand, and a client whose conversation began long after the card
    const byHand = await prisma.$transaction((tx) => crm.createOrMergeLead(tx, new undo.Recorder(tx), { name: "ידני", phone: "+972501118011", source: "וואטסאפ", owner: null }, { id: "u-un", name: "שירה בן דוד" }));
    await chatLib.chatFor("+972501118011", byHand.leadId);
    const later = await prisma.$transaction((tx) => crm.createOrMergeLead(tx, new undo.Recorder(tx), { name: "מאוחר", phone: "+972501118012", source: "וואטסאפ", owner: null }, null));
    await prisma.lead.update({ where: { id: later.leadId }, data: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    await chatLib.chatFor("+972501118012", later.leadId);

    const list = await un.autoMadeLeads();
    expect(list.map((l) => l.id)).toEqual([old.leadId]);
    expect(list[0]).toMatchObject({ name: "סוכנות נסיעות", phone: "+972501118010", work: ["פגישה"] });

    // only what is on the list goes, whatever else is asked; here its conversation stays
    const gone = await un.removeAutoLeads([old.leadId, byHand.leadId, "nonexistent-id"], { chats: false });
    expect(gone).toEqual([{ id: old.leadId, name: "סוכנות נסיעות" }]);
    expect(await prisma.lead.count({ where: { id: { in: [old.leadId, byHand.leadId] } } })).toBe(1);
    const back = await prisma.waChat.findUniqueOrThrow({ where: { id: oldChat.id } });
    expect(back.leadId).toBe(null);
    expect(await prisma.waMessage.count({ where: { chatId: oldChat.id } })).toBe(1);
    // its meeting stays in the meetings list, under the client's name
    expect(await prisma.meeting.findFirstOrThrow({ where: { clientName: "סוכנות נסיעות" } })).toMatchObject({ leadId: null, place: "במשרד" });

    // removing with the conversation: the card and its messages are gone from the system
    const again = await prisma.$transaction((tx) => crm.createOrMergeLead(tx, new undo.Recorder(tx), { name: "חבר פרטי", phone: "+972501118013", source: "וואטסאפ", owner: null }, null));
    const againChat = await chatLib.chatFor("+972501118013", again.leadId);
    await prisma.waMessage.create({ data: { chatId: againChat.id, direction: "in", kind: "text", text: "פרטי", status: "RECEIVED" } });
    expect(await un.removeAutoLeads([again.leadId], { chats: true })).toEqual([{ id: again.leadId, name: "חבר פרטי" }]);
    expect(await prisma.waChat.count({ where: { id: againChat.id } })).toBe(0);
    expect(await prisma.waMessage.count({ where: { chatId: againChat.id } })).toBe(0);
  });
});
