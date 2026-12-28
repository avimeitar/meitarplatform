"use server";

import { sendToUser } from "@/lib/push";
import { joinCars, MAX_CARS, splitCars } from "@/lib/crm/cars";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { run, type ActionResult } from "@/lib/action";
import { audit } from "@/lib/audit";
import { isLeadStatus, isMeetingState, isMeetingStatus, isTaskState, meetingClient, OFFICE, type LeadStatus, type MeetingStatus } from "@/lib/crm/constants";
import { extraId } from "@/lib/crm/extraStatus";
import { getLists } from "@/lib/lists";
import { LATER, laterDate, laterLabel, type LaterKey } from "@/lib/crm/dates";
import * as crm from "@/lib/crm/service";
import { prisma } from "@/lib/db";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { leadScope } from "@/lib/crm/views";
import { stopFlow } from "@/lib/flows";
import { ActionError, can, requestIp, requireActionUser, type CurrentUser } from "@/lib/session";
import { defaultMeetingHost } from "@/lib/settings";
import { withUndo } from "@/lib/undo";

const by = (u: CurrentUser) => ({ id: u.id, name: u.name });

function refresh() {
  revalidatePath("/", "layout");
}

async function leadFor(u: CurrentUser, leadId: string) {
  const lead = await prisma.lead.findUnique({ where: { id: String(leadId) } });
  if (!lead) throw new ActionError("הלקוח לא נמצא. אולי הוא נמחק.");
  if (!can(u, "leads.view_all") && lead.ownerId !== u.id) throw new ActionError("אין לך גישה ללקוח הזה");
  return lead;
}

async function meetingFor(u: CurrentUser, meetingId: string) {
  const m = await prisma.meeting.findUnique({ where: { id: String(meetingId) }, include: { lead: true } });
  if (!m) throw new ActionError("הפגישה לא נמצאה");
  const mine = m.setById === u.id || m.hostId === u.id || m.lead?.ownerId === u.id;
  if (!mine && !can(u, "meetings.manage_all")) throw new ActionError("אפשר לעדכן רק פגישות שלך");
  if (!can(u, "leads.view_all") && !mine) throw new ActionError("אין לך גישה לפגישה הזו");
  return m;
}

function parseSlot(day: string, time: string): Date {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day));
  const t = /^(\d{1,2}):(\d{2})$/.exec(String(time));
  if (!d || !t) throw new ActionError("צריך לבחור יום ושעה");
  const start = new Date(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]);
  if (Number.isNaN(start.getTime())) throw new ActionError("צריך לבחור יום ושעה");
  if (start.getDay() === 6) throw new ActionError("שבת לא מתאימה לפגישות. אפשר לבחור יום אחר.");
  if (start.getTime() < Date.now() - 5 * 60_000) throw new ActionError("המועד שנבחר כבר עבר. אפשר לבחור מועד אחר.");
  return start;
}

// ---------------------------------------------------------------- new lead

const newLeadSchema = z.object({
  name: z.string().trim().min(2, "צריך לכתוב את השם של הלקוח").max(120),
  phone: z.string().trim().min(1, "צריך לכתוב מספר טלפון"),
  email: z.string().trim().max(200).optional().or(z.literal("")),
  projectId: z.string().min(1, "צריך לבחור פרויקט"),
  source: z.string().trim().min(1).max(60),
  owner: z.string().min(1),
  consent: z.boolean().optional(),
});

