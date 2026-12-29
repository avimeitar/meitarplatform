// Automations: WhatsApp messages that go out by themselves at the right moments of a client's way (a new lead, a
// meeting set, the day before, two hours before, no answer, after the meeting), an alert when a new lead waits, and a
// daily summary to the management. A system administrator turns each on and picks its template. Every action is kept
// in AutomationRun under a key, so it happens once, also when two servers run side by side.
import { prisma } from "@/lib/db";
import { DAY, HOUR, iso, MIN, wall } from "@/lib/crm/dates";
import { finishNoAnswer, NA_STALE_MS, NA_STEPS, nextDue, NO_ANSWER, startNoAnswerRuns, stopFlow, stopReason } from "@/lib/flows";
import { waDigits } from "@/lib/phone";
import { rolePermissions } from "@/lib/permissions";
import { sendToUser } from "@/lib/push";
import { apiSendTemplate, WaApiError } from "@/lib/whatsapp/api";
import { chatFor, previewOf, waActivity } from "@/lib/whatsapp/chat";
import { waConfig } from "@/lib/whatsapp/config";
import { waErrorInfo } from "@/lib/whatsapp/errors";
import { getRules, inHours, type WaRules } from "@/lib/whatsapp/rules";
import { fillBody, leadValues, orderButtons, parseButtons, resolveParams, sendComponents } from "@/lib/whatsapp/templates";

export const AUTO_KEYS = ["welcome", "meetSet", "meetDayBefore", "meetMorning", "meet2h", "noAnswer", "afterMeet", "slowLead", "daily"] as const;
export type AutoKey = (typeof AUTO_KEYS)[number];
export const isAutoKey = (k: string): k is AutoKey => (AUTO_KEYS as readonly string[]).includes(k);

/** What each automation does, for the screen. wa: it sends a WhatsApp template (and needs one picked). */
export const AUTOS: Record<AutoKey, { title: string; when: string; wa: boolean; hint?: string }> = {
  welcome: {
    title: "הודעת פתיחה לליד חדש",
    when: "מיד כשנכנסת פנייה מטופס, מפייסבוק או מהאתר, בשעות השליחה",
    wa: true,
    hint: "לא יוצאת ללקוח שהוסיפו ידנית, ולא אם מישהו כבר טיפל בו עד שעות השליחה (שיחה, הודעה, פגישה, הערה או סטטוס). לקוח שפונה שוב מקבל אותה שוב, אבל לא יותר מפעם ב-30 יום",
  },
  meetSet: { title: "אישור פגישה", when: "כשנקבעת פגישה או כשהמועד שלה משתנה", wa: true, hint: "צריכה לכלול את {יום} ואת {שעה}" },
  meetDayBefore: {
    title: "תזכורת יום לפני הפגישה",
    when: "יום לפני הפגישה בשעה 16:00 (לפגישה ביום ראשון: ביום שישי ב-12:00)",
    wa: true,
    hint: "שתי תבניות: אחת למי שכבר נרשם לו מספר רכב (עם {רכב}), ואחת שמבקשת מספר רכב. הלקוח מאשר הגעה ב-1 או בכפתור, ומספר רכב שהוא כותב נרשם בפגישה",
  },
  meetMorning: { title: "תזכורת בבוקר הפגישה", when: "ביום הפגישה בשעה 9:00", wa: true, hint: "צריכה לכלול את {שעה}" },
  meet2h: { title: "תזכורת שעתיים לפני הפגישה", when: "שעתיים לפני מועד הפגישה", wa: true, hint: "צריכה לכלול את {שעה}" },
  noAnswer: {
    title: "פנייה ללקוח שלא ענה",
    when: "כמה דקות אחרי שיחה שלא נענתה: עד 3 הודעות, ביום העבודה הבא ושלושה ימים אחריו, בשעות השליחה",
    wa: true,
    hint: "ההודעות נעצרות כשיש מענה בטלפון, כשהלקוח עונה או לוחץ על כפתור, כשנקבעת פגישה או כשהסטטוס משתנה",
  },
  afterMeet: { title: "תודה אחרי פגישה", when: "כשמסמנים שהפגישה התקיימה, בשעות השליחה", wa: true },
  slowLead: { title: "התראה על ליד שלא טופל", when: "ליד חדש שאף אחד לא נגע בו 15 דקות, בשעות העבודה", wa: false, hint: "התראה לטלפון של מנהל הלקוח ושל מנהלי המערכת" },
  daily: { title: "סיכום יומי למנהלים", when: "כל יום בשעה 19:00 (חוץ משבת)", wa: false, hint: "התראה לטלפון של מנהלי המערכת: לידים, שיחות, פגישות ועסקאות של היום" },
};

