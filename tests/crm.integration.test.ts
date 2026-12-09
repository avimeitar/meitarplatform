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
    await prisma.$executeRawUnsafe('TRUNCATE "Lead", "Activity", "Meeting", "Task", "Inquiry", "ActionLog", "PushSubscription", "ArchiveRecord", "ArchiveBatch", "MetaForm", "MetaPage", "MetaInvite", "MetaLead", "MetaEvent", "MetaAdDay", "MetaAd", "MetaCampaign", "MetaAdAccount", "SourceCode", "SavedView", "session", "account", "user", "Role" CASCADE');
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

  it("conversion leads: each stage of a client from a lead ad goes back to Meta once, after the time to undo, and the campaign's numbers add up", async () => {
    process.env.BETTER_AUTH_SECRET ||= "test-secret-for-meta-0123456789";
    process.env.META_APP_ID = "1234";
    process.env.META_APP_SECRET = "app-secret";
    const meta = await import("@/lib/meta");
    const leads = await import("@/lib/metaLeads");
    const capi = await import("@/lib/metaCapi");
    const stages = await import("@/lib/metaStages");
    const report = await import("@/lib/campaignReport");
    await prisma.metaEvent.deleteMany({});
    await prisma.setting.deleteMany({ where: { key: { in: ["meta.capi", "meta.capi.state"] } } });
    const t = Date.now() % 1_000_000;
    const project = await prisma.project.create({ data: { name: `רעננה קמפיין ${t}`, fullName: "רעננה", place: "" } });
    const page = await prisma.metaPage.create({ data: { id: "444", name: "מיתר קמפיינים", token: meta.sealToken("PAGE-TOKEN-4") } });
    await prisma.metaAdAccount.create({ data: { id: "act_777", name: "מיתר", isDefault: true } });
    const CAMPAIGN = "120200000000000001";
    const AD = "120200000000000002";
    await prisma.metaCampaign.create({ data: { id: CAMPAIGN, accountId: "act_777", name: "רעננה | לידים", status: "ACTIVE", projectId: project.id, builtById: by.id, formId: "888", pageId: "444" } });
    await prisma.metaAd.create({ data: { id: AD, campaignId: CAMPAIGN, name: "מודעה 1", status: "ACTIVE" } });

    // Meta: the form's name, the token and the dataset, and the events, kept as they were sent
    const sent: { proof: boolean; data: string; test: string | null }[] = [];
    const ok = (trace: string) => new Response(JSON.stringify({ events_received: 1, fbtrace_id: trace }));
    let reply: (data: string) => Response = () => ok("TRACE");
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      // a token made in Events Manager belongs to another app: debug_token says so
      if (path === "debug_token") return json({ data: { is_valid: true, app_id: "5555", type: "SYSTEM_USER" } });
      if (path === "888") return json({ name: "טופס רעננה" });
      if (path === "9900001") return url.searchParams.has("appsecret_proof") ? json({ error: { message: "proof of another app", code: 100 } }, 400) : json({ id: "9900001", name: "Meitar CRM" });
      if (path === "9900001/events") {
        const body = new URLSearchParams(String(init?.body ?? ""));
        sent.push({ proof: body.has("appsecret_proof"), data: body.get("data") ?? "", test: body.get("test_event_code") });
        return reply(body.get("data") ?? "");
      }
      return json({ error: { message: `unexpected ${path}`, code: 100 } }, 400);
    });
    const fbLead = (id: string, phone: string, name: string, ago: number, email?: string): import("@/lib/meta").MetaLead => ({
      id,
      form_id: "888",
      created_time: new Date(Date.now() - ago).toISOString(),
      field_data: [{ name: "full_name", values: [name] }, { name: "phone_number", values: [phone] }, ...(email ? [{ name: "email", values: [email] }] : [])],
      campaign_id: CAMPAIGN,
      campaign_name: "רעננה | לידים",
      ad_id: AD,
      platform: "fb",
    });
    const events = (where: { leadId?: string; metaLeadId?: string }) => prisma.metaEvent.findMany({ where, orderBy: [{ eventTime: "asc" }, { stage: "asc" }] });
    const soon = (ms = 200_000) => new Date(Date.now() + ms);

    try {
      // a lead from the campaign: it goes to the campaign's project, knows the campaign and the ad, and its "Lead" waits
      const LEAD = "1234567890123456789"; // longer than a JavaScript number holds
      const first = fbLead(LEAD, "+972500000971", "מיכל מהקמפיין", 3600_000, "Michal@Example.com");
      expect(await leads.takeMetaLead(meta.metaConfig()!, page, LEAD, first)).toBe("created");
      const michal = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972500000971" }, include: { inquiries: true } });
      expect(michal.projectId).toBe(project.id);
      expect(michal.inquiries[0]).toMatchObject({ metaCampaignId: CAMPAIGN, metaAdId: AD, externalId: `meta:${LEAD}` });
      expect((await events({ leadId: michal.id })).map((e) => [e.stage, e.status, e.eventTime.getTime()])).toEqual([["lead", "pending", Date.parse(first.created_time!)]]);

      // a meeting is booked: "Contacted" and "Meeting Scheduled" come with it, and undoing it takes them back
      const start = new Date(Date.now() + 2 * 86400_000);
      const book = () => undo.withUndo(by.id, "book", (tx, rec) => crm.bookMeeting(tx, rec, michal.id, by, { start, place: "משרד", direct: true }));
      const booked = await book();
      expect((await events({ leadId: michal.id })).map((e) => e.stage).sort()).toEqual(["lead", "meet", "process"]);
      expect((await undo.undo(by.id, booked.undoId!)).ok).toBe(true);
      expect((await events({ leadId: michal.id })).map((e) => e.stage)).toEqual(["lead"]);
      const rebooked = await book();

      // nothing is sent while sending is off
      expect(await capi.sendDue(soon())).toEqual({ sent: 0, failed: 0, retry: 0, off: true });
      // the CRM's dataset, with a token from Events Manager: it is another app's, so no appsecret_proof goes with it
      expect(await capi.saveCapi({ enabled: true, datasetId: "9900001", token: "EAAB" + "x".repeat(40), clearToken: false })).toEqual({ datasetName: "Meitar CRM", warning: null });
      expect(await capi.capiDatasetId()).toBe("9900001");
      // within the time to undo, nothing is due
      expect((await capi.sendDue(new Date())).sent).toBe(0);
      expect(sent).toEqual([]);

      // after it: one request, the oldest first, the lead id as a number, the phone and email hashed
      expect(await capi.sendDue(soon())).toEqual({ sent: 3, failed: 0, retry: 0, off: false });
      expect(sent.length).toBe(1);
      expect(sent[0]).toMatchObject({ proof: false, test: null });
      expect(sent[0].data).toContain(`"lead_id":${LEAD},`);
      const got = JSON.parse(sent[0].data) as { event_name: string; event_time: number; event_id: string; action_source: string; custom_data: unknown; user_data: { ph?: string[]; em?: string[] } }[];
      expect(got[0].event_name).toBe("Lead");
      expect(got.map((e) => e.event_name).sort()).toEqual(["Contacted", "Lead", "Meeting Scheduled"]);
      expect(got[0].event_time).toBe(Math.floor(Date.parse(first.created_time!) / 1000));
      expect(got.every((e) => e.action_source === "system_generated")).toBe(true);
      expect(got[0].custom_data).toEqual({ event_source: "crm", lead_event_source: "Meitar CRM" });
      expect(got[0].user_data.ph).toEqual([capi.phoneHash("+972500000971")]);
      expect(got[0].user_data.em).toEqual([capi.emailHash("michal@example.com")]);
      // each with its own id, the lead and the stage, so Meta counts an event it got twice once
      expect(got.map((e) => e.event_id).sort()).toEqual([`crm-${LEAD}-lead`, `crm-${LEAD}-meet`, `crm-${LEAD}-process`]);
      expect((await events({ leadId: michal.id })).every((e) => e.status === "sent" && e.trace === "TRACE" && e.sentAt)).toBe(true);
      expect((await capi.capiSettings()).lastSentAt).not.toBeNull();
      // sent once: the next round has nothing more
      expect((await capi.sendDue(soon(400_000))).sent).toBe(0);
      expect(sent.length).toBe(1);
      // undone after Meta got it (only possible here because the clock was pushed): what Meta got stays on record,
      // so booking again sends nothing twice
      expect((await undo.undo(by.id, rebooked.undoId!)).ok).toBe(true);
      expect((await events({ leadId: michal.id })).map((e) => `${e.stage}:${e.status}`).sort()).toEqual(["lead:sent", "meet:sent", "process:sent"]);
      await book();
      expect((await events({ leadId: michal.id })).length).toBe(3);
      expect((await capi.sendDue(soon(400_000))).sent).toBe(0);

      // the meeting takes place: only the new stage is queued
      const m = await prisma.meeting.findFirstOrThrow({ where: { leadId: michal.id, status: "set" } });
      await undo.withUndo(by.id, "held", (tx, rec) => crm.setMeetingStatus(tx, rec, m.id, "held", by));
      expect((await events({ leadId: michal.id })).filter((e) => e.status === "pending").map((e) => e.stage)).toEqual(["held"]);

      // another client, whose lead Meta refuses: the batch is sent again one by one, and only that event fails
      const ROI = "99887766";
      expect(await leads.takeMetaLead(meta.metaConfig()!, page, ROI, fbLead(ROI, "+972500000972", "רועי", 1800_000))).toBe("created");
      const roi = await prisma.lead.findUniqueOrThrow({ where: { phone: "+972500000972" } });
      reply = (data) => (data.includes(`"lead_id":${ROI},`) ? new Response(JSON.stringify({ error: { message: "Invalid parameter", code: 100, fbtrace_id: "BAD" } }), { status: 400 }) : ok("OK2"));
      expect(await capi.sendDue(soon())).toEqual({ sent: 1, failed: 1, retry: 0, off: false });
      expect(sent.length).toBe(1 + 3);
      expect((await events({ leadId: roi.id }))[0]).toMatchObject({ stage: "lead", status: "failed", error: "Invalid parameter", trace: "BAD" });
      expect((await events({ leadId: michal.id })).find((e) => e.stage === "held")).toMatchObject({ status: "sent", trace: "OK2" });

      // a change that took long to save (a big bulk change): the wait is counted from when it was saved, as the time to undo is
      const savedAt = Date.now();
      const slow = await undo.withUndo(by.id, "slow", (tx, rec) => stages.queueStage(tx, rec, roi.id, "process", null, new Date(savedAt - 600_000)));
      const late = await prisma.metaEvent.findUniqueOrThrow({ where: { metaLeadId_stage: { metaLeadId: ROI, stage: "process" } } });
      expect(late.eventTime.getTime()).toBe(savedAt - 600_000);
      expect(late.sendAfter.getTime()).toBeGreaterThanOrEqual(savedAt + undo.SEND_HOLD_MS);
      expect((await undo.undo(by.id, slow.undoId!)).ok).toBe(true);
      expect(await prisma.metaEvent.count({ where: { metaLeadId: ROI, stage: "process" } })).toBe(0);

      // Facebook not answering: it waits and is tried again later, then goes
      await undo.withUndo(by.id, "won", (tx, rec) => crm.setLeadStatus(tx, rec, michal.id, "won", by.id));
      reply = () => new Response(JSON.stringify({ error: { message: "Service temporarily unavailable", code: 2 } }), { status: 503 });
      const at = soon();
      expect(await capi.sendDue(at)).toEqual({ sent: 0, failed: 0, retry: 1, off: false });
      const won = await prisma.metaEvent.findUniqueOrThrow({ where: { metaLeadId_stage: { metaLeadId: LEAD, stage: "won" } } });
      expect(won).toMatchObject({ status: "pending", attempts: 1, error: "Service temporarily unavailable" });
      expect(won.sendAfter.getTime()).toBe(at.getTime() + 2 * 60_000);
      reply = () => ok("OK3");
      expect((await capi.sendDue(new Date(at.getTime() + 60_000))).sent).toBe(0);
      expect((await capi.sendDue(new Date(at.getTime() + 3 * 60_000))).sent).toBe(1);
      // a deal skips the follow-up stage
      expect((await events({ leadId: michal.id })).map((e) => e.stage).sort()).toEqual(["held", "lead", "meet", "process", "won"]);

      // a client already known fills another form: Meta isn't told this lead got them as far as they already were
      await undo.withUndo(by.id, "process", (tx, rec) => crm.setLeadStatus(tx, rec, roi.id, "process", by.id));
      const ROI2 = "99887767";
      expect(await leads.takeMetaLead(meta.metaConfig()!, page, ROI2, fbLead(ROI2, "+972500000972", "רועי", 60_000))).toBe("merged");
      expect((await prisma.metaEvent.findUniqueOrThrow({ where: { metaLeadId_stage: { metaLeadId: ROI2, stage: "lead" } } })).baseline).toBe("process");
      await undo.withUndo(by.id, "held", (tx, rec) => crm.setLeadStatus(tx, rec, roi.id, "held", by.id));
      expect((await events({ metaLeadId: ROI2 })).map((e) => e.stage).sort()).toEqual(["held", "lead", "meet"]);

      // ״not relevant״ with a reason marked as junk in the lists is "Junk Lead"
      const lists = await import("@/lib/lists");
      const junk = (await lists.junkReasons())[0];
      expect(junk).toBeTruthy();
      await undo.withUndo(by.id, "lost", (tx, rec) => crm.setLeadStatus(tx, rec, roi.id, "lost", by.id, { reason: junk }));
      expect((await events({ metaLeadId: ROI2 })).map((e) => e.stage)).toContain("junk");
      await undo.withUndo(by.id, "held", (tx, rec) => crm.setLeadStatus(tx, rec, roi.id, "held", by.id));

      // a stage older than Meta takes is never sent; a token that stopped working stops the round and says why
      await prisma.metaEvent.create({ data: { leadId: roi.id, metaLeadId: "55555", stage: "lead", eventTime: new Date(Date.now() - 8 * 86400_000), sendAfter: new Date(Date.now() - 8 * 86400_000) } });
      reply = () => new Response(JSON.stringify({ error: { message: "Error validating access token", code: 190 } }), { status: 400 });
      const stopped = await capi.sendDue(soon());
      expect(stopped.sent).toBe(0);
      expect(stopped.retry).toBeGreaterThan(0);
      expect((await prisma.metaEvent.findUniqueOrThrow({ where: { metaLeadId_stage: { metaLeadId: "55555", stage: "lead" } } })).status).toBe("expired");
      expect((await capi.capiSettings()).lastError).toBeTruthy();
      reply = () => ok("OK4");

      // a test event: with the code from Events Manager, about the latest Facebook lead
      expect(await capi.sendTest("TEST123")).toEqual({ received: 1, trace: "OK4", real: true });
      expect(sent.at(-1)).toMatchObject({ test: "TEST123" });
      expect(sent.at(-1)?.data).toContain(`"lead_id":${ROI2},`);

      // the dataset refused (a wrong number, or one not shared with the token's user): no event fails, none is counted
      // as tried, and sending stops for a while and says why. Saving the settings again tries at once
      await prisma.metaEvent.updateMany({ where: { status: "pending" }, data: { status: "expired" } });
      const four = ["7000001", "7000002", "7000003", "7000004"];
      await prisma.metaEvent.createMany({ data: four.map((id) => ({ leadId: roi.id, metaLeadId: id, stage: "lead", eventTime: new Date(Date.now() - 60_000), sendAfter: new Date(Date.now() - 60_000) })) });
      const queued = () => prisma.metaEvent.findMany({ where: { metaLeadId: { in: four } } });
      const refuse = (message: string, error_subcode: number) => () => new Response(JSON.stringify({ error: { message, code: 100, error_subcode, fbtrace_id: "NO" } }), { status: 400 });
      await capi.resumeCapi();
      reply = refuse("Unsupported post request. Object with ID '9900001' does not exist, cannot be loaded due to missing permissions, or does not support this operation", 33);
      let asked = sent.length;
      expect(await capi.sendDue(soon())).toEqual({ sent: 0, failed: 0, retry: 4, off: false });
      expect(sent.length).toBe(asked + 1);
      expect((await queued()).map((e) => `${e.status}:${e.attempts}`)).toEqual(four.map(() => "pending:0"));
      expect((await capi.capiSettings()).lastError).toContain("מערך הנתונים");
      asked = sent.length;
      expect(await capi.sendDue(soon(300_000))).toEqual({ sent: 0, failed: 0, retry: 0, off: false });
      expect(sent.length).toBe(asked);
      // refused alike for every event, without saying why: the first three alone are refused just the same, so it isn't the events
      await capi.resumeCapi();
      reply = refuse("Invalid parameter", 2804050);
      asked = sent.length;
      expect(await capi.sendDue(soon())).toEqual({ sent: 0, failed: 0, retry: 4, off: false });
      expect(sent.length).toBe(asked + 1 + 3);
      expect((await queued()).map((e) => `${e.status}:${e.attempts}`)).toEqual(four.map(() => "pending:0"));
      // fixed: saving the settings sends them at once, in one request
      reply = () => ok("OK5");
      await capi.saveCapi({ enabled: true, datasetId: "9900001", token: null, clearToken: false });
      expect(await capi.sendDue(soon())).toEqual({ sent: 4, failed: 0, retry: 0, off: false });
      expect((await queued()).every((e) => e.status === "sent" && e.trace === "OK5")).toBe(true);

      // the campaign's numbers: what Meta spent and counted, next to what happened to its clients here
      const today = new Date(`${report.dayKey(new Date())}T00:00:00Z`);
      const yesterday = new Date(today.getTime() - 86400_000);
      await prisma.metaAdDay.createMany({
        data: [
          { adId: AD, date: yesterday, campaignId: CAMPAIGN, accountId: "act_777", spend: 10000, impressions: 3000, clicks: 40, leads: 2 },
          { adId: AD, date: today, campaignId: CAMPAIGN, accountId: "act_777", spend: 12550, impressions: 3500, clicks: 51, leads: 1 },
        ],
      });
      const range = report.rangeOf("30");
      const n = (await report.campaignNumbers(range)).by.get(CAMPAIGN)!;
      expect(n).toEqual({ spend: 22550, impressions: 6500, clicks: 91, metaLeads: 3, leads: 2, meetings: 2, held: 2, won: 1, lost: 0 });
      const d = await report.campaignDetail(CAMPAIGN, range);
      expect(d.total).toEqual(n);
      expect(d.byAd.get(AD)).toEqual(n);
      expect(d.days.get(report.dayKey(new Date()))).toEqual({ spend: 12550, metaLeads: 1, leads: 2 });
      expect(d.days.get(yesterday.toISOString().slice(0, 10))).toMatchObject({ spend: 10000, metaLeads: 2 });
    } finally {
      vi.unstubAllGlobals();
      await prisma.setting.deleteMany({ where: { key: { in: ["meta.capi", "meta.capi.state"] } } });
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
});