export async function createLeadAction(input: z.input<typeof newLeadSchema>): Promise<ActionResult<{ leadId: string; duplicate: boolean }>> {
  return run(async () => {
    const u = await requireActionUser("leads.create");
    const data = newLeadSchema.parse(input);
    const phone = normalizePhone(data.phone);
    if (!phone) throw new ActionError("המספר לא נראה תקין. צריך 10 ספרות, למשל 050-1234567", "phone");
    if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) throw new ActionError("האימייל לא נראה תקין", "email");
    const project = await prisma.project.findUnique({ where: { id: data.projectId } });
    if (!project) throw new ActionError("צריך לבחור פרויקט", "projectId");
    let owner: string | "auto" | "default" | null = u.id;
    if (data.owner === "auto" || data.owner === "default") owner = data.owner;
    else if (data.owner !== u.id) {
      if (!can(u, "leads.assign")) throw new ActionError("אין לך הרשאה לשייך לקוחות לאחרים", "owner");
      const target = await prisma.user.findFirst({ where: { id: data.owner, active: true, deletedAt: null } });
      if (!target) throw new ActionError("מנהל הלקוח שנבחר לא פעיל", "owner");
      owner = target.id;
    }
    const source = (await getLists()).sources.includes(data.source) ? data.source : "אחר";
    const { result, undoId } = await withUndo(u.id, "הוספת לקוח", (tx, rec) =>
      crm.createOrMergeLead(tx, rec, { name: data.name, phone, email: data.email || null, source, projectId: project.id, owner, consent: data.consent }, by(u)),
    );
    refresh();
    // someone who sees only their own leads isn't shown another agent's lead
    const hidden = result.duplicate && !can(u, "leads.view_all") && result.ownerId !== u.id;
    const message = hidden
      ? "הטלפון הזה כבר שייך ללקוח שמנוהל בידי מישהו אחר. הפנייה נוספה לכרטיס הקיים"
      : result.duplicate
        ? `הטלפון כבר קיים, ולכן הפנייה נוספה לכרטיס הקיים`
        : `הלקוח ${data.name} נשמר` + (result.ownerName ? (result.ownerName === u.name ? " אצלך" : ` ושויך ל${result.ownerName}`) : "");
    return { message, undoId: result.duplicate ? undefined : undoId, data: { leadId: hidden ? "" : result.leadId, duplicate: result.duplicate } };
  });
}

// ---------------------------------------------------------------- call outcomes

export async function noAnswerAction(leadId: string, park = false): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const lead = await leadFor(u, leadId);
    const { result, undoId } = await withUndo(u.id, "תיעוד שיחה בלי מענה", (tx, rec) => crm.logNoAnswer(tx, rec, lead.id, by(u), { park }));
    refresh();
    return { message: result, undoId };
  });
}

export async function callbackAction(leadId: string, later: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const lead = await leadFor(u, leadId);
    if (!(LATER as readonly string[]).includes(later)) throw new ActionError("צריך לבחור מתי לחזור");
    const k = later as LaterKey;
    const { result, undoId } = await withUndo(u.id, "תיעוד שיחה: לחזור אחר כך", (tx, rec) => crm.logCallback(tx, rec, lead.id, by(u), laterDate(k), laterLabel(k)));
    refresh();
    return { message: result, undoId };
  });
}

/** "לא רלוונטי": the reason is not required; one from the list is kept when it is given. */
export async function lostAction(leadId: string, reason: string | null, fromCall = true): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const lead = await leadFor(u, leadId);
    const r = reason && (await getLists()).reasons.some((x) => x.label === reason) ? reason : null;
    const { result, undoId } = await withUndo(u.id, "סימון ״לא רלוונטי״", (tx, rec) => crm.logLost(tx, rec, lead.id, by(u), r, fromCall));
    refresh();
    return { message: result, undoId };
  });
}

/** Every meeting is at the office. Returns what the screen needs for the WhatsApp message with the details. */
export async function bookMeetingAction(leadId: string, day: string, time: string, direct: boolean, hostId?: string | null): Promise<ActionResult<{ meetingId: string; startAt: string; hostName: string | null }>> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const lead = await leadFor(u, leadId);
    const start = parseSlot(day, time);
    // the meeting is with the person picked, else the one set for meetings, else whoever booked it
    const picked = hostId ? await prisma.user.findFirst({ where: { id: String(hostId), active: true, deletedAt: null }, select: { id: true } }) : null;
    if (hostId && !picked) throw new ActionError("מי שנבחר לפגישה לא פעיל במערכת", "host");
    const host = picked?.id ?? (await defaultMeetingHost()) ?? u.id;
    const { result: m, undoId } = await withUndo(u.id, "קביעת פגישה", (tx, rec) => crm.bookMeeting(tx, rec, lead.id, by(u), { start, place: OFFICE.place, direct, hostId: host }));
    refresh();
    const hostUser = m.hostId ? await prisma.user.findUnique({ where: { id: m.hostId }, select: { name: true } }) : null;
    const { dayLabel, fT } = await import("@/lib/crm/dates");
    const moved = m.hostId && m.hostId !== lead.ownerId && hostUser ? `. הלקוח עבר ל${hostUser.name}` : "";
    return { message: `הפגישה עם ${lead.name.split(/\s+/)[0]} נקבעה ל${dayLabel(start)} ב-${fT(start)}${moved}`, undoId, data: { meetingId: m.id, startAt: start.toISOString(), hostName: hostUser?.name ?? null } };
  });
}