/** The messages that are about a meeting go out at any hour; the others only in the sending hours of the WhatsApp rules. */
const ANY_HOUR: AutoKey[] = ["meetSet", "meet2h"];

/** steps: the template of each message in a run of several (the messages to a client who didn't answer); templateId is the first. */
export type AutoState = { on: boolean; templateId: string | null; since: string | null; steps: (string | null)[] };

/** How many templates each automation keeps: the messages to a client who didn't answer, and the day-before reminder (with a car number, and without). */
export const STEP_COUNT: Partial<Record<AutoKey, number>> = { noAnswer: NA_STEPS, meetDayBefore: 2 };
export type AutoConfig = Record<AutoKey, AutoState>;
export const AUTO_KEY = "automations";

export function cleanAutoConfig(raw: unknown): AutoConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, Partial<AutoState> | undefined>;
  const out = {} as AutoConfig;
  for (const k of AUTO_KEYS) {
    const v = r[k] ?? {};
    const id = (x: unknown) => (typeof x === "string" && x ? x : null);
    const templateId = id(v.templateId);
    const steps = Array.from({ length: STEP_COUNT[k] ?? 0 }, (_, i) => (i === 0 ? templateId : id(Array.isArray(v.steps) ? v.steps[i] : null)));
    out[k] = { on: v.on === true, templateId, since: typeof v.since === "string" ? v.since : null, steps };
  }
  return out;
}

export async function getAutoConfig(): Promise<AutoConfig> {
  const row = await prisma.setting.findUnique({ where: { key: AUTO_KEY } });
  return cleanAutoConfig(row?.value);
}

/** Turning one on starts from now: nothing that happened before it was on is sent. */
export async function setAuto(key: AutoKey, next: { on: boolean; templateId: string | null; steps?: (string | null)[] }, now = new Date()): Promise<AutoConfig> {
  const cfg = await getAutoConfig();
  const was = cfg[key];
  const steps = Array.from({ length: STEP_COUNT[key] ?? 0 }, (_, i) => (i === 0 ? next.templateId : next.steps ? (next.steps[i] ?? null) : (was.steps[i] ?? null)));
  cfg[key] = { on: next.on, templateId: next.templateId, since: next.on ? (was.on && was.since ? was.since : now.toISOString()) : null, steps };
  await prisma.setting.upsert({ where: { key: AUTO_KEY }, create: { key: AUTO_KEY, value: cfg as never }, update: { value: cfg as never } });
  return cfg;
}

// ---------------------------------------------------------------- when each one is due (pure, tested)

/**
 * The day before the meeting from 16:00 (Israel time), the meeting still ahead. A meeting on Sunday is reminded on
 * Friday from 12:00, not on Saturday.
 */
export function dayBeforeDue(startAt: Date, now: Date): boolean {
  if (startAt <= now) return false;
  const d = wall(startAt);
  let prev = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
  let hour = 16;
  if (prev.getDay() === 6) {
    prev = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 2);
    hour = 12;
  }
  const n = wall(now);
  const sameDate = prev.getFullYear() === n.getFullYear() && prev.getMonth() === n.getMonth() && prev.getDate() === n.getDate();
  return sameDate && n.getHours() >= hour;
}

/** The morning of the meeting, from 9:00 (Israel time), the meeting still ahead. */
export function morningDue(startAt: Date, now: Date): boolean {
  if (startAt <= now) return false;
  const d = wall(startAt);
  const n = wall(now);
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate() && n.getHours() >= 9;
}

