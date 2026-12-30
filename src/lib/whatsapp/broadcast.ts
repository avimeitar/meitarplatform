// Broadcasts: one approved template to many clients. A draft keeps who it is for (a filter of the clients list, or
// clients chosen by hand), the template, how each field is filled in, and when to send. Confirming it fixes the list
// of recipients; the sender, in the background, sends them in small batches, only in the sending hours and within
// the number's daily limit, and stops by itself when Meta reports a problem that would hurt the number.
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { leadsQuery, VIEW_KEYS } from "@/lib/crm/leadViews";
import { leadScope } from "@/lib/crm/views";
import { waDigits } from "@/lib/phone";
import type { CurrentUser } from "@/lib/session";
import { apiHookRoute, apiPhoneInfo, apiSendTemplate, WaApiError, type HookRoute, type PhoneInfo } from "./api";
import { waConfig, WaUserError, type WaConfig } from "./config";
import { chatFor, previewOf, requireConfig } from "./chat";
import { waErrorInfo } from "./errors";
import { PHONE_KEY } from "./inbound";
import { setOptOut } from "./optout";
import { brakeCheck, guardCheck, guardResume } from "./guard";
import { getRules, inHours, nextOpening, type WaRules } from "./rules";
import { cleanParam, fieldsOf, fillBody, isLeadField, leadField, leadValues, orderButtons, parseButtons, resolveParams, sendComponents, type Fill } from "./templates";

export const MAX_RECIPIENTS = 10_000;
/** After confirming, this long to change one's mind before anything goes out. */
export const CANCEL_MS = 10_000;
const BATCH = 30;
const AT_ONCE = 5;
const MAX_TRIES = 5;

export const BC_STATUS: Record<string, string> = { DRAFT: "טיוטה", SCHEDULED: "מתוזמן", SENDING: "נשלח עכשיו", PAUSED: "נעצר", DONE: "הסתיים", CANCELED: "בוטל" };

// ---------------------------------------------------------------- who

export type Audience = { mode: "filter"; filter: Record<string, string> } | { mode: "ids"; ids: string[] };

export function cleanAudience(raw: unknown): Audience {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (r.mode === "ids") return { mode: "ids", ids: [...new Set((Array.isArray(r.ids) ? r.ids : []).map(String).filter((x) => /^[a-z0-9]{10,40}$/i.test(x)))].slice(0, MAX_RECIPIENTS) };
  const f = (r.filter ?? {}) as Record<string, unknown>;
  const filter: Record<string, string> = {};
  for (const k of [...VIEW_KEYS, "q"]) {
    const v = f[k];
    if (typeof v === "string" && v.trim() && v.length <= 400 && k !== "sort") filter[k] = v.trim();
  }
  return { mode: "filter", filter };
}

/** The clients the audience means, before anything is left out: only clients this person may see. Null: too many. */
export async function audienceLeadIds(u: CurrentUser, a: Audience): Promise<string[] | null> {
  const where: Prisma.LeadWhereInput = a.mode === "ids" ? { AND: [{ id: { in: a.ids } }, leadScope(u)] } : leadsQuery(u, a.filter).where;
  const rows = await prisma.lead.findMany({ where, select: { id: true }, orderBy: { createdAt: "asc" }, take: MAX_RECIPIENTS + 1 });
  return rows.length > MAX_RECIPIENTS ? null : rows.map((r) => r.id);
}

/** An Israeli number that is not a mobile (or a 07 number) is a landline: WhatsApp can't reach it. */
export const reachable = (phone: string) => !phone.startsWith("+972") || /^\+972[57]/.test(phone);

export type Excluded = { optout: number; consent: number; bad: number; recent: number };
export type Plan = { total: number; ids: string[]; excluded: Excluded; over: boolean };

/**
 * Who will get it, and who is left out and why, each client counted once, in this order: asked to be removed, no
 * consent (marketing only), a number WhatsApp can't reach (a landline, or Meta said it is not on WhatsApp), and a
 * broadcast in the last few days (when that is chosen).
 */