export async function moveMeetingAction(meetingId: string, day: string, time: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const m = await meetingFor(u, meetingId);
    const start = parseSlot(day, time);
    const { undoId } = await withUndo(u.id, "העברת פגישה", (tx, rec) => crm.moveMeeting(tx, rec, m.id, by(u), start));
    refresh();
    const { dayLabel, fT } = await import("@/lib/crm/dates");
    return { message: `הפגישה הועברה ל${dayLabel(start)} ב-${fT(start)}`, undoId };
  });
}

export async function confirmMeetingAction(meetingId: string, confirmed: boolean): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const m = await meetingFor(u, meetingId);
    const { undoId } = await withUndo(u.id, confirmed ? "אישור הגעה" : "ביטול אישור הגעה", (tx, rec) => crm.confirmMeeting(tx, rec, m.id, by(u), confirmed));
    refresh();
    return { message: confirmed ? (m.lead || m.clientName ? `סומן: ההגעה של ${meetingClient(m).split(/\s+/)[0]} אושרה` : "סומן: ההגעה אושרה") : "אישור ההגעה בוטל", undoId };
  });
}

export async function meetingStatusAction(meetingId: string, status: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    if (!isMeetingStatus(status)) throw new ActionError("סטטוס לא מוכר");
    const m = await meetingFor(u, meetingId);
    const { result, undoId } = await withUndo(u.id, "עדכון סטטוס פגישה", (tx, rec) => crm.setMeetingStatus(tx, rec, m.id, status, by(u)));
    refresh();
    return { message: result || "לא היה מה לשנות", undoId };
  });
}

/**
 * One of the six states people pick: נקבעה, אושרה הגעה, התקיימה, אי-הגעה, בוטלה, לתאם מחדש.
 * "אושרה הגעה" is a meeting that is still set, with the arrival confirmed.
 */
export async function meetingStateAction(meetingId: string, state: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const xid = extraId(String(state ?? ""));
    const extra = xid ? (await getLists()).meetingExtra.find((x) => x.id === xid) : null;
    if (xid && !extra) throw new ActionError("הסטטוס הזה כבר לא קיים. כדאי לרענן את הדף");
    if (!extra && !isMeetingState(state)) throw new ActionError("סטטוס לא מוכר");
    const m = await meetingFor(u, meetingId);
    const { result, undoId } = await withUndo(u.id, "עדכון סטטוס פגישה", async (tx, rec) => {
      if (extra) return crm.setMeetingStatus(tx, rec, m.id, extra.base as MeetingStatus, by(u), extra);
      if (state !== "set" && state !== "confirmed") return crm.setMeetingStatus(tx, rec, m.id, state as MeetingStatus, by(u));
      const moved = await crm.setMeetingStatus(tx, rec, m.id, "set", by(u));
      await crm.confirmMeeting(tx, rec, m.id, by(u), state === "confirmed");
      return moved || `הפגישה סומנה ״${(await getLists()).meeting[state]}״`;
    });
    refresh();
    return { message: result || "לא היה מה לשנות", undoId };
  });
}

const meetingEdit = z.object({
  note: z.string().max(8000, "התיאור ארוך מדי. אפשר עד 8000 תווים").optional(),
  projectId: z.string().nullable().optional(),
  hostId: z.string().nullable().optional(),
  carNumber: z.string().max(20, "מספר רכב ארוך מדי").optional(),
  /** all the client's cars for this meeting; replaces carNumber */
  cars: z.array(z.string().max(20, "מספר רכב ארוך מדי")).max(MAX_CARS, `אפשר עד ${MAX_CARS} רכבים בפגישה`).optional(),
});

