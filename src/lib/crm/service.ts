// CRM rules in one place. Every change goes through a Recorder so it can be undone from the toast.
import type { Tx } from "@/lib/db";
import { prisma } from "@/lib/db";
import type { Recorder } from "@/lib/undo";
import { meetingClient, MS, OPEN_STATUSES, ST, taskState, type LeadStatus, type MeetingStatus, type TaskState } from "./constants";
import { HOUR, WD, addDays, at, fD, fT, nextWorkday, relTime, sameDay, sod } from "./dates";
import { getLists } from "@/lib/lists";
import { leadStatusName, type ExtraStatus } from "./extraStatus";
import { defaultLeadOwner } from "@/lib/settings";

type By = { id: string; name: string };

/** Statuses the queue brings back when their time comes ("new" leads are always in it, "meet" waits for the meeting). */
const FOLLOW_UP: LeadStatus[] = ["process", "noans", "follow", "resched", "held"];

/** Serializes changes to one lead: a double tap or two people at once wait for each other instead of overwriting. */
async function lockLead(tx: Tx, leadId: string) {
  await tx.$queryRaw`SELECT id FROM "Lead" WHERE id = ${leadId} FOR UPDATE`;
}
/** Locks a meeting and its lead, always the lead first, so two changes from different screens can't deadlock. */
async function lockMeeting(tx: Tx, meetingId: string) {
  const pre = await tx.meeting.findUnique({ where: { id: meetingId }, select: { leadId: true } });
  if (pre?.leadId) await lockLead(tx, pre.leadId);
  await tx.$queryRaw`SELECT id FROM "Meeting" WHERE id = ${meetingId} FOR UPDATE`;
}

export async function addActivity(
  tx: Tx,
  rec: Recorder,
  leadId: string,
  a: { kind: string; text: string; direction?: string | null; file?: string | null; auto?: string | null; tags?: string[]; userId?: string | null },
) {
  const row = await tx.activity.create({ data: { leadId, kind: a.kind, text: a.text, direction: a.direction ?? null, file: a.file ?? null, auto: a.auto ?? null, tags: a.tags ?? [], userId: a.userId ?? null } });
  rec.created("activity", row.id);
  await rec.before("lead", leadId, ["lastActivityAt"]);
  await tx.lead.update({ where: { id: leadId }, data: { lastActivityAt: new Date() } });
  return row;
}

export async function addTask(tx: Tx, rec: Recorder, t: { leadId?: string | null; userId: string; title: string; dueAt: Date; auto?: string | null; createdById?: string | null }) {
  const row = await tx.task.create({ data: { leadId: t.leadId ?? null, userId: t.userId, title: t.title, dueAt: t.dueAt, auto: t.auto ?? null, createdById: t.createdById ?? null } });
  rec.created("task", row.id);
  return row;
}

/**
 * A task written by hand on a client takes the place of that person's open tasks on the same client, so the card,
 * the task list and the reminders show only the newest. The client's "מתי לחזור" moves to it too (while the
 * client is being followed up, not when a meeting is set or the client is closed).
 */
export async function addLeadTask(tx: Tx, rec: Recorder, t: { leadId: string; userId: string; title: string; dueAt: Date; createdById: string }) {
  const older = await tx.task.findMany({ where: { leadId: t.leadId, userId: t.userId, done: false }, select: { id: true, title: true } });
  for (const o of older) {
    await rec.before("task", o.id, ["done", "doneAt", "voided"]);
    await tx.task.update({ where: { id: o.id }, data: { done: true, doneAt: new Date(), voided: true } });
  }
  const row = await addTask(tx, rec, t);
  const lead = await tx.lead.findUnique({ where: { id: t.leadId }, select: { status: true, ownerId: true } });
  if (lead && (FOLLOW_UP as string[]).includes(lead.status) && (!lead.ownerId || lead.ownerId === t.userId)) await setLead(tx, rec, t.leadId, { nextAt: t.dueAt });
  await addActivity(tx, rec, t.leadId, {
    kind: "task",
    text: `משימה חדשה: ${t.title}`,
    auto: older.length ? `במקום ${older.length === 1 ? `״${older[0].title}״` : `${older.length} משימות קודמות`}` : null,
    userId: t.createdById,
  });
  return row;
}