/** In the two hours before the meeting. */
export const twoHoursDue = (startAt: Date, now: Date) => startAt.getTime() > now.getTime() && startAt.getTime() - now.getTime() <= 2 * HOUR;

/** The daily summary's time has come today (19:00 Israel time), and today is not Saturday. */
export function dailyDue(now: Date, at = "19:00"): boolean {
  const n = wall(now);
  if (n.getDay() === 6) return false;
  const [h, m] = at.split(":").map(Number);
  return n.getHours() * 60 + n.getMinutes() >= h * 60 + m;
}

const later = (a: Date, b: Date) => (a > b ? a : b);

// ---------------------------------------------------------------- one run, once

type Outcome = { status: "SENT" | "FAILED" | "SKIPPED"; detail?: string | null };

/** Claims the key, then does the work. If the key was claimed already (by this server or another), nothing happens. */
async function once(key: string, kind: string, refs: { leadId?: string | null; meetingId?: string | null }, work: () => Promise<Outcome>): Promise<Outcome | null> {
  try {
    await prisma.automationRun.create({ data: { key, kind, leadId: refs.leadId ?? null, meetingId: refs.meetingId ?? null, status: "SENDING" } });
  } catch {
    return null;
  }
  let out: Outcome;
  try {
    out = await work();
  } catch (e) {
    console.error("[automations]", kind, e);
    out = { status: "FAILED", detail: e instanceof Error ? e.message.slice(0, 300) : "תקלה" };
  }
  await prisma.automationRun.update({ where: { key }, data: { status: out.status, detail: out.detail ?? null } });
  return out;
}

const runExists = (key: string, since: Date) => prisma.automationRun.findFirst({ where: { key, status: "SENT", createdAt: { gte: since } }, select: { id: true } });

// ---------------------------------------------------------------- sending a template to a client

type Tpl = NonNullable<Awaited<ReturnType<typeof prisma.waTemplate.findUnique>>>;

/** Sends an approved template to the client's number, keeps it in the conversation and on the card. No person sent it. */
export async function sendAutoTemplate(leadId: string, t: Tpl, label: string, meetingAt: Date | null, meeting?: { sender?: string | null; car?: string | null }): Promise<Outcome> {
  const cfg = waConfig();
  if (!cfg) return { status: "SKIPPED", detail: "המספר העסקי לא מחובר" };
  if (t.status !== "APPROVED") return { status: "SKIPPED", detail: `התבנית ״${t.title}״ לא מאושרת` };
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, include: { owner: { select: { name: true } }, project: { select: { name: true } } } });
  if (!lead) return { status: "SKIPPED", detail: "הלקוח נמחק" };
  if (t.category === "MARKETING") {
    if (lead.optOutAt) return { status: "SKIPPED", detail: "ביקש הסרה מהודעות שיווקיות" };
    if (!lead.consent) return { status: "SKIPPED", detail: "אין אישור לקבל הודעות שיווקיות" };
  }
  // {נציג}: who set the meeting, for the messages about it; otherwise the client manager
  const own = leadValues({ name: lead.name, owner: lead.owner?.name, project: lead.project?.name, sender: meeting?.sender || lead.owner?.name, meetingAt, car: meeting?.car });
  const { params, values, missing } = resolveParams(t.body, own);
  if (missing.length) return { status: "SKIPPED", detail: `אין ערך לשדה ${missing.map((m) => `{${m}}`).join(", ")}` };
  const buttons = parseButtons(t.buttons);
  const text = fillBody(t.body, values);
  const chat = await chatFor(lead.phone, lead.id);
  const msg = await prisma.waMessage.create({
    data: { chatId: chat.id, direction: "out", kind: "template", text, header: t.headerKind === "text" ? t.header : null, footer: t.footer, buttons: orderButtons(buttons).map((b) => b.text), templateId: t.id, status: "QUEUED" },
  });
  try {
    const waId = await apiSendTemplate(cfg, waDigits(lead.phone), { name: t.name, language: t.language, components: sendComponents({ buttons }, params) });
    await prisma.waMessage.update({ where: { id: msg.id }, data: { waId, status: "SENT" } });
  } catch (e) {
    const code = e instanceof WaApiError ? e.code : null;
    const info = waErrorInfo(code, e instanceof Error ? e.message : null);
    await prisma.waMessage.update({ where: { id: msg.id }, data: { status: "FAILED", errorCode: code, error: info.text } });
    if (info.kind === "optout") {
      const { setOptOut } = await import("@/lib/whatsapp/optout");
      await setOptOut(lead.id, "meta", null);
    }
    return { status: "FAILED", detail: info.text };
  }
  await prisma.waChat.update({ where: { id: chat.id }, data: { lastAt: new Date(), preview: previewOf("template", text), listed: true } });
  await waActivity(lead.id, { direction: "out", text, auto: `אוטומציה: ${label}`, touch: false });
  return { status: "SENT", detail: `״${t.title}״` };
}