/** The meeting card's own details: its description, project, and who meets the client (the client moves to them). */
export async function updateMeetingAction(meetingId: string, input: z.input<typeof meetingEdit>): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const m = await meetingFor(u, meetingId);
    const d = meetingEdit.parse(input);
    const data: { note?: string | null; projectId?: string | null; hostId?: string; carNumber?: string | null } = {};
    if (d.cars !== undefined || d.carNumber !== undefined) {
      let car: string | null;
      try {
        car = joinCars(d.cars ?? [d.carNumber ?? ""]);
      } catch (e) {
        throw new ActionError(e instanceof Error ? e.message : "מספר רכב לא תקין", "carNumber");
      }
      if (car !== (m.carNumber ?? null)) data.carNumber = car;
    }
    if (d.note !== undefined && d.note.trim() !== (m.note ?? "")) data.note = d.note.trim() || null;
    if (d.projectId !== undefined && (d.projectId || null) !== m.projectId) {
      if (d.projectId && !(await prisma.project.findUnique({ where: { id: d.projectId }, select: { id: true } }))) throw new ActionError("הפרויקט לא נמצא", "projectId");
      data.projectId = d.projectId || null;
    }
    if (d.hostId !== undefined && d.hostId && d.hostId !== m.hostId) {
      const host = await prisma.user.findFirst({ where: { id: d.hostId, active: true, deletedAt: null }, select: { id: true } });
      if (!host) throw new ActionError("מי שנבחר לפגישה לא פעיל במערכת", "hostId");
      data.hostId = host.id;
    }
    if (!Object.keys(data).length) return { message: "הפרטים נשמרו" };
    const { undoId } = await withUndo(u.id, "עדכון פרטי פגישה", async (tx, rec) => {
      await rec.before("meeting", m.id, Object.keys(data));
      await tx.meeting.update({ where: { id: m.id }, data });
      // the person meeting the client manages the client
      if (data.hostId && m.leadId) await crm.assignLead(tx, rec, m.leadId, data.hostId, by(u));
    });
    refresh();
    return { message: data.hostId ? (m.leadId ? "נשמר. הפגישה והלקוח עברו למי שנבחר" : "נשמר. הפגישה עברה למי שנבחר") : data.carNumber !== undefined ? (data.carNumber ? (splitCars(data.carNumber).length > 1 ? "מספרי הרכב נשמרו" : "מספר הרכב נשמר") : "מספר הרכב נמחק") : "הפרטים נשמרו", undoId };
  });
}

// ---------------------------------------------------------------- lead card

export async function setLeadStatusAction(leadId: string, status: string, reason?: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const xid = extraId(String(status ?? ""));
    const extra = xid ? (await getLists()).leadExtra.find((x) => x.id === xid) : null;
    if (xid && !extra) throw new ActionError("הסטטוס הזה כבר לא קיים. כדאי לרענן את הדף");
    const lead = await leadFor(u, leadId);
    if (extra) {
      const base = extra.base as LeadStatus;
      const { result, undoId } = await withUndo(u.id, `סימון ״${extra.name}״`, async (tx, rec) => {
        if (base === "lost") return crm.logLost(tx, rec, lead.id, by(u), extra.name, false, extra);
        await crm.setLeadStatus(tx, rec, lead.id, base, u.id, { sub: extra });
        return base === "won" ? `מזל טוב! נרשמה עסקה עם ${lead.name}` : `הסטטוס עודכן ל״${extra.name}״`;
      });
      refresh();
      return { message: result, undoId };
    }
    if (!isLeadStatus(status)) throw new ActionError("סטטוס לא מוכר");
    if (status === "noans") {
      const { result, undoId } = await withUndo(u.id, "תיעוד שיחה בלי מענה", (tx, rec) => crm.logNoAnswer(tx, rec, lead.id, by(u), { park: true }));
      refresh();
      return { message: result, undoId };
    }
    if (status === "lost") {
      // no reason needed; one picked afterwards is added to the status
      const r = reason && (await getLists()).reasons.some((x) => x.label === reason) ? reason : null;
      if (lead.status === "lost" && r) {
        const { undoId } = await withUndo(u.id, "סיבה ל״לא רלוונטי״", (tx, rec) => crm.setLeadStatus(tx, rec, lead.id, "lost", u.id, { reason: r }));
        refresh();
        return { message: `נוספה סיבה: ${r}`, undoId };
      }
      const { result, undoId } = await withUndo(u.id, "סימון ״לא רלוונטי״", (tx, rec) => crm.logLost(tx, rec, lead.id, by(u), r, false));
      refresh();
      return { message: result, undoId };
    }
    const { undoId } = await withUndo(u.id, "שינוי סטטוס", (tx, rec) => crm.setLeadStatus(tx, rec, lead.id, status, u.id));
    refresh();
    const { ST } = await import("@/lib/crm/constants");
    return { message: status === "won" ? `מזל טוב! נרשמה עסקה עם ${lead.name}` : `הסטטוס עודכן ל״${ST[status].l}״`, undoId };
  });
}