/** Closes the lead's open automatic reminders (all of them, or only some kinds). Tasks people wrote by hand stay. */
async function voidAutoTasks(tx: Tx, rec: Recorder, leadId: string, kinds?: string[]) {
  const open = await tx.task.findMany({ where: { leadId, done: false, auto: kinds ? { in: kinds } : { not: null } } });
  for (const t of open) {
    await rec.before("task", t.id, ["done", "doneAt", "voided"]);
    await tx.task.update({ where: { id: t.id }, data: { done: true, doneAt: new Date(), voided: true } });
  }
}

async function closeOpenTasks(tx: Tx, rec: Recorder, leadId: string) {
  await voidAutoTasks(tx, rec, leadId);
}

/**
 * `opts.sub`: a status a manager added, standing on `st`. Any other change of status takes it off, so an added
 * status never outlives the built-in one it stands on.
 */
export async function setLeadStatus(tx: Tx, rec: Recorder, leadId: string, st: LeadStatus, by: string | null, opts: { auto?: string; reason?: string | null; sub?: ExtraStatus | null } = {}) {
  const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId } });
  const reason = st === "lost" ? (opts.reason ?? lead.lostReason) : null;
  const sub = opts.sub && opts.sub.base === st ? opts.sub : null;
  if (lead.status === st && (lead.subStatus ?? null) === (sub?.id ?? null) && (st !== "lost" || reason === lead.lostReason)) return;
  await rec.before("lead", leadId, ["status", "subStatus", "lostReason", "closedAt"]);
  await tx.lead.update({
    where: { id: leadId },
    data: { status: st, subStatus: sub?.id ?? null, lostReason: reason, closedAt: st === "won" ? new Date() : lead.status === "won" ? null : lead.closedAt },
  });
  const extras = lead.subStatus || sub ? (await getLists()).leadExtra : [];
  const from = leadStatusName(lead.status, lead.subStatus, extras);
  const to = sub?.name ?? ST[st].l;
  if (from === to && (st !== "lost" || reason === lead.lostReason)) return;
  await addActivity(tx, rec, leadId, {
    kind: "status",
    text: `הסטטוס השתנה מ״${from}״ ל״${to}״` + (st === "lost" && reason && reason !== to ? `. סיבה: ${reason}` : ""),
    auto: opts.auto ?? null,
    userId: opts.auto ? null : by,
  });
  // a signed deal needs no more call-back reminders
  if (st === "won") await closeOpenTasks(tx, rec, leadId);
}

async function setLead(tx: Tx, rec: Recorder, leadId: string, data: { nextAt?: Date | null; attempts?: number; ownerId?: string | null }) {
  await rec.before("lead", leadId, Object.keys(data));
  await tx.lead.update({ where: { id: leadId }, data });
}

// ---------------------------------------------------------------- assignment

/**
 * Hands out leads automatically: each time, the person with the fewest new leads this week,
 * counting the ones already handed out in this batch (so a batch is spread evenly too).
 */
export async function autoOwnerPicker(tx: Tx): Promise<() => string | null> {
  const people = await tx.user.findMany({ where: { autoAssign: true, active: true, deletedAt: null }, select: { id: true }, orderBy: { createdAt: "asc" } });
  const since = addDays(new Date(), -7);
  const counts = people.length ? await tx.lead.groupBy({ by: ["ownerId"], where: { ownerId: { in: people.map((p) => p.id) }, createdAt: { gte: since } }, _count: { _all: true } }) : [];
  const load = new Map(people.map((p) => [p.id, counts.find((c) => c.ownerId === p.id)?._count._all ?? 0]));
  return () => {
    let best: string | null = null;
    for (const [id, n] of load) if (best === null || n < (load.get(best) ?? 0)) best = id;
    if (best) load.set(best, (load.get(best) ?? 0) + 1);
    return best;
  };
}

/** The person with the fewest new leads this week, among those who get leads automatically. */
export async function pickAutoOwner(tx: Tx): Promise<string | null> {
  return (await autoOwnerPicker(tx))();
}

