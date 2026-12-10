// Meta's Conversions API for leads from Facebook and Instagram forms: when such a client gets a meeting, comes to it,
// or signs, the stage goes back to Meta with the form's lead id. Meta then learns which leads become deals, and the
// campaigns look for more like them. Each stage of each client goes once (kept in AutomationRun as "capi:<stage>:<lead>").
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { DAY } from "@/lib/crm/dates";
import { metaConfig, openToken, sealToken } from "@/lib/meta";

export const CAPI_KEY = "meta.capi";
export const STAGES = {
  meet: { event: "Meeting Scheduled", label: "נקבעה פגישה" },
  held: { event: "Meeting Held", label: "התקיימה פגישה" },
  won: { event: "Deal Won", label: "נחתמה עסקה" },
} as const;
export type Stage = keyof typeof STAGES;

export type CapiSettings = { on: boolean; datasetId: string; token: string | null; testCode: string; since: string | null };

export function cleanCapi(raw: unknown): CapiSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<CapiSettings>;
  return {
    on: r.on === true,
    datasetId: typeof r.datasetId === "string" ? r.datasetId : "",
    token: typeof r.token === "string" && r.token ? r.token : null,
    testCode: typeof r.testCode === "string" ? r.testCode : "",
    since: typeof r.since === "string" ? r.since : null,
  };
}

export async function getCapi(): Promise<CapiSettings> {
  const row = await prisma.setting.findUnique({ where: { key: CAPI_KEY } });
  return cleanCapi(row?.value);
}

/** token: a new access token, or undefined to keep the one stored. */
export async function saveCapi(next: { on: boolean; datasetId: string; token?: string; testCode: string }, now = new Date()): Promise<CapiSettings> {
  const was = await getCapi();
  const s: CapiSettings = {
    on: next.on,
    datasetId: next.datasetId.trim(),
    token: next.token ? sealToken(next.token.trim()) : was.token,
    testCode: next.testCode.trim(),
    since: next.on ? (was.on && was.since ? was.since : now.toISOString()) : null,
  };
  await prisma.setting.upsert({ where: { key: CAPI_KEY }, create: { key: CAPI_KEY, value: s as never }, update: { value: s as never } });
  return s;
}

const fake = () => process.env.NODE_ENV !== "production" && process.env.META_CAPI_FAKE === "1";

/** The phone as Meta hashes it: digits with the country code, no plus, then SHA-256. */
export const hashPhone = (e164: string) => createHash("sha256").update(e164.replace(/\D/g, "")).digest("hex");

/** One event as Meta wants it for CRM leads. The lead id is a long number: written as digits, never rounded through a JS number. */
export function eventJson(stage: Stage, leadgenId: string, phone: string, at: Date): string {
  const body = {
    event_name: STAGES[stage].event,
    event_time: Math.floor(at.getTime() / 1000),
    action_source: "system_generated",
    custom_data: { event_source: "crm", lead_event_source: "Meitar CRM" },
    user_data: { lead_id: "__LEAD__", ph: [hashPhone(phone)] },
  };
  if (!/^\d{1,20}$/.test(leadgenId)) throw new Error("bad lead id");
  return JSON.stringify(body).replace('"__LEAD__"', leadgenId);
}