export async function assignLeadAction(leadId: string, ownerId: string | null): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser();
    if (!can(u, "leads.assign") && !can(u, "leads.transfer")) throw new ActionError("אין לך הרשאה להעביר לקוחות");
    const lead = await leadFor(u, leadId);
    let target: string | null = null;
    if (ownerId) {
      const t = await prisma.user.findFirst({ where: { id: ownerId, active: true, deletedAt: null } });
      if (!t) throw new ActionError("המשתמש שנבחר לא פעיל");
      target = t.id;
    }
    const { undoId } = await withUndo(u.id, "שיוך לקוח", (tx, rec) => crm.assignLead(tx, rec, lead.id, target, by(u)));
    refresh();
    const name = target ? (await prisma.user.findUnique({ where: { id: target }, select: { name: true } }))?.name : null;
    // whoever gets the client from someone else hears about it
    if (target && target !== u.id) void sendToUser(target, { title: "הועבר אליך לקוח", body: `${u.name} העביר/ה אליך את ${lead.name}`, url: `/leads/${lead.id}`, tag: `lead-${lead.id}` }).catch(() => {});
    return { message: name ? `הלקוח שויך ל${name}` : "השיוך הוסר", undoId };
  });
}

const updateSchema = z.object({
  name: z.string().trim().min(2, "השם קצר מדי").max(120).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().max(200).optional(),
  projectId: z.string().optional(),
  source: z.string().trim().max(60).optional(),
  nextAt: z.string().optional(),
});

export async function updateLeadAction(leadId: string, patch: z.input<typeof updateSchema>): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const lead = await leadFor(u, leadId);
    const p = updateSchema.parse(patch);
    const data: Record<string, unknown> = {};
    if (p.name !== undefined) data.name = p.name.replace(/\s+/g, " ");
    // a new number: valid, and not someone else's (the phone is how the same client is recognised when they come in again)
    if (p.phone !== undefined) {
      const phone = normalizePhone(p.phone);
      if (!phone) throw new ActionError("מספר הטלפון לא נראה תקין", "phone");
      if (phone !== lead.phone) {
        const other = await prisma.lead.findUnique({ where: { phone }, select: { name: true } });
        if (other) throw new ActionError(`המספר הזה כבר שייך ללקוח אחר במערכת: ${other.name}`, "phone");
        data.phone = phone;
      }
    }
    if (p.email !== undefined) {
      if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) throw new ActionError("האימייל לא נראה תקין", "email");
      data.email = p.email || null;
    }
    if (p.projectId !== undefined) {
      if (p.projectId && !(await prisma.project.findUnique({ where: { id: p.projectId } }))) throw new ActionError("פרויקט לא מוכר");
      data.projectId = p.projectId || null;
    }
    if (p.source !== undefined) data.source = p.source || lead.source;
    if (p.nextAt !== undefined) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.nextAt);
      data.nextAt = m ? new Date(+m[1], +m[2] - 1, +m[3], 10, 0) : null;
    }
    if (!Object.keys(data).length) return { message: "לא היה מה לשנות" };
    const { undoId } = await withUndo(u.id, "עדכון פרטי לקוח", async (tx, rec) => {
      await rec.before("lead", lead.id, Object.keys(data));
      await tx.lead.update({ where: { id: lead.id }, data });
      // the card's history says who changed the name or the number, and from what
      const said: string[] = [];
      if (data.name && data.name !== lead.name) said.push(`השם שונה מ״${lead.name}״ ל״${data.name}״`);
      if (data.phone) said.push(`הטלפון שונה מ-${formatPhone(lead.phone)} ל-${formatPhone(data.phone as string)}`);
      if (said.length) await crm.addActivity(tx, rec, lead.id, { kind: "status", text: said.join(". "), userId: u.id });
    });
    refresh();
    return { message: "הפרטים נשמרו", undoId };
  });
}

export async function addNoteAction(leadId: string, text: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const lead = await leadFor(u, leadId);
    const t = String(text ?? "").trim();
    if (!t) throw new ActionError("צריך לכתוב משהו בהערה");
    if (t.length > 4000) throw new ActionError("ההערה ארוכה מדי");
    const { undoId } = await withUndo(u.id, "הוספת הערה", (tx, rec) => crm.addActivity(tx, rec, lead.id, { kind: "note", text: t, userId: u.id }));
    refresh();
    return { message: "ההערה נשמרה", undoId };
  });
}