export async function planAudience(u: CurrentUser, b: { audience: unknown; skipRecent: boolean; marketing: boolean }, rules: WaRules, now = new Date()): Promise<Plan> {
  const all = await audienceLeadIds(u, cleanAudience(b.audience));
  if (!all) return { total: MAX_RECIPIENTS + 1, ids: [], excluded: { optout: 0, consent: 0, bad: 0, recent: 0 }, over: true };
  const leads = await prisma.lead.findMany({ where: { id: { in: all } }, select: { id: true, phone: true, consent: true, optOutAt: true }, orderBy: { createdAt: "asc" } });
  const failedNumbers = new Set(
    (
      await prisma.broadcastRecipient.findMany({ where: { leadId: { in: all }, errorCode: 131026 }, select: { leadId: true, phone: true } })
    ).map((r) => `${r.leadId}:${r.phone}`),
  );
  const recent =
    b.skipRecent && rules.gapDays > 0
      ? new Set((await prisma.broadcastRecipient.findMany({ where: { leadId: { in: all }, sentAt: { gte: new Date(now.getTime() - rules.gapDays * 86_400_000) } }, select: { leadId: true } })).map((r) => r.leadId))
      : new Set<string>();
  const excluded: Excluded = { optout: 0, consent: 0, bad: 0, recent: 0 };
  const ids: string[] = [];
  for (const l of leads) {
    if (l.optOutAt) excluded.optout++;
    else if (b.marketing && !l.consent) excluded.consent++;
    else if (!reachable(l.phone) || failedNumbers.has(`${l.id}:${l.phone}`)) excluded.bad++;
    else if (recent.has(l.id)) excluded.recent++;
    else ids.push(l.id);
  }
  return { total: leads.length, ids, excluded, over: false };
}

// ---------------------------------------------------------------- the daily limit

export const TIER_LIMIT: Record<string, number> = { TIER_50: 50, TIER_250: 250, TIER_1K: 1000, TIER_2K: 2000, TIER_10K: 10_000, TIER_100K: 100_000, TIER_UNLIMITED: 1_000_000 };

export type PhoneState = PhoneInfo & { at?: string; qualityEvent?: string | null; limit?: string | null; error?: string | null; route?: HookRoute | null };

export async function phoneState(): Promise<PhoneState> {
  const row = await prisma.setting.findUnique({ where: { key: PHONE_KEY } });
  return (row?.value ?? {}) as PhoneState;
}

/** Asks Meta about the number (name, quality, limit) and keeps the answer. */
export async function refreshPhone(cfg: WaConfig | null = waConfig()): Promise<PhoneState> {
  const prev = await phoneState();
  let next: PhoneState;
  if (!cfg) return prev;
  try {
    const [info, route] = await Promise.all([apiPhoneInfo(cfg), apiHookRoute(cfg).catch(() => null)]);
    next = { ...prev, ...info, route, at: new Date().toISOString(), error: null };
  } catch (e) {
    next = { ...prev, at: new Date().toISOString(), error: e instanceof WaApiError && e.code != null ? waErrorInfo(e.code, e.message).text : "לא הצלחנו להגיע ל-Meta" };
  }
  await prisma.setting.upsert({ where: { key: PHONE_KEY }, create: { key: PHONE_KEY, value: next as never }, update: { value: next as never } });
  return next;
}

export function dailyLimit(p: PhoneState): number {
  const tier = p.limit || p.messaging_limit_tier;
  return (tier && TIER_LIMIT[tier]) || 250;
}