async function post(s: CapiSettings, events: string[]): Promise<{ ok: boolean; text: string }> {
  if (fake()) return { ok: true, text: "מצב בדיקה: לא נשלח באמת" };
  if (!s.token || !s.datasetId) return { ok: false, text: "חסרים מזהה ה-Dataset או מפתח הגישה" };
  const graph = metaConfig()?.graph ?? "v23.0";
  const body = `{"data":[${events.join(",")}]${s.testCode ? `,"test_event_code":${JSON.stringify(s.testCode)}` : ""}}`;
  const res = await fetch(`https://graph.facebook.com/${graph}/${encodeURIComponent(s.datasetId)}/events?access_token=${encodeURIComponent(openToken(s.token))}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  const j = (await res.json().catch(() => ({}))) as { events_received?: number; error?: { message?: string } };
  if (!res.ok) return { ok: false, text: j.error?.message?.slice(0, 300) ?? `שגיאה ${res.status}` };
  return { ok: true, text: `Meta קיבלה ${j.events_received ?? events.length}` };
}

/** Sends a test event, to see the settings work: Meta shows it under Test events when the test code is set. */
export async function capiCheck(): Promise<{ ok: boolean; text: string }> {
  const s = await getCapi();
  return post(s, [eventJson("meet", "1", "+972500000000", new Date())]);
}

/** The Facebook/Instagram form lead id of each client, for those that came from Meta. */
async function leadgenIds(leadIds: string[]): Promise<Map<string, string>> {
  if (!leadIds.length) return new Map();
  const rows = await prisma.$queryRaw<{ leadId: string; lg: string }[]>`
    SELECT DISTINCT ON ("leadId") "leadId", payload->'meta'->>'leadgen_id' AS lg
    FROM "Inquiry" WHERE "leadId" = ANY(${leadIds}) AND payload->'meta'->>'leadgen_id' IS NOT NULL
    ORDER BY "leadId", "createdAt" ASC`;
  return new Map(rows.filter((r) => /^\d+$/.test(r.lg)).map((r) => [r.leadId, r.lg]));
}

/** One round: the stages reached since the sending was turned on (and in the last 7 days, as Meta asks). */
export async function capiTick(now = new Date()): Promise<number> {
  const s = await getCapi();
  if (!s.on || (!fake() && (!s.token || !s.datasetId))) return 0;
  const since = new Date(Math.max(s.since ? new Date(s.since).getTime() : now.getTime(), now.getTime() - 7 * DAY));
  const [met, held, won] = await Promise.all([
    prisma.meeting.findMany({ where: { leadId: { not: null }, externalId: null, createdAt: { gte: since } }, orderBy: { createdAt: "asc" }, select: { leadId: true, createdAt: true }, take: 500 }),
    prisma.meeting.findMany({ where: { leadId: { not: null }, externalId: null, status: "held", updatedAt: { gte: since } }, orderBy: { updatedAt: "asc" }, select: { leadId: true, startAt: true, updatedAt: true }, take: 500 }),
    prisma.lead.findMany({ where: { status: "won", closedAt: { gte: since } }, select: { id: true, closedAt: true }, take: 500 }),
  ]);
  const want = new Map<string, { stage: Stage; leadId: string; at: Date }>();
  const add = (stage: Stage, leadId: string, at: Date) => {
    const key = `capi:${stage}:${leadId}`;
    if (!want.has(key)) want.set(key, { stage, leadId, at: at > now ? now : at });
  };
  for (const m of met) add("meet", m.leadId!, m.createdAt);
  for (const m of held) add("held", m.leadId!, m.startAt < m.updatedAt ? m.startAt : m.updatedAt);
  for (const l of won) add("won", l.id, l.closedAt!);
  if (!want.size) return 0;
  const done = new Set((await prisma.automationRun.findMany({ where: { key: { in: [...want.keys()] } }, select: { key: true } })).map((r) => r.key));
  const todo = [...want.entries()].filter(([k]) => !done.has(k));
  if (!todo.length) return 0;
  const lg = await leadgenIds([...new Set(todo.map(([, v]) => v.leadId))]);
  const phones = new Map((await prisma.lead.findMany({ where: { id: { in: [...lg.keys()] } }, select: { id: true, phone: true } })).map((l) => [l.id, l.phone]));
  let sent = 0;
  for (const [key, v] of todo) {
    const id = lg.get(v.leadId);
    const phone = phones.get(v.leadId);
    // clients that did not come from a Meta form have nothing to tie the stage to: they are left out quietly
    if (!id || !phone) continue;
    try {
      await prisma.automationRun.create({ data: { key, kind: "capi", leadId: v.leadId, status: "SENDING", detail: STAGES[v.stage].label } });
    } catch {
      continue;
    }
    let r: { ok: boolean; text: string };
    try {
      r = await post(s, [eventJson(v.stage, id, phone, v.at)]);
    } catch (e) {
      r = { ok: false, text: e instanceof Error ? e.message.slice(0, 300) : "תקלה" };
    }
    await prisma.automationRun.update({ where: { key }, data: { status: r.ok ? "SENT" : "FAILED", detail: `${STAGES[v.stage].label}: ${r.text}` } });
    if (r.ok) sent++;
  }
  return sent;
}