/** A new client's manager: the default one from the settings, or else the automatic distribution. */
export async function newLeadOwner(tx: Tx): Promise<string | null> {
  return (await defaultLeadOwner(tx)) ?? (await pickAutoOwner(tx));
}

/** Keeps who got the lead and when, for "leads received" in the performance numbers. */
async function recordAssignment(tx: Tx, rec: Recorder, leadId: string, userId: string, byId: string | null) {
  const row = await tx.leadAssignment.create({ data: { leadId, userId, byId } });
  rec.created("leadAssignment", row.id);
}

export async function assignLead(tx: Tx, rec: Recorder, leadId: string, ownerId: string | null, by: By | null) {
  const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId } });
  if (lead.ownerId === ownerId) return;
  const owner = ownerId ? await tx.user.findUnique({ where: { id: ownerId }, select: { name: true } }) : null;
  await setLead(tx, rec, leadId, { ownerId });
  if (ownerId) await recordAssignment(tx, rec, leadId, ownerId, by?.id ?? null);
  // the new owner also gets the lead's open tasks
  if (ownerId) {
    const open = await tx.task.findMany({ where: { leadId, done: false, userId: lead.ownerId ?? undefined } });
    for (const t of open) {
      await rec.before("task", t.id, ["userId"]);
      await tx.task.update({ where: { id: t.id }, data: { userId: ownerId } });
    }
  }
  await addActivity(tx, rec, leadId, { kind: "status", text: owner ? `הלקוח שויך ל${owner.name}` : "השיוך הוסר", userId: by?.id ?? null });
}

// ---------------------------------------------------------------- new leads

export type NewLeadInput = {
  name: string;
  phone: string; // E.164
  email?: string | null;
  source: string;
  projectId?: string | null;
  /** "default": the default client manager from the settings (or the distribution, if none); "auto": the distribution */
  owner?: string | "auto" | "default" | null;
  consent?: boolean;
  campaign?: string | null;
  page?: string | null;
  payload?: unknown;
  externalId?: string | null;
  /** the number came in a digit short or long: kept so the lead is not lost, and the card says to check it */
  phoneSuspect?: boolean;
};

/** Creates a lead, or adds the inquiry to the existing lead with the same phone number. */
export async function createOrMergeLead(
  tx: Tx,
  rec: Recorder,
  input: NewLeadInput,
  by: By | null,
): Promise<{ leadId: string; duplicate: boolean; ownerName: string | null; ownerId: string | null }> {
  const existing = await tx.lead.findUnique({ where: { phone: input.phone }, include: { owner: { select: { name: true, active: true, deletedAt: true } } } });
  const inquiry = { source: input.source, projectId: input.projectId ?? null, campaign: input.campaign ?? null, page: input.page ?? null, payload: (input.payload ?? undefined) as never, externalId: input.externalId ?? null };
  if (existing) {
    await lockLead(tx, existing.id);
    const iq = await tx.inquiry.create({ data: { leadId: existing.id, ...inquiry } });
    rec.created("inquiry", iq.id);
    await addActivity(tx, rec, existing.id, { kind: "in", text: `פנייה חוזרת מאותו טלפון. מקור: ${input.source}`, auto: "לא נוצר לקוח כפול", userId: by?.id ?? null });
    // agreed to marketing messages this time
    if (input.consent && !existing.consent) {
      await rec.before("lead", existing.id, ["consent", "consentAt", "consentFrom"]);
      await tx.lead.update({ where: { id: existing.id }, data: { consent: true, consentAt: new Date(), consentFrom: `בפנייה חוזרת (מקור: ${input.source})` } });
    }
    let ownerId = existing.ownerId;
    let ownerName = existing.owner?.name ?? null;
    if (existing.status === "lost") {
      await setLeadStatus(tx, rec, existing.id, "new", by?.id ?? null, { auto: "הלקוח פנה שוב, ולכן חזר ל״חדש״" });
      await setLead(tx, rec, existing.id, { attempts: 0, nextAt: null });
      // whoever had the lead before may have left
      if (!existing.owner || !existing.owner.active || existing.owner.deletedAt) {
        const next = await newLeadOwner(tx);
        if (next) {
          await assignLead(tx, rec, existing.id, next, by);
          ownerId = next;
          ownerName = (await tx.user.findUnique({ where: { id: next }, select: { name: true } }))?.name ?? null;
        }
      }
    }
    return { leadId: existing.id, duplicate: true, ownerName, ownerId };
  }
  const ownerId = input.owner === "default" ? await newLeadOwner(tx) : input.owner === "auto" ? await pickAutoOwner(tx) : (input.owner ?? null);
  const owner = ownerId ? await tx.user.findUnique({ where: { id: ownerId }, select: { name: true } }) : null;
  const lead = await tx.lead.create({
    data: {
      name: input.name.trim(),
      phone: input.phone,
      email: input.email?.trim() || null,
      source: input.source,
      projectId: input.projectId ?? null,
      ownerId,
      consent: !!input.consent,
      ...(input.consent ? { consentAt: new Date(), consentFrom: by ? `סומן כשהלקוח נוסף ידנית (מקור: ${input.source})` : `בפנייה (מקור: ${input.source})` } : {}),
      createdById: by?.id ?? null,
      inquiries: { create: inquiry },
    },
  });
  rec.created("lead", lead.id);
  // a conversation this number already had on the business WhatsApp, waiting under "לא משויכים", joins the new card
  await tx.waChat.updateMany({ where: { phone: input.phone, leadId: null }, data: { leadId: lead.id } });
  if (ownerId) await recordAssignment(tx, rec, lead.id, ownerId, by?.id ?? null);
  await addActivity(tx, rec, lead.id, {
    kind: "in",
    text: by ? `לקוח חדש נוסף ידנית. מקור: ${input.source}` : `לקוח חדש נכנס. מקור: ${input.source}`,
    auto: [owner ? `שויך ל${owner.name}` : null, input.phoneSuspect ? "מספר הטלפון לא נראה תקין (חסרה או מיותרת ספרה), כדאי לבדוק" : null].filter(Boolean).join(". ") || null,
    userId: by?.id ?? null,
  });
  return { leadId: lead.id, duplicate: false, ownerName: owner?.name ?? null, ownerId };
}