/** A note's words, fixed by anyone who can work on the client. */
export async function updateNoteAction(activityId: string, text: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const a = await prisma.activity.findUnique({ where: { id: String(activityId) } });
    if (!a || a.kind !== "note") throw new ActionError("ההערה לא נמצאה");
    await leadFor(u, a.leadId);
    const t = String(text ?? "").trim();
    if (!t) throw new ActionError("צריך לכתוב משהו בהערה");
    if (t.length > 4000) throw new ActionError("ההערה ארוכה מדי");
    if (t === a.text) return { message: "לא היה מה לשנות" };
    const { undoId } = await withUndo(u.id, "עריכת הערה", async (tx, rec) => {
      await rec.before("activity", a.id, ["text"]);
      await tx.activity.update({ where: { id: a.id }, data: { text: t } });
    });
    refresh();
    return { message: "ההערה עודכנה", undoId };
  });
}

/** WhatsApp goes out from the person's own WhatsApp (wa.me link); this records it on the lead. */
export async function logWhatsAppAction(leadId: string, text: string, file?: string | null): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const lead = await leadFor(u, leadId);
    const t = String(text ?? "").trim().slice(0, 4000);
    if (!t && !file) throw new ActionError("צריך לכתוב הודעה");
    const { undoId } = await withUndo(u.id, "תיעוד הודעת וואטסאפ", (tx, rec) =>
      crm.addActivity(tx, rec, lead.id, { kind: "wa", direction: "out", text: t, file: file ? String(file).slice(0, 200) : null, auto: "נשלח מהוואטסאפ של " + u.firstName, userId: u.id }),
    );
    refresh();
    return { message: `נפתח וואטסאפ עם ההודעה ל${lead.name.split(/\s+/)[0]}. ההודעה נרשמה בכרטיס`, undoId };
  });
}

/** Stops the automatic WhatsApp messages to a client who didn't answer, from the card. */
export async function stopFlowAction(leadId: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const lead = await leadFor(u, leadId);
    if (!(await stopFlow(lead.id, "manual", { byId: u.id }))) throw new ActionError("אין הודעות אוטומטיות פעילות ללקוח הזה");
    await prisma.activity.create({ data: { leadId: lead.id, kind: "status", text: "ההודעות האוטומטיות בוואטסאפ נעצרו", userId: u.id } });
    refresh();
    return { message: "ההודעות האוטומטיות ללקוח נעצרו" };
  });
}

export async function deleteLeadAction(leadId: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.delete");
    const lead = await leadFor(u, leadId);
    // its meetings stay in the meetings list, under the client's name
    await prisma.$transaction([
      prisma.meeting.updateMany({ where: { leadId: lead.id, clientName: null }, data: { clientName: lead.name } }),
      prisma.lead.delete({ where: { id: lead.id } }),
    ]);
    await audit({ actorId: u.id, actorName: u.name, action: "lead.delete", targetType: "lead", targetId: lead.id, targetName: lead.name, ip: await requestIp() });
    refresh();
    return { message: `הלקוח ${lead.name} נמחק` };
  });
}

// ---------------------------------------------------------------- tasks

const taskSchema = z.object({
  title: z.string().trim().min(2, "צריך לכתוב מה לעשות").max(300),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "צריך לבחור יום").optional(),
  time: z.string().regex(/^\d{1,2}:\d{2}$/).optional(),
  // "בעוד חצי שעה", "בעוד 45 דקות": counted from now on the server, up to two weeks ahead
  inMinutes: z.number().int().min(1, "צריך לבחור מתי").max(14 * 24 * 60, "אפשר עד שבועיים קדימה").optional(),
  userId: z.string().optional(),
  leadId: z.string().optional(),
});