// ---------------------------------------------------------------- the round

/** The people the management alerts and summary go to: active system administrators. */
export async function adminIds(): Promise<string[]> {
  const users = await prisma.user.findMany({ where: { active: true, deletedAt: null }, select: { id: true, role: { select: { locked: true, permissions: true } } } });
  return users.filter((u) => {
    const p = rolePermissions(u.role);
    return p.has("users.manage") && p.has("roles.manage");
  }).map((u) => u.id);
}

type Ctx = { now: Date; cfg: AutoConfig; rules: WaRules; tpl: Map<string, Tpl>; inHours: boolean };

const sinceOf = (s: AutoState) => (s.since ? new Date(s.since) : new Date());

type Item = { key: string; leadId: string; meetingId?: string; meetingAt: Date | null; skip?: string | null; sender?: string | null; car?: string | null; step?: number };

async function waStep(ctx: Ctx, key: AutoKey, items: Item[]) {
  const s = ctx.cfg[key];
  if (!ANY_HOUR.includes(key) && !ctx.inHours) return;
  for (const it of items) {
    // the step's own template (the day-before reminder without a car number), or the automation's
    const id = it.step ? s.steps[it.step] : s.templateId;
    const t = id ? ctx.tpl.get(id) : null;
    if (!t) continue;
    await once(it.key, key, { leadId: it.leadId, meetingId: it.meetingId }, async () => (it.skip ? { status: "SKIPPED", detail: it.skip } : sendAutoTemplate(it.leadId, t, AUTOS[key].title, it.meetingAt, { sender: it.sender, car: it.car })));
  }
}

/** Imported from Fireberry: history, not something that just happened. */
const notImportedLead = { NOT: { inquiries: { some: { payload: { path: ["fireberry"], equals: true } } } } };

const meetingSelect = { id: true, leadId: true, startAt: true, createdAt: true, updatedAt: true, carNumber: true, setBy: { select: { name: true } } } as const;

/**
 * The opening message, for each inquiry that came in by itself (a form, Facebook, the site), not one a person typed in
 * while talking to the client. It waits for the sending hours, and is dropped if someone already handled the client by
 * then: a call, a message, a meeting, a note or a new status. A client who asks again gets it again, but not twice in 30 days.
 */
async function welcome(ctx: Ctx) {
  const since = later(sinceOf(ctx.cfg.welcome), new Date(ctx.now.getTime() - 3 * DAY));
  const inquiries = await prisma.inquiry.findMany({
    where: { createdAt: { gte: since }, externalId: null, lead: { status: "new", ...notImportedLead } },
    select: { id: true, leadId: true, createdAt: true },
    orderBy: { createdAt: "asc" },
    take: 300,
  });
  const items: Item[] = [];
  const seen = new Set<string>();
  for (const q of inquiries) {
    if (seen.has(q.leadId)) continue;
    // a person on the card since the inquiry came in (or who typed it in): they're already talking. Handing it to someone isn't
    const touched = await prisma.activity.findFirst({ where: { leadId: q.leadId, userId: { not: null }, createdAt: { gte: new Date(q.createdAt.getTime() - 5000) }, NOT: { kind: "status", text: { startsWith: "הלקוח שויך" } } }, select: { id: true } });
    if (touched) continue;
    const first = await prisma.inquiry.findFirst({ where: { leadId: q.leadId }, orderBy: { createdAt: "asc" }, select: { id: true } });
    const key = first?.id === q.id ? `welcome:${q.leadId}` : `welcome:${q.leadId}:${q.id}`;
    // one opening message in 30 days, whichever inquiry it was for
    const recent = await prisma.automationRun.findFirst({ where: { kind: "welcome", leadId: q.leadId, createdAt: { gte: new Date(ctx.now.getTime() - 30 * DAY) } }, select: { id: true } });
    if (recent) continue;
    seen.add(q.leadId);
    items.push({ key, leadId: q.leadId, meetingAt: null });
  }
  const done = await doneKeys(items.map((i) => i.key));
  await waStep(ctx, "welcome", items.filter((i) => !done.has(i.key)));
}