// ---------------------------------------------------------------- call outcomes

/** A call with no answer: counts the attempt and schedules a retry (in two hours, or the next working day after three tries). */
export async function logNoAnswer(tx: Tx, rec: Recorder, leadId: string, by: By, opts: { park?: boolean } = {}): Promise<string> {
  await lockLead(tx, leadId);
  const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId } });
  const attempts = lead.attempts + 1;
  const later = attempts >= 3;
  const retry = later ? at(nextWorkday(), 10) : new Date(Date.now() + 2 * HOUR);
  const when = later ? "ביום העבודה הבא" : "בעוד שעתיים";
  await setLead(tx, rec, leadId, { attempts, nextAt: retry });
  await addActivity(tx, rec, leadId, { kind: "miss", text: `שיחה יוצאת: אין מענה (ניסיון ${attempts})`, auto: `תזכורת לנסות שוב ${when}`, userId: by.id });
  // only the newest reminder stays open; a call the client asked for on WhatsApp was tried
  await voidAutoTasks(tx, rec, leadId, ["retry", "callback", "callnow"]);
  await addTask(tx, rec, { leadId, userId: lead.ownerId ?? by.id, title: `לנסות שוב להתקשר ל${lead.name}`, dueAt: retry, auto: "retry", createdById: by.id });
  const first = lead.name.split(/\s+/)[0];
  // a lead with a meeting or after one keeps its status: only early leads become "אין מענה" by themselves
  const early = lead.status === "new" || lead.status === "process";
  if (opts.park) await setLeadStatus(tx, rec, leadId, "noans", by.id);
  else if (later && early) await setLeadStatus(tx, rec, leadId, "noans", by.id, { auto: "אחרי 3 ניסיונות בלי מענה" });
  else if (lead.status === "new") await setLeadStatus(tx, rec, leadId, "process", by.id, { auto: "עודכן אוטומטית מהשיחה" });
  if (attempts === 3) return `תועד: אין מענה (ניסיון 3). כדאי לשלוח ל${first} וואטסאפ ״ניסינו להשיג אותך״. ננסה שוב ביום העבודה הבא`;
  if (later) return `תועד: אין מענה (ניסיון ${attempts}). ננסה שוב ביום העבודה הבא`;
  return `תועד: אין מענה (ניסיון ${attempts} מתוך 3). נזכיר לך לנסות שוב בעוד שעתיים`;
}