/** Different clients who got a template from the business in the last 24 hours: what Meta's daily limit counts. */
export async function usedToday(now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - 24 * 3600_000);
  const rows = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(DISTINCT "chatId")::bigint AS n FROM "WaMessage"
    WHERE direction = 'out' AND kind = 'template' AND status <> 'FAILED' AND "createdAt" >= ${since}`;
  return Number(rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------- drafts

export type Draft = { name: string; templateId: string | null; audience: Audience; skipRecent: boolean; fill: Fill; sendAt: Date | null };

export function cleanFill(raw: unknown): Fill {
  const out: Fill = {};
  const r = (raw ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(r).slice(0, 30)) {
    const x = (v ?? {}) as Record<string, unknown>;
    out[k.slice(0, 30)] = {
      from: x.from === "fixed" ? "fixed" : "lead",
      ...(typeof x.value === "string" ? { value: x.value.slice(0, 200) } : {}),
      ...(typeof x.fallback === "string" ? { fallback: x.fallback.slice(0, 200) } : {}),
    };
  }
  return out;
}

export async function createDraft(u: CurrentUser, audience: Audience, name?: string): Promise<string> {
  const b = await prisma.broadcast.create({ data: { name: (name || "דיוור חדש").slice(0, 80), audience: audience as never, createdById: u.id } });
  return b.id;
}

export async function saveDraft(id: string, d: Partial<Draft>): Promise<void> {
  const b = await prisma.broadcast.findUnique({ where: { id }, select: { status: true } });
  if (!b) throw new WaUserError("הדיוור לא נמצא");
  if (b.status !== "DRAFT") throw new WaUserError("אפשר לשנות רק דיוור שעוד לא אושר");
  await prisma.broadcast.update({
    where: { id },
    data: {
      ...(d.name !== undefined ? { name: d.name.replace(/\s+/g, " ").trim().slice(0, 80) || "דיוור חדש" } : {}),
      ...(d.templateId !== undefined ? { templateId: d.templateId } : {}),
      ...(d.audience !== undefined ? { audience: d.audience as never } : {}),
      ...(d.skipRecent !== undefined ? { skipRecent: d.skipRecent } : {}),
      ...(d.fill !== undefined ? { fill: d.fill as never } : {}),
      ...(d.sendAt !== undefined ? { sendAt: d.sendAt } : {}),
    },
  });
}

/** What is still missing before a draft can be confirmed, in words. */
export function draftProblems(b: { templateId: string | null; sendAt: Date | null; fill: Fill }, t: { status: string; body: string } | null, recipients: number, now = new Date()): string[] {
  const out: string[] = [];
  if (!recipients) out.push("אין אף לקוח שיקבל את הדיוור");
  if (!b.templateId || !t) out.push("צריך לבחור תבנית");
  else if (t.status !== "APPROVED") out.push("אפשר לשלוח רק תבנית ש-Meta אישרה");
  if (t)
    for (const f of fieldsOf(t.body)) {
      const how = b.fill[f];
      if ((!isLeadField(f) || how?.from === "fixed") && !how?.value?.trim()) out.push(`צריך לכתוב מה ייכנס בשדה {${f}}`);
    }
  if (b.sendAt && b.sendAt.getTime() < now.getTime() - 60_000) out.push("המועד שנבחר כבר עבר");
  return out;
}

/** Confirms a draft: fixes who gets it and schedules it. For CANCEL_MS it can still be taken back. */
export async function confirmBroadcast(u: CurrentUser, id: string, now = new Date()): Promise<{ count: number; sendAt: Date }> {
  requireConfig();
  const rules = await getRules();
  const b = await prisma.broadcast.findUnique({ where: { id }, include: { template: true } });
  if (!b) throw new WaUserError("הדיוור לא נמצא");
  if (b.status !== "DRAFT") throw new WaUserError("הדיוור הזה כבר אושר");
  const plan = await planAudience(u, { audience: b.audience, skipRecent: b.skipRecent, marketing: b.template?.category === "MARKETING" }, rules, now);
  if (plan.over) throw new WaUserError(`אפשר לשלוח עד ${MAX_RECIPIENTS.toLocaleString("en-US")} לקוחות בדיוור אחד`);
  const fill = cleanFill(b.fill);
  const problems = draftProblems({ templateId: b.templateId, sendAt: b.sendAt, fill }, b.template, plan.ids.length, now);
  if (problems.length) throw new WaUserError(problems[0]);
  const phones = new Map((await prisma.lead.findMany({ where: { id: { in: plan.ids } }, select: { id: true, phone: true } })).map((l) => [l.id, l.phone]));
  const sendAt = new Date(Math.max(b.sendAt?.getTime() ?? 0, now.getTime() + CANCEL_MS));
  await prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Broadcast" WHERE id = ${id} FOR UPDATE`;
      if (locked[0]?.status !== "DRAFT") throw new WaUserError("הדיוור הזה כבר אושר");
      for (let i = 0; i < plan.ids.length; i += 1000)
        await tx.broadcastRecipient.createMany({ data: plan.ids.slice(i, i + 1000).map((leadId) => ({ broadcastId: id, leadId, phone: phones.get(leadId) ?? "" })), skipDuplicates: true });
      await tx.broadcast.update({ where: { id }, data: { status: "SCHEDULED", confirmedAt: now, confirmedById: u.id, sendAt, fill: fill as never, pausedWhy: null } });
    },
    { timeout: 60_000 },
  );
  return { count: plan.ids.length, sendAt };
}