async function meetSet(ctx: Ctx) {
  const since = later(sinceOf(ctx.cfg.meetSet), new Date(ctx.now.getTime() - DAY));
  const ms = await prisma.meeting.findMany({ where: { status: "set", leadId: { not: null }, externalId: null, updatedAt: { gte: since }, startAt: { gt: ctx.now } }, select: meetingSelect, take: 200 });
  const items = ms.map((m) => ({ key: `meetSet:${m.id}:${m.startAt.toISOString()}`, leadId: m.leadId!, meetingId: m.id, meetingAt: m.startAt, sender: m.setBy?.name, car: m.carNumber }));
  const done = await doneKeys(items.map((i) => i.key));
  await waStep(ctx, "meetSet", items.filter((i) => !done.has(i.key)));
}

/** A reminder is not needed when the confirmation for the same time went out a short while ago. */
async function reminders(ctx: Ctx, key: "meetDayBefore" | "meetMorning" | "meet2h") {
  const horizon = key === "meet2h" ? 2 * HOUR : 3 * DAY;
  const ms = await prisma.meeting.findMany({ where: { status: "set", leadId: { not: null }, startAt: { gt: ctx.now, lte: new Date(ctx.now.getTime() + horizon) } }, select: meetingSelect, take: 300 });
  const isDue = key === "meet2h" ? twoHoursDue : key === "meetMorning" ? morningDue : dayBeforeDue;
  const due = ms.filter((m) => isDue(m.startAt, ctx.now));
  // a reminder is not needed right after the confirmation went out
  const freshFor = key === "meetDayBefore" ? 30 * MIN : 2 * HOUR;
  const items: Item[] = [];
  for (const m of due) {
    const k = `${key}:${m.id}:${m.startAt.toISOString()}`;
    // runs are stamped by the database clock, so "a short while ago" is measured from the real time
    const fresh = await runExists(`meetSet:${m.id}:${m.startAt.toISOString()}`, new Date(Date.now() - freshFor));
    // the day before: the template with the car number when one is set, else the one that asks for it
    const car = m.carNumber?.trim() || null;
    const step = key === "meetDayBefore" && !car && ctx.cfg.meetDayBefore.steps[1] ? 1 : undefined;
    if (key === "meetDayBefore" && car && !ctx.cfg.meetDayBefore.templateId) continue;
    items.push({ key: k, leadId: m.leadId!, meetingId: m.id, meetingAt: m.startAt, skip: fresh ? "אישור הפגישה נשלח לפני זמן קצר" : null, sender: m.setBy?.name, car, step });
  }
  const done = await doneKeys(items.map((i) => i.key));
  await waStep(ctx, key, items.filter((i) => !done.has(i.key)));
}

/**
 * The messages to a client who didn't answer: new runs start after a missed call, runs whose client was reached stop,
 * and the step that is due goes out (in the sending hours). After the third, the closing task.
 */