export async function logCallback(tx: Tx, rec: Recorder, leadId: string, by: By, when: Date, label: string): Promise<string> {
  await lockLead(tx, leadId);
  const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId } });
  await addActivity(tx, rec, leadId, { kind: "call", text: `שיחה יוצאת: היה מענה. לחזור ${label}`, userId: by.id });
  // an answered call starts the count of unanswered ones again
  await setLead(tx, rec, leadId, lead.attempts ? { nextAt: when, attempts: 0 } : { nextAt: when });
  // the client was reached: earlier reminders, a call asked for on WhatsApp, and a check whether to close are done
  await voidAutoTasks(tx, rec, leadId, ["retry", "callback", "callnow", "closecheck"]);
  await addTask(tx, rec, { leadId, userId: lead.ownerId ?? by.id, title: `לחזור ל${lead.name}`, dueAt: when, auto: "callback", createdById: by.id });
  if (lead.status === "new" || lead.status === "noans") await setLeadStatus(tx, rec, leadId, "process", by.id, { auto: "עודכן אוטומטית מהשיחה" });
  return `נשמר: לחזור ל${lead.name.split(/\s+/)[0]} ${label}. תופיע לך תזכורת`;
}

export async function logLost(tx: Tx, rec: Recorder, leadId: string, by: By, reason: string | null, fromCall: boolean, sub?: ExtraStatus | null): Promise<string> {
  await lockLead(tx, leadId);
  const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId } });
  if (fromCall) await addActivity(tx, rec, leadId, { kind: "call", text: "שיחה יוצאת: היה מענה", userId: by.id });
  if (fromCall && lead.attempts) await setLead(tx, rec, leadId, { attempts: 0 });
  await setLeadStatus(tx, rec, leadId, "lost", by.id, { reason, sub });
  await closeOpenTasks(tx, rec, leadId);
  // meetings of a lead that is not relevant any more are cancelled, so nobody calls to confirm them
  const future = await tx.meeting.findMany({ where: { leadId, status: "set", startAt: { gte: new Date() } } });
  for (const m of future) {
    await rec.before("meeting", m.id, ["status", "subStatus", "confirmed"]);
    await tx.meeting.update({ where: { id: m.id }, data: { status: "cancel", subStatus: null, confirmed: false } });
    await addActivity(tx, rec, leadId, { kind: "meeting", text: `הפגישה של ${meetingWhen(m.startAt)} בוטלה`, auto: "הלקוח סומן ״לא רלוונטי״", userId: by.id });
  }
  const cancelled = future.length === 0 ? "" : future.length === 1 ? ". הפגישה שנקבעה בוטלה" : `. ${future.length} פגישות שנקבעו בוטלו`;
  return sub ? `סומן ״${sub.name}״${cancelled}` : `סומן ״לא רלוונטי״${reason ? `: ${reason}` : ""}${cancelled}`;
}

// ---------------------------------------------------------------- meetings

export function meetingWhen(d: Date): string {
  return `${WD[d.getDay()]} ${fD(d)} בשעה ${fT(d)}`;
}

export async function bookMeeting(tx: Tx, rec: Recorder, leadId: string, by: By, m: { start: Date; place: string; direct: boolean; hostId?: string | null }) {
  await lockLead(tx, leadId);
  const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId } });
  const hostId = m.hostId ?? by.id;
  const meeting = await tx.meeting.create({ data: { leadId, projectId: lead.projectId, startAt: m.start, place: m.place, status: "set", setById: by.id, hostId } });
  rec.created("meeting", meeting.id);
  if (!m.direct) await addActivity(tx, rec, leadId, { kind: "call", text: "שיחה יוצאת: היה מענה", userId: by.id });
  await addActivity(tx, rec, leadId, { kind: "meeting", text: `נקבעה פגישה ל${meetingWhen(m.start)}, ${m.place}`, userId: by.id });
  await setLead(tx, rec, leadId, lead.attempts ? { nextAt: m.start, attempts: 0 } : { nextAt: m.start });
  // a signed deal stays signed: a meeting after it (signing, handover) doesn't change the lead
  if (lead.status !== "won") await setLeadStatus(tx, rec, leadId, "meet", by.id, { auto: "עודכן אוטומטית מהפגישה" });
  await closeOpenTasks(tx, rec, leadId);
  // whoever meets the client manages the client from now on; the one who booked stays recorded as having set the meeting
  if (hostId !== lead.ownerId) await assignLead(tx, rec, leadId, hostId, by);
  return meeting;
}