export async function addTaskAction(input: z.input<typeof taskSchema>): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser();
    const p = taskSchema.parse(input);
    let assignee = u.id;
    if (p.userId && p.userId !== u.id) {
      if (!can(u, "tasks.assign") && !can(u, "tasks.give")) throw new ActionError("אין לך הרשאה לתת משימות לאחרים");
      const t = await prisma.user.findFirst({ where: { id: p.userId, active: true, deletedAt: null } });
      if (!t) throw new ActionError("המשתמש שנבחר לא פעיל");
      assignee = t.id;
    }
    if (p.leadId) await leadFor(u, p.leadId);
    let dueAt: Date;
    if (p.inMinutes) dueAt = new Date(Date.now() + p.inMinutes * 60_000);
    else {
      if (!p.day) throw new ActionError("צריך לבחור מתי");
      const [y, mo, d] = p.day.split("-").map(Number);
      const [hh, mm] = (p.time ?? "10:00").split(":").map(Number);
      dueAt = new Date(y, mo - 1, d, hh, mm);
    }
    const { undoId } = await withUndo(u.id, "הוספת משימה", (tx, rec) =>
      p.leadId ? crm.addLeadTask(tx, rec, { leadId: p.leadId, userId: assignee, title: p.title, dueAt, createdById: u.id }) : crm.addTask(tx, rec, { leadId: null, userId: assignee, title: p.title, dueAt, createdById: u.id }),
    );
    refresh();
    const name = assignee === u.id ? null : (await prisma.user.findUnique({ where: { id: assignee }, select: { name: true } }))?.name;
    if (assignee !== u.id) void sendToUser(assignee, { title: `משימה חדשה מ${u.name}`, body: p.title, url: p.leadId ? `/leads/${p.leadId}` : "/tasks", tag: `task-from-${u.id}` }).catch(() => {});
    return { message: name ? `המשימה נוספה ל${name}` : "המשימה נוספה", undoId };
  });
}

export async function taskDoneAction(taskId: string, done: boolean): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser();
    const t = await prisma.task.findUnique({ where: { id: String(taskId) } });
    if (!t) throw new ActionError("המשימה לא נמצאה");
    // anyone may close a teammate's task on a client they can see; a task with no client stays its owner's (or a manager's)
    if (t.userId !== u.id && t.leadId) await leadFor(u, t.leadId);
    else if (t.userId !== u.id && !can(u, "tasks.assign")) throw new ActionError("אפשר לסמן רק משימות שלך, או משימות על לקוח");
    const { undoId } = await withUndo(u.id, done ? "סימון משימה כבוצעה" : "החזרת משימה", (tx, rec) => crm.setTaskDone(tx, rec, t.id, done, by(u)));
    refresh();
    return { message: (done ? "בוצע: " : "חזר לפתוחות: ") + t.title, undoId };
  });
}

/** A task's words and time, changed by its owner, a manager, or anyone who can work on its client. */
export async function updateTaskAction(taskId: string, title: string, day: string, time: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser();
    const t = await prisma.task.findUnique({ where: { id: String(taskId) } });
    if (!t) throw new ActionError("המשימה לא נמצאה");
    if (t.userId !== u.id && t.leadId) await leadFor(u, t.leadId);
    else if (t.userId !== u.id && !can(u, "tasks.assign")) throw new ActionError("אפשר לערוך רק משימות שלך, או משימות על לקוח");
    const words = String(title ?? "").trim();
    if (!words) throw new ActionError("צריך לכתוב מה המשימה", "title");
    if (words.length > 300) throw new ActionError("המשימה ארוכה מדי", "title");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time)) throw new ActionError("צריך לבחור מתי", "day");
    const [y, mo, d] = day.split("-").map(Number);
    const [hh, mm] = time.split(":").map(Number);
    const dueAt = new Date(y, mo - 1, d, hh, mm);
    if (Number.isNaN(dueAt.getTime())) throw new ActionError("התאריך לא תקין", "day");
    if (words === t.title && dueAt.getTime() === t.dueAt.getTime()) return { message: "לא היה מה לשנות" };
    const { undoId } = await withUndo(u.id, "עריכת משימה", async (tx, rec) => {
      await rec.before("task", t.id, ["title", "dueAt", "remindedAt"]);
      // a new time reminds again
      await tx.task.update({ where: { id: t.id }, data: { title: words, dueAt, ...(dueAt.getTime() !== t.dueAt.getTime() ? { remindedAt: null } : {}) } });
    });
    refresh();
    return { message: "המשימה עודכנה", undoId };
  });
}

/** פתוחה, בטיפול, הושלמה or בוטלה. */
export async function taskStateAction(taskId: string, state: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser();
    if (!isTaskState(state)) throw new ActionError("סטטוס לא מוכר");
    const t = await prisma.task.findUnique({ where: { id: String(taskId) } });
    if (!t) throw new ActionError("המשימה לא נמצאה");
    // anyone may close a teammate's task on a client they can see; a task with no client stays its owner's (or a manager's)
    if (t.userId !== u.id && t.leadId) await leadFor(u, t.leadId);
    else if (t.userId !== u.id && !can(u, "tasks.assign")) throw new ActionError("אפשר לעדכן רק משימות שלך, או משימות על לקוח");
    const { undoId } = await withUndo(u.id, "עדכון סטטוס משימה", (tx, rec) => crm.setTaskState(tx, rec, t.id, state, by(u)));
    refresh();
    return { message: `${t.title}: ${(await getLists()).task[state]}`, undoId };
  });
}