/** Takes a confirmation back, while nothing went out yet: the broadcast is a draft again. */
export async function unconfirm(id: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "Broadcast" WHERE id = ${id} FOR UPDATE`;
    if (locked[0]?.status !== "SCHEDULED") throw new WaUserError("הדיוור כבר התחיל לצאת. אפשר לעצור אותו");
    await tx.broadcastRecipient.deleteMany({ where: { broadcastId: id } });
    await tx.broadcast.update({ where: { id }, data: { status: "DRAFT", confirmedAt: null, confirmedById: null } });
  });
}

export async function pauseBroadcast(id: string, by: { name: string }): Promise<void> {
  const r = await prisma.broadcast.updateMany({ where: { id, status: { in: ["SENDING", "SCHEDULED"] } }, data: { status: "PAUSED", pausedWhy: `נעצר על ידי ${by.name}` } });
  if (!r.count) throw new WaUserError("הדיוור לא נשלח עכשיו");
}

export async function resumeBroadcast(id: string): Promise<void> {
  const b = await prisma.broadcast.findUnique({ where: { id }, include: { template: { select: { status: true, title: true } } } });
  if (!b || b.status !== "PAUSED") throw new WaUserError("הדיוור לא עצור");
  const blocked = await guardResume(id, b.pausedWhy);
  if (blocked) throw new WaUserError(blocked);
  if (b.template?.status !== "APPROVED") throw new WaUserError(`התבנית ״${b.template?.title ?? ""}״ לא מאושרת כרגע ב-Meta, ולכן אי אפשר להמשיך`);
  await prisma.broadcastRecipient.updateMany({ where: { broadcastId: id, status: "QUEUED" }, data: { nextTryAt: null } });
  await prisma.broadcast.update({ where: { id }, data: { status: b.startedAt ? "SENDING" : "SCHEDULED", pausedWhy: null, ...(b.startedAt ? {} : { sendAt: new Date() }) } });
}

/** Stops for good: whoever did not get it yet won't. */
export async function cancelBroadcast(id: string): Promise<void> {
  const b = await prisma.broadcast.findUnique({ where: { id }, select: { status: true } });
  if (!b || !["SCHEDULED", "SENDING", "PAUSED"].includes(b.status)) throw new WaUserError("אי אפשר לבטל את הדיוור הזה");
  await prisma.broadcastRecipient.updateMany({ where: { broadcastId: id, status: "QUEUED" }, data: { status: "SKIPPED", error: "הדיוור בוטל לפני שההודעה יצאה" } });
  await prisma.broadcast.update({ where: { id }, data: { status: "CANCELED", finishedAt: new Date() } });
}

// ---------------------------------------------------------------- the words for one client

type LeadForSend = { id: string; name: string; phone: string; consent: boolean; optOutAt: Date | null; owner: { name: string } | null; project: { name: string } | null };

async function meetingsOf(ids: string[], now: Date): Promise<Map<string, Date>> {
  const rows = await prisma.meeting.findMany({ where: { leadId: { in: ids }, status: "set", startAt: { gte: now } }, orderBy: { startAt: "asc" }, select: { leadId: true, startAt: true } });
  const m = new Map<string, Date>();
  for (const r of rows) if (r.leadId && !m.has(r.leadId)) m.set(r.leadId, r.startAt);
  return m;
}

/** The fields filled in for one client, as the broadcast says. */
export function paramsFor(body: string, lead: LeadForSend, sender: string | null, meetingAt: Date | null, fill: Fill) {
  const own = leadValues({ name: lead.name, owner: lead.owner?.name, project: lead.project?.name, sender, meetingAt });
  return resolveParams(body, own, fill);
}

/** A few clients the draft goes to, with the message as each would read it: the preview on the screen. */
export async function samples(ids: string[], t: { body: string }, fill: Fill, sender: string, now = new Date()) {
  const leads = await prisma.lead.findMany({ where: { id: { in: ids.slice(0, 8) } }, include: { owner: { select: { name: true } }, project: { select: { name: true } } } });
  const meetings = await meetingsOf(leads.map((l) => l.id), now);
  return leads.map((l) => {
    const r = paramsFor(t.body, l, sender, meetings.get(l.id) ?? null, fill);
    return { name: l.name, values: r.values, missing: r.missing };
  });
}

/** One message to a number of one's own, to see it on a phone before confirming. */
export async function testSend(u: CurrentUser, id: string, phone: string): Promise<void> {
  const cfg = requireConfig();
  const b = await prisma.broadcast.findUnique({ where: { id }, include: { template: true } });
  if (!b?.template || b.template.status !== "APPROVED") throw new WaUserError("צריך לבחור תבנית מאושרת");
  const rules = await getRules();
  const plan = await planAudience(u, { audience: b.audience, skipRecent: b.skipRecent, marketing: b.template.category === "MARKETING" }, rules);
  const [s] = await samples(plan.ids, b.template, cleanFill(b.fill), u.name);
  const own = s?.values ?? {};
  const r = resolveParams(b.template.body, own, cleanFill(b.fill));
  if (r.missing.length) throw new WaUserError(`צריך למלא: ${r.missing.map((m) => `{${m}}`).join(", ")}`);
  const buttons = parseButtons(b.template.buttons);
  let waId: string;
  try {
    waId = await apiSendTemplate(cfg, waDigits(phone), { name: b.template.name, language: b.template.language, components: sendComponents({ buttons }, r.params) });
  } catch (e) {
    throw new WaUserError(`הודעת הבדיקה לא נשלחה: ${waErrorInfo(e instanceof WaApiError ? e.code : null, e instanceof Error ? e.message : null).text}`);
  }
  const chat = await chatFor(phone);
  const text = fillBody(b.template.body, r.values);
  await prisma.waMessage.create({ data: { chatId: chat.id, direction: "out", waId, kind: "template", text, header: b.template.header, footer: b.template.footer, buttons: orderButtons(buttons).map((x) => x.text), templateId: b.template.id, status: "SENT", userId: u.id } });
  await prisma.waChat.update({ where: { id: chat.id }, data: { lastAt: new Date(), preview: previewOf("template", text) } });
}

// ---------------------------------------------------------------- what the draft screen shows

/** A field of the system's that some clients have no value for: how many, and what they see instead (null: they are left out). */
export type Gap = { field: string; count: number; instead: string | null };
export type PlanView = {
  status: string;
  total: number;
  send: number;
  over: boolean;
  excluded: Excluded;
  gaps: Gap[];
  /** Clients who won't get it because a field has nothing to show. */
  skip: number;
  limit: number;
  room: number;
  /** When it would start going out: the time chosen, moved to the next sending hours when it falls outside them. */
  startAt: string;
  samples: { name: string; values: Record<string, string>; missing: string[] }[];
  problems: string[];
};

export async function planView(u: CurrentUser, id: string, now = new Date()): Promise<PlanView> {
  const b = await prisma.broadcast.findUnique({ where: { id }, include: { template: true } });
  if (!b) throw new WaUserError("הדיוור לא נמצא");
  const rules = await getRules();
  const plan = await planAudience(u, { audience: b.audience, skipRecent: b.skipRecent, marketing: b.template?.category === "MARKETING" }, rules, now);
  const fill = cleanFill(b.fill);
  const limit = dailyLimit(await phoneState());
  const room = Math.max(0, limit - (await usedToday(now)));
  const gaps: Gap[] = [];
  let skip = 0;
  const t = b.template;
  // the system's fields each client fills in by themselves; the sender is whoever confirms, so never missing
  const own = t ? fieldsOf(t.body).filter((f) => isLeadField(f) && f !== "נציג" && fill[f]?.from !== "fixed") : [];
  if (t && own.length && plan.ids.length) {
    const leads = await prisma.lead.findMany({ where: { id: { in: plan.ids } }, select: { id: true, name: true, owner: { select: { name: true } }, project: { select: { name: true } } } });
    const meetings = await meetingsOf(plan.ids, now);
    const counts = new Map<string, number>();
    for (const l of leads) {
      const v = leadValues({ name: l.name, owner: l.owner?.name, project: l.project?.name, sender: u.name, meetingAt: meetings.get(l.id) ?? null });
      let left = false;
      for (const f of own) {
        if (cleanParam(v[f as keyof typeof v])) continue;
        counts.set(f, (counts.get(f) ?? 0) + 1);
        if (!cleanParam(fill[f]?.fallback ?? leadField(f)?.fallback ?? "")) left = true;
      }
      if (left) skip++;
    }
    for (const f of own) {
      const count = counts.get(f) ?? 0;
      if (count) gaps.push({ field: f, count, instead: cleanParam(fill[f]?.fallback ?? leadField(f)?.fallback ?? "") || null });
    }
  }
  const at = b.sendAt && b.sendAt > now ? b.sendAt : now;
  return {
    status: b.status,
    total: plan.total,
    send: plan.ids.length,
    over: plan.over,
    excluded: plan.excluded,
    gaps,
    skip,
    limit,
    room,
    startAt: nextOpening(rules, at).toISOString(),
    samples: t ? await samples(plan.ids, t, fill, u.name, now) : [],
    problems: draftProblems({ templateId: b.templateId, sendAt: b.sendAt, fill }, t, plan.ids.length - skip, now),
  };
}

// ---------------------------------------------------------------- the sender, in the background

type Claimed = { id: string; leadId: string; phone: string; tries: number };

async function finishIfDone(id: string, now: Date) {
  const left = await prisma.broadcastRecipient.count({ where: { broadcastId: id, status: { in: ["QUEUED", "SENDING"] } } });
  if (!left) await prisma.broadcast.updateMany({ where: { id, status: "SENDING" }, data: { status: "DONE", finishedAt: now } });
}

async function sendBatch(cfg: WaConfig, b: { id: string; name: string; fill: unknown; confirmedById: string | null; template: { id: string; name: string; language: string; title: string; status: string; category: string; body: string; header: string | null; headerKind: string; footer: string | null; buttons: unknown } | null }, room: number, now: Date): Promise<number> {
  const t = b.template;
  if (!t || t.status !== "APPROVED") {
    await prisma.broadcast.update({ where: { id: b.id }, data: { status: "PAUSED", pausedWhy: `התבנית ״${t?.title ?? ""}״ לא מאושרת כרגע ב-Meta` } });
    return 0;
  }
  const take = Math.min(BATCH, room);
  if (take <= 0) return 0;
  const claimed = await prisma.$queryRaw<Claimed[]>`
    UPDATE "BroadcastRecipient" SET status = 'SENDING', tries = tries + 1
    WHERE id IN (
      SELECT id FROM "BroadcastRecipient"
      WHERE "broadcastId" = ${b.id} AND status = 'QUEUED' AND ("nextTryAt" IS NULL OR "nextTryAt" <= ${now})
      ORDER BY id LIMIT ${take} FOR UPDATE SKIP LOCKED
    )
    RETURNING id, "leadId", phone, tries`;
  if (!claimed.length) {
    await finishIfDone(b.id, now);
    return 0;
  }
  const fill = cleanFill(b.fill);
  const buttons = parseButtons(t.buttons);
  const sender = b.confirmedById ? ((await prisma.user.findUnique({ where: { id: b.confirmedById }, select: { name: true } }))?.name ?? null) : null;
  const leads = new Map(
    (await prisma.lead.findMany({ where: { id: { in: claimed.map((c) => c.leadId) } }, include: { owner: { select: { name: true } }, project: { select: { name: true } } } })).map((l) => [l.id, l]),
  );
  const meetings = await meetingsOf([...leads.keys()], now);
  let paused = false;
  let sent = 0;

  const one = async (c: Claimed) => {
    if (paused) {
      await prisma.broadcastRecipient.update({ where: { id: c.id }, data: { status: "QUEUED", tries: { decrement: 1 } } });
      return;
    }
    const lead = leads.get(c.leadId);
    const skip = (error: string) => prisma.broadcastRecipient.update({ where: { id: c.id }, data: { status: "SKIPPED", error } });
    if (!lead) return void (await skip("הלקוח נמחק"));
    if (lead.optOutAt) return void (await skip("ביקש הסרה מהודעות שיווקיות"));
    if (t.category === "MARKETING" && !lead.consent) return void (await skip("אין אישור לקבל הודעות שיווקיות"));
    const r = paramsFor(t.body, lead, sender, meetings.get(lead.id) ?? null, fill);
    if (r.missing.length) return void (await skip(`אין ערך לשדה ${r.missing.map((m) => `{${m}}`).join(", ")}`));
    const phone = lead.phone || c.phone;
    try {
      const waId = await apiSendTemplate(cfg, waDigits(phone), { name: t.name, language: t.language, components: sendComponents({ buttons }, r.params) });
      const at = new Date();
      await prisma.broadcastRecipient.update({ where: { id: c.id }, data: { status: "SENT", waId, sentAt: at, phone, params: r.values, error: null, errorCode: null } });
      sent++;
      const chat = await chatFor(phone, lead.id);
      const text = fillBody(t.body, r.values);
      await prisma.waMessage.create({
        data: { chatId: chat.id, direction: "out", waId: `${waId}`, kind: "template", text, header: t.headerKind === "text" ? t.header : null, footer: t.footer, buttons: orderButtons(buttons).map((x) => x.text), templateId: t.id, broadcastId: b.id, status: "SENT", createdAt: at },
      });
      await prisma.waChat.update({ where: { id: chat.id }, data: { lastAt: at, preview: previewOf("template", text) } });
      await prisma.activity.create({ data: { leadId: lead.id, kind: "wa", direction: "out", text: `נשלח הדיוור ״${b.name}״`, auto: text.slice(0, 300), userId: b.confirmedById } });
    } catch (e) {
      const code = e instanceof WaApiError ? e.code : null;
      const info = waErrorInfo(code, e instanceof Error ? e.message : null);
      if (info.kind === "pause") {
        paused = true;
        await prisma.broadcastRecipient.update({ where: { id: c.id }, data: { status: "QUEUED", tries: { decrement: 1 } } });
        await prisma.broadcast.updateMany({ where: { id: b.id, status: "SENDING" }, data: { status: "PAUSED", pausedWhy: info.text } });
        return;
      }
      if (info.kind === "retry" && c.tries < MAX_TRIES) {
        await prisma.broadcastRecipient.update({ where: { id: c.id }, data: { status: "QUEUED", nextTryAt: new Date(Date.now() + 2 ** c.tries * 60_000), errorCode: code, error: info.text } });
        return;
      }
      await prisma.broadcastRecipient.update({ where: { id: c.id }, data: { status: "FAILED", errorCode: code, error: info.text } });
      if (info.kind === "optout") await setOptOut(lead.id, "meta", null);
    }
  };

  for (let i = 0; i < claimed.length; i += AT_ONCE) await Promise.all(claimed.slice(i, i + AT_ONCE).map((c) => one(c).catch((e) => console.error("[whatsapp] broadcast send failed", e))));
  await finishIfDone(b.id, now);
  return sent;
}

let busy = false;
let lastPhoneCheck = 0;
let lastGuard = 0;

/** One round of the sender: starts what is due, then sends a batch of each running broadcast. */
export async function tick(now = new Date()): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const cfg = waConfig();
    if (!cfg) return;
    if (Date.now() - lastPhoneCheck > 3600_000) {
      lastPhoneCheck = Date.now();
      await refreshPhone(cfg).catch(() => {});
    }
    // the number's guard: a drop in quality stops every broadcast
    if (Date.now() - lastGuard > 60_000) {
      lastGuard = Date.now();
      await guardCheck(now).catch((e) => console.error("[whatsapp] guard failed", e));
    }
    await prisma.broadcast.updateMany({ where: { status: "SCHEDULED", sendAt: { lte: now } }, data: { status: "SENDING", startedAt: now } });
    // a send cut off in the middle (the server restarted): it may have gone out, so it is not sent again
    await prisma.broadcastRecipient.updateMany({
      where: { status: "SENDING", broadcast: { updatedAt: { lt: new Date(now.getTime() - 5 * 60_000) } } },
      data: { status: "FAILED", error: "השליחה נקטעה באמצע. כדי לא לשלוח פעמיים, ההודעה לא נשלחה שוב" },
    });
    const rules = await getRules();
    if (!inHours(rules, now)) return;
    const running = await prisma.broadcast.findMany({ where: { status: "SENDING" }, orderBy: { startedAt: "asc" }, include: { template: true } });
    if (!running.length) return;
    let room = dailyLimit(await phoneState()) - (await usedToday(now));
    for (const b of running) {
      if (room <= 0) break;
      room -= await sendBatch(cfg, b, room, now);
      await brakeCheck(b.id, now).catch((e) => console.error("[whatsapp] brake failed", e));
      await prisma.broadcast.update({ where: { id: b.id }, data: { updatedAt: new Date() } }).catch(() => {});
    }
  } catch (e) {
    console.error("[whatsapp] sender failed", e);
  } finally {
    busy = false;
  }
}

export function startWhatsAppSender() {
  const g = globalThis as { __meitarWaSender?: ReturnType<typeof setInterval> };
  if (g.__meitarWaSender || !waConfig()) return;
  g.__meitarWaSender = setInterval(() => void tick(), 3000);
}

// ---------------------------------------------------------------- numbers for the screens

export type Counts = { total: number; queued: number; sent: number; delivered: number; read: number; replied: number; optedOut: number; failed: number; skipped: number };

export async function countsOf(ids: string[]): Promise<Map<string, Counts>> {
  const out = new Map<string, Counts>();
  if (!ids.length) return out;
  const rows = await prisma.$queryRaw<{ id: string; total: bigint; queued: bigint; sent: bigint; delivered: bigint; read: bigint; replied: bigint; optedout: bigint; failed: bigint; skipped: bigint }[]>`
    SELECT "broadcastId" AS id,
      COUNT(*)::bigint AS total,
      COUNT(*) FILTER (WHERE status IN ('QUEUED','SENDING'))::bigint AS queued,
      COUNT(*) FILTER (WHERE "sentAt" IS NOT NULL)::bigint AS sent,
      COUNT(*) FILTER (WHERE status IN ('DELIVERED','READ') OR "repliedAt" IS NOT NULL)::bigint AS delivered,
      COUNT(*) FILTER (WHERE status = 'READ' OR "repliedAt" IS NOT NULL)::bigint AS read,
      COUNT(*) FILTER (WHERE "repliedAt" IS NOT NULL)::bigint AS replied,
      COUNT(*) FILTER (WHERE "optedOutAt" IS NOT NULL)::bigint AS optedout,
      COUNT(*) FILTER (WHERE status = 'FAILED')::bigint AS failed,
      COUNT(*) FILTER (WHERE status = 'SKIPPED')::bigint AS skipped
    FROM "BroadcastRecipient" WHERE "broadcastId" = ANY(${ids}) GROUP BY "broadcastId"`;
  for (const r of rows)
    out.set(r.id, {
      total: Number(r.total),
      queued: Number(r.queued),
      sent: Number(r.sent),
      delivered: Number(r.delivered),
      read: Number(r.read),
      replied: Number(r.replied),
      optedOut: Number(r.optedout),
      failed: Number(r.failed),
      skipped: Number(r.skipped),
    });
  return out;
}

export const emptyCounts = (): Counts => ({ total: 0, queued: 0, sent: 0, delivered: 0, read: 0, replied: 0, optedOut: 0, failed: 0, skipped: 0 });