export async function moveMeeting(tx: Tx, rec: Recorder, meetingId: string, by: By, start: Date) {
  await lockMeeting(tx, meetingId);
  const m = await tx.meeting.findUniqueOrThrow({ where: { id: meetingId }, include: { lead: { select: { status: true } } } });
  await rec.before("meeting", meetingId, ["startAt", "status", "subStatus", "confirmed"]);
  await tx.meeting.update({ where: { id: meetingId }, data: { startAt: start, status: "set", subStatus: null, confirmed: false } });
  if (!m.leadId || !m.lead) return; // a meeting without a lead has no card to update
  await addActivity(tx, rec, m.leadId, { kind: "meeting", text: `הפגישה הועברה ל${meetingWhen(start)}`, userId: by.id });
  await setLead(tx, rec, m.leadId, { nextAt: start });
  if (m.lead.status !== "won") await setLeadStatus(tx, rec, m.leadId, "meet", by.id, { auto: "עודכן אוטומטית מהפגישה" });
  // the new date replaces the reminder to reschedule
  await voidAutoTasks(tx, rec, m.leadId, ["resched"]);
}

export async function confirmMeeting(tx: Tx, rec: Recorder, meetingId: string, by: By, confirmed: boolean) {
  await lockMeeting(tx, meetingId);
  const m = await tx.meeting.findUniqueOrThrow({ where: { id: meetingId } });
  if (m.confirmed === confirmed) return;
  await rec.before("meeting", meetingId, ["confirmed"]);
  await tx.meeting.update({ where: { id: meetingId }, data: { confirmed } });
  if (m.leadId) await addActivity(tx, rec, m.leadId, { kind: "meeting", text: confirmed ? `ההגעה לפגישה של ${meetingWhen(m.startAt)} אושרה` : "אישור ההגעה בוטל", userId: by.id });
}

/**
 * Changes a meeting's status and keeps its lead, if it has one, in step: held → "התקיימה פגישה" with a follow-up call,
 * cancelled → "לתאם מחדש" with a task. A signed deal is never moved back, and a lead marked not relevant stays that way.
 */