async function noAnswer(ctx: Ctx) {
  if (!waConfig()) return;
  await startNoAnswerRuns(ctx.now, sinceOf(ctx.cfg.noAnswer));
  const due = await prisma.leadFlow.findMany({ where: { kind: NO_ANSWER, status: "ACTIVE", nextAt: { lte: ctx.now } }, orderBy: { nextAt: "asc" }, take: 200 });
  for (const f of due) {
    const stop = await stopReason(f);
    if (stop) {
      await stopFlow(f.leadId, stop.why, { note: stop.note });
      continue;
    }
    const step = f.step + 1;
    if (step > NA_STEPS) {
      await finishNoAnswer(f.id, f.leadId, ctx.now);
      continue;
    }
    if (!ctx.inHours) continue;
    const templateId = ctx.cfg.noAnswer.steps[step - 1];
    const t = templateId ? ctx.tpl.get(templateId) : null;
    // a step with no template is left out
    if (!templateId) {
      await prisma.leadFlow.update({ where: { id: f.id }, data: { step, nextAt: nextDue(step, ctx.now) } });
      continue;
    }
    // a template Meta hasn't approved (yet): the step waits, and after two days it is dropped with the run
    if (!t || t.status !== "APPROVED") {
      if (f.nextAt && ctx.now.getTime() - f.nextAt.getTime() > NA_STALE_MS) await stopFlow(f.leadId, "template", { note: t ? `״${t.title}״` : null });
      continue;
    }
    const key = `${NO_ANSWER}:${f.id}:${step}`;
    const out = await once(key, NO_ANSWER, { leadId: f.leadId }, () => sendAutoTemplate(f.leadId, t, `${AUTOS.noAnswer.title}, הודעה ${step} מתוך ${NA_STEPS}`, null));
    // the step was claimed before (another server, or a round that stopped half way): go by what happened to it
    const done = out ?? (await prisma.automationRun.findUnique({ where: { key }, select: { status: true, detail: true } }));
    if (!done || done.status === "SENDING") continue;
    if (done.status === "SENT") await prisma.leadFlow.update({ where: { id: f.id }, data: { step, nextAt: nextDue(step, ctx.now) } });
    else await stopFlow(f.leadId, done.status === "FAILED" ? "failed" : "template", { note: done.detail ?? null });
  }
}

async function afterMeet(ctx: Ctx) {
  const since = later(sinceOf(ctx.cfg.afterMeet), new Date(ctx.now.getTime() - 3 * DAY));
  const ms = await prisma.meeting.findMany({ where: { status: "held", leadId: { not: null }, externalId: null, updatedAt: { gte: since }, lead: { status: { not: "lost" } } }, select: meetingSelect, take: 200 });
  const items = ms.map((m) => ({ key: `afterMeet:${m.id}`, leadId: m.leadId!, meetingId: m.id, meetingAt: null }));
  const done = await doneKeys(items.map((i) => i.key));
  await waStep(ctx, "afterMeet", items.filter((i) => !done.has(i.key)));
}

async function slowLead(ctx: Ctx) {
  if (!ctx.inHours) return;
  const since = later(sinceOf(ctx.cfg.slowLead), new Date(ctx.now.getTime() - DAY));
  const leads = await prisma.lead.findMany({
    where: { status: "new", createdAt: { gte: since, lte: new Date(ctx.now.getTime() - 15 * MIN) }, activities: { none: { userId: { not: null } } }, ...notImportedLead },
    select: { id: true, name: true, ownerId: true, createdAt: true, project: { select: { name: true } }, owner: { select: { name: true } } },
    take: 100,
  });
  if (!leads.length) return;
  const done = await doneKeys(leads.map((l) => `slow:${l.id}`));
  const admins = await adminIds();
  for (const l of leads) {
    if (done.has(`slow:${l.id}`)) continue;
    await once(`slow:${l.id}`, "slowLead", { leadId: l.id }, async () => {
      const to = new Set([...admins, ...(l.ownerId ? [l.ownerId] : [])]);
      const waited = Math.round((ctx.now.getTime() - l.createdAt.getTime()) / MIN);
      let n = 0;
      for (const id of to) n += await sendToUser(id, { title: "ליד חדש מחכה", body: `${l.name}${l.project ? ` (${l.project.name})` : ""} מחכה ${waited} דקות ולא טופל${l.owner ? `. אצל ${l.owner.name}` : ""}`, url: `/leads/${l.id}`, tag: `slow-${l.id}` });
      return n ? { status: "SENT", detail: `נשלח ל-${n} מכשירים` } : { status: "SKIPPED", detail: "לאף אחד אין התראות פעילות בטלפון" };
    });
  }
}