/**
 * My tasks that fell due in the last half hour, for the reminder that pops up on screen. Older ones are in the overdue list,
 * so someone signing in after a day off isn't met by a pile of pop-ups. Automatic "try again" reminders stay in the call queue.
 */
export async function dueTasksAction(): Promise<ActionResult<{ id: string; title: string; dueAt: string; leadId: string | null; leadName: string | null }[]>> {
  return run(async () => {
    const u = await requireActionUser();
    const now = new Date();
    const rows = await prisma.task.findMany({
      where: { userId: u.id, done: false, dueAt: { lte: now, gte: new Date(now.getTime() - 30 * 60_000) }, OR: [{ auto: null }, { auto: { not: "retry" } }] },
      // the one that just fell due first
      orderBy: { dueAt: "desc" },
      take: 10,
      include: { lead: { select: { name: true } } },
    });
    // a client whose newer task is further on (set after this one) waits for that one: no pop-up for the old one
    const leadIds = [...new Set(rows.map((t) => t.leadId).filter((x): x is string => !!x))];
    const newer = leadIds.length ? await prisma.task.findMany({ where: { userId: u.id, done: false, leadId: { in: leadIds }, dueAt: { gt: now } }, select: { leadId: true, createdAt: true } }) : [];
    const waits = (t: (typeof rows)[number]) => newer.some((n) => n.leadId === t.leadId && n.createdAt > t.createdAt);
    return { data: rows.filter((t) => !waits(t)).map((t) => ({ id: t.id, title: t.title, dueAt: t.dueAt.toISOString(), leadId: t.leadId, leadName: t.lead?.name ?? null })) };
  });
}

export async function autoAssignAction(leadIds: string[]): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.assign");
    const asked = [...new Set((leadIds ?? []).map(String))].slice(0, 500);
    const ids = (await prisma.lead.findMany({ where: { AND: [{ id: { in: asked }, ownerId: null }, leadScope(u)] }, select: { id: true } })).map((l) => l.id);
    const { result, undoId } = await withUndo(
      u.id,
      "שיוך אוטומטי",
      async (tx, rec) => {
        // spread evenly: each lead goes to whoever has the fewest, counting the ones handed out here
        const pick = await crm.autoOwnerPicker(tx);
        let n = 0;
        for (const id of ids) {
          const owner = pick();
          if (!owner) break;
          await crm.assignLead(tx, rec, id, owner, by(u));
          n++;
        }
        return n;
      },
      { timeout: 120_000 },
    );
    refresh();
    if (!result) throw new ActionError("אין סוכנים בחלוקה האוטומטית. אפשר להוסיף אותם במסך המשתמשים.");
    return { message: result === 1 ? "לקוח אחד חולק אוטומטית" : `${result} לקוחות חולקו אוטומטית`, undoId };
  });
}

/** For the "new meeting" sheet: find a lead by name or phone digits. */
export async function searchLeadsAction(q: string): Promise<ActionResult<{ id: string; name: string; phone: string; projectName: string }[]>> {
  return run(async () => {
    const u = await requireActionUser();
    const text = String(q ?? "").trim().slice(0, 60);
    const digits = text.replace(/\D/g, "");
    const scope = can(u, "leads.view_all") ? {} : { ownerId: u.id };
    const where = text
      ? { AND: [scope, { status: { notIn: ["won", "lost"] } }, { OR: [{ name: { contains: text, mode: "insensitive" as const } }, ...(digits.length >= 3 ? [{ phone: { contains: digits.replace(/^0/, "") } }] : [])] }] }
      : { AND: [scope, { ownerId: u.id }, { status: { notIn: ["won", "lost"] } }] };
    const rows = await prisma.lead.findMany({ where, orderBy: { lastActivityAt: "desc" }, take: 6, include: { project: { select: { name: true } } } });
    const { formatPhone } = await import("@/lib/phone");
    return { data: rows.map((l) => ({ id: l.id, name: l.name, phone: formatPhone(l.phone), projectName: l.project?.name ?? "" })) };
  });
}