/** `sub`: a status a manager added, standing on `st`. Choosing any built-in one takes it off. */
export async function setMeetingStatus(tx: Tx, rec: Recorder, meetingId: string, st: MeetingStatus, by: By, sub: ExtraStatus | null = null): Promise<string> {
  await lockMeeting(tx, meetingId);
  const m = await tx.meeting.findUniqueOrThrow({ where: { id: meetingId }, include: { lead: true } });
  const subId = sub && sub.base === st ? sub.id : null;
  const first = meetingClient(m).split(/\s+/)[0];
  if (m.status === st) {
    if ((m.subStatus ?? null) === subId) return "";
    // the same built-in status, only the added one changes: nothing else follows from it
    await rec.before("meeting", meetingId, ["subStatus"]);
    await tx.meeting.update({ where: { id: meetingId }, data: { subStatus: subId } });
    const name = sub && subId ? sub.name : (await getLists()).meeting[st === "set" && m.confirmed ? "confirmed" : st];
    if (m.leadId) await addActivity(tx, rec, m.leadId, { kind: "meeting", text: `הפגישה של ${meetingWhen(m.startAt)} סומנה ״${name}״`, userId: by.id });
    return (m.leadId || m.clientName ? `הפגישה עם ${first}` : "הפגישה") + ` סומנה ״${name}״`;
  }
  await rec.before("meeting", meetingId, ["status", "subStatus", "confirmed"]);
  await tx.meeting.update({ where: { id: meetingId }, data: { status: st, subStatus: subId, confirmed: st === "set" ? m.confirmed : false } });
  if (!m.leadId || !m.lead) return (m.clientName ? `הפגישה עם ${first}` : "הפגישה") + ` סומנה ״${subId && sub ? sub.name : MS[st].l}״`;
  const lead = m.lead;
  const names = (await getLists()).meeting;
  const shown = subId && sub ? sub.name : null;
  const word = subId && sub ? `סומנה ״${sub.name}״` : st === "held" ? "התקיימה" : st === "cancel" ? "בוטלה" : st === "set" ? "נקבעה מחדש" : `סומנה ״${names[st]}״`;
  await addActivity(tx, rec, lead.id, { kind: "meeting", text: `הפגישה של ${meetingWhen(m.startAt)} ${word}`, userId: by.id });
  // the reminder from the earlier outcome no longer applies (a reversed "held" or "cancel" leaves nothing behind)
  await voidAutoTasks(tx, rec, lead.id, ["follow", "resched"]);
  if (lead.status === "won") return `הפגישה עם ${first} סומנה ״${shown ?? MS[st].l}״. העסקה נשארת סגורה`;
  if (st === "held") {
    await setLeadStatus(tx, rec, lead.id, "held", by.id, { auto: "עודכן אוטומטית מהפגישה" });
    let d = addDays(sod(new Date()), 3);
    while (d.getDay() === 5 || d.getDay() === 6) d = addDays(d, 1);
    const due = at(d, 10);
    await addTask(tx, rec, { leadId: lead.id, userId: lead.ownerId ?? m.setById ?? by.id, title: `שיחת המשך עם ${lead.name} אחרי הפגישה`, dueAt: due, auto: "follow", createdById: by.id });
    await setLead(tx, rec, lead.id, { nextAt: due });
    return `הפגישה עם ${first} סומנה ״${shown ?? "התקיימה"}״. נוספה שיחת המשך בעוד 3 ימים`;
  }
  if (st === "set") {
    await setLeadStatus(tx, rec, lead.id, "meet", by.id, { auto: "עודכן אוטומטית מהפגישה" });
    if (m.startAt > new Date()) await setLead(tx, rec, lead.id, { nextAt: m.startAt });
    return `הפגישה עם ${first} חזרה ל״${shown ?? MS.set.l}״`;
  }
  // cancelled, no-show, or to be rescheduled: the meeting did not take place, so the lead needs a new date
  const what = shown ? `הפגישה עם ${first} סומנה ״${shown}״` : st === "cancel" ? `הפגישה עם ${first} בוטלה` : `הפגישה עם ${first} סומנה ״${names[st]}״`;
  if (lead.status === "lost") return what;
  const other = await tx.meeting.count({ where: { leadId: lead.id, id: { not: m.id }, status: "set", startAt: { gte: new Date() } } });
  if (!other) {
    await setLeadStatus(tx, rec, lead.id, "resched", by.id, { auto: "עודכן אוטומטית מהפגישה" });
    const due = at(nextWorkday(), 10);
    await addTask(tx, rec, { leadId: lead.id, userId: lead.ownerId ?? m.setById ?? by.id, title: `לתאם מחדש פגישה עם ${lead.name}`, dueAt: due, auto: "resched", createdById: by.id });
    await setLead(tx, rec, lead.id, { nextAt: due });
    return `${what}. הלקוח עבר ל״לתאם מחדש״ ונוצרה משימה`;
  }
  return what;
}

// ---------------------------------------------------------------- tasks

export async function setTaskDone(tx: Tx, rec: Recorder, taskId: string, done: boolean, by: By) {
  const t = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
  if (t.done === done && !t.voided) return t;
  await rec.before("task", taskId, ["done", "doneAt", "voided", "status"]);
  const row = await tx.task.update({ where: { id: taskId }, data: { done, doneAt: done ? new Date() : null, voided: false, status: "open" } });
  if (done && t.leadId) await addActivity(tx, rec, t.leadId, { kind: "task", text: `בוצעה משימה: ${t.title}`, userId: by.id });
  return row;
}