/** The day in numbers, for the management. */
export async function dayNumbers(now: Date) {
  const n = wall(now);
  // the day's start in Israel time, as a real moment
  const start = new Date(now.getTime() - (n.getHours() * HOUR + n.getMinutes() * MIN + n.getSeconds() * 1000));
  const [leads, untouched, calls, answered, set, held, won] = await Promise.all([
    prisma.lead.count({ where: { createdAt: { gte: start } } }),
    prisma.lead.count({ where: { createdAt: { gte: start }, status: "new" } }),
    prisma.activity.count({ where: { createdAt: { gte: start }, kind: { in: ["call", "miss"] }, userId: { not: null } } }),
    prisma.activity.count({ where: { createdAt: { gte: start }, kind: "call", userId: { not: null } } }),
    prisma.meeting.count({ where: { createdAt: { gte: start } } }),
    prisma.meeting.count({ where: { status: "held", startAt: { gte: start, lte: now } } }),
    prisma.lead.count({ where: { status: "won", closedAt: { gte: start } } }),
  ]);
  return { leads, untouched, calls, answered, set, held, won };
}

async function daily(ctx: Ctx) {
  if (!dailyDue(ctx.now)) return;
  const key = `daily:${iso(ctx.now)}`;
  // turned on today after the summary's time: it starts tomorrow
  const on = sinceOf(ctx.cfg.daily);
  if (iso(on) === iso(ctx.now) && dailyDue(on)) return;
  await once(key, "daily", {}, async () => {
    const d = await dayNumbers(ctx.now);
    const body = `לידים חדשים ${d.leads} (${d.untouched} לא טופלו) · שיחות ${d.calls} (${d.answered} עם מענה) · פגישות שנקבעו ${d.set} · התקיימו ${d.held} · עסקאות ${d.won}`;
    let n = 0;
    for (const id of await adminIds()) n += await sendToUser(id, { title: "סיכום היום", body, url: "/dashboard", tag: key });
    return n ? { status: "SENT", detail: body } : { status: "SKIPPED", detail: `לאף מנהל אין התראות פעילות בטלפון. ${body}` };
  });
}

async function doneKeys(keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const rows = await prisma.automationRun.findMany({ where: { key: { in: keys } }, select: { key: true } });
  return new Set(rows.map((r) => r.key));
}

const STEPS: Record<AutoKey, (ctx: Ctx) => Promise<void>> = {
  welcome,
  meetSet,
  meetDayBefore: (ctx) => reminders(ctx, "meetDayBefore"),
  meetMorning: (ctx) => reminders(ctx, "meetMorning"),
  meet2h: (ctx) => reminders(ctx, "meet2h"),
  noAnswer,
  afterMeet,
  slowLead,
  daily,
};

/** One round: every automation that is on, in turn. */
export async function runAutomations(now = new Date()): Promise<void> {
  const cfg = await getAutoConfig();
  const on = AUTO_KEYS.filter((k) => cfg[k].on);
  if (!on.length) return;
  const ids = on.flatMap((k) => [cfg[k].templateId, ...cfg[k].steps]).filter((x): x is string => !!x);
  const [rules, tpls] = await Promise.all([getRules(), prisma.waTemplate.findMany({ where: { id: { in: ids } } })]);
  const ctx: Ctx = { now, cfg, rules, tpl: new Map(tpls.map((t) => [t.id, t])), inHours: inHours(rules, wall(now)) };
  for (const k of on) {
    try {
      await STEPS[k](ctx);
    } catch (e) {
      console.error("[automations] step failed", k, e);
    }
  }
}

let busy = false;

/** Started once with the server: a round every minute, never two at once. */
export function startAutomations() {
  const g = globalThis as { __automations?: NodeJS.Timeout };
  if (g.__automations) return;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await runAutomations();
      const { capiTick } = await import("./capi");
      await capiTick();
      // the tax refunds' sheets: new rows, every few minutes
      const { syncTaxSheetsIfStale } = await import("./taxSheets");
      await syncTaxSheetsIfStale();
    } catch (e) {
      console.error("[automations] round failed", e);
    } finally {
      busy = false;
    }
  };
  g.__automations = setInterval(tick, 60_000);
  setTimeout(tick, 20_000);
}