/** פתוחה, בטיפול, הושלמה or בוטלה. A cancelled task is closed without counting as done. */
export async function setTaskState(tx: Tx, rec: Recorder, taskId: string, state: TaskState, by: By) {
  const t = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
  if (taskState(t) === state) return t;
  if (state === "done") return setTaskDone(tx, rec, taskId, true, by);
  await rec.before("task", taskId, ["done", "doneAt", "voided", "status"]);
  if (state === "cancel") {
    const row = await tx.task.update({ where: { id: taskId }, data: { done: true, doneAt: new Date(), voided: true, status: "open" } });
    if (t.leadId) await addActivity(tx, rec, t.leadId, { kind: "task", text: `בוטלה משימה: ${t.title}`, userId: by.id });
    return row;
  }
  return tx.task.update({ where: { id: taskId }, data: { done: false, doneAt: null, voided: false, status: state } });
}

// ---------------------------------------------------------------- the call queue

export type QueueItem = { leadId: string; why: string; late: boolean; meetingId?: string };

/** Who to call now, in order: new leads, callbacks that are due, then the next working day's meetings to confirm. */
export async function buildQueue(userId: string, now = new Date()): Promise<QueueItem[]> {
  const endOfToday = addDays(sod(now), 1);
  const tomorrow = endOfToday;
  // on Thursday this covers Friday's meetings as well as Sunday's
  const confirmUntil = addDays(sod(nextWorkday(now)), 1);
  const [asked, fresh, due, meetings] = await Promise.all([
    // clients who asked on WhatsApp to be called now come first
    prisma.task.findMany({ where: { userId, auto: "callnow", done: false, leadId: { not: null } }, orderBy: { dueAt: "asc" }, select: { leadId: true, dueAt: true } }),
    prisma.lead.findMany({ where: { ownerId: userId, status: "new" }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true } }),
    prisma.lead.findMany({
      // a lead with no date to come back to is due now, so it never drops out of the queue
      where: { ownerId: userId, status: { in: FOLLOW_UP }, OR: [{ nextAt: { lt: endOfToday } }, { nextAt: null }] },
      orderBy: [{ nextAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
      select: { id: true, status: true, nextAt: true },
    }),
    prisma.meeting.findMany({
      where: { setById: userId, status: "set", confirmed: false, leadId: { not: null }, startAt: { gte: tomorrow, lt: confirmUntil } },
      orderBy: { startAt: "asc" },
      select: { id: true, leadId: true, startAt: true },
    }),
  ]);
  const q: QueueItem[] = [];
  const seen = new Set<string>();
  for (const t of asked) {
    if (!t.leadId || seen.has(t.leadId)) continue;
    seen.add(t.leadId);
    q.push({ leadId: t.leadId, why: `ביקשו בוואטסאפ שנתקשר עכשיו (${relTime(t.dueAt, now)})`, late: now.getTime() - t.dueAt.getTime() > 15 * 60_000 });
  }
  for (const l of fresh) {
    seen.add(l.id);
    q.push({ leadId: l.id, why: `לקוח חדש. נכנס ${relTime(l.createdAt, now)}`, late: now.getTime() - l.createdAt.getTime() > 2 * HOUR });
  }
  for (const l of due) {
    if (seen.has(l.id)) continue;
    seen.add(l.id);
    const late = !!l.nextAt && sod(l.nextAt) < sod(now);
    const why =
      l.status === "resched" ? "הפגישה בוטלה. צריך לקבוע מועד חדש" : l.status === "held" || l.status === "follow" ? "אחרי פגישה. לבדוק איך מתקדמים" : l.status === "noans" ? "לא היה מענה בפעם הקודמת. לנסות שוב" : "הגיע הזמן לחזור, כמו שסוכם";
    q.push({ leadId: l.id, why: why + (late && l.nextAt ? ` (מאז ${fD(l.nextAt)})` : ""), late });
  }
  for (const m of meetings) {
    if (!m.leadId || seen.has(m.leadId)) continue;
    seen.add(m.leadId);
    const word = sameDay(m.startAt, tomorrow) ? "מחר" : "ב" + WD[m.startAt.getDay()];
    q.push({ leadId: m.leadId, why: `לאשר הגעה לפגישה ${word} ב-${fT(m.startAt)}`, late: false, meetingId: m.id });
  }
  return q;
}
