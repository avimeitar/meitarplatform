// Tax refunds: a separate business that the system administrators run from the same system, apart from the real
// estate clients. Its leads, notes and costs live in their own tables, so no rep, automation, queue or report of
// the real estate side ever sees them.
import crypto from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { monthOf, monthRange, shiftMonth } from "./crm/campaigns";
import { prisma } from "./db";
import { cleanPayload, mapLeadFields, normKey, type Body } from "./intake";
import { openToken, sealToken } from "./meta";
import { isManagement, type CurrentUser } from "./session";

export * from "./taxStatus";
import { isTaxStatus, NO_CAMPAIGN, TAX_OPEN, TAX_ORDER, topicOf, type TaxScope, type TaxStatus, type TaxTopic } from "./taxStatus";

/** The leads of one campaign kind, or all of them. */
export function scopeWhere(scope: TaxScope = "all"): Prisma.TaxLeadWhereInput {
  return scope === "all" ? {} : { topic: scope };
}

// ---------------------------------------------------------------- who sees it

const OWNERS = "tax.owners";

/** The administrators who see the tax refunds. Empty until the first one opens it: then it is theirs. */
export async function taxOwners(): Promise<string[]> {
  const r = await prisma.setting.findUnique({ where: { key: OWNERS } });
  return Array.isArray(r?.value) ? (r.value as unknown[]).filter((x): x is string => typeof x === "string") : [];
}

export async function setTaxOwners(ids: string[]) {
  const value = [...new Set(ids)];
  await prisma.setting.upsert({ where: { key: OWNERS }, update: { value }, create: { key: OWNERS, value } });
}

/** Only a system administrator, and once someone opened it, only the ones it belongs to. */
export async function taxAllowed(u: Pick<CurrentUser, "id" | "permissions">, owners?: string[]): Promise<boolean> {
  if (!isManagement(u)) return false;
  const list = owners ?? (await taxOwners());
  return !list.length || list.includes(u.id);
}

// ---------------------------------------------------------------- the intake address (for Make)

const KEY = "tax.key";

export async function taxKey(): Promise<string | null> {
  const r = await prisma.setting.findUnique({ where: { key: KEY } });
  if (typeof r?.value !== "string") return null;
  try {
    return openToken(r.value);
  } catch {
    return null;
  }
}

export async function newTaxKey(): Promise<string> {
  const key = "tx_" + crypto.randomBytes(24).toString("base64url");
  await prisma.setting.upsert({ where: { key: KEY }, update: { value: sealToken(key) }, create: { key: KEY, value: sealToken(key) } });
  return key;
}

export async function taxKeyMatches(given: string | null): Promise<boolean> {
  const key = await taxKey();
  if (!key || !given) return false;
  const a = Buffer.from(key);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------- a lead coming in

/** The ad's details, in the names Make, Facebook and Google Sheets use for them. */
const AD_FIELDS = {
  adset: ["adset", "adset_name", "ad_set", "ad_set_name", "קבוצת_מודעות"],
  ad: ["ad", "ad_name", "מודעה", "שם_מודעה"],
  form: ["form", "form_name", "טופס", "שם_טופס"],
  platform: ["platform", "פלטפורמה"],
} as const;

function adDetails(body: Body): Record<keyof typeof AD_FIELDS, string | null> {
  const m = new Map<string, unknown>();
  for (const [k, v] of Object.entries(body)) m.set(normKey(k), v);
  const pick = (names: readonly string[]) => {
    for (const n of names) {
      const v = m.get(n);
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, 200);
      if (typeof v === "number") return String(v);
    }
    return null;
  };
  return { adset: pick(AD_FIELDS.adset), ad: pick(AD_FIELDS.ad), form: pick(AD_FIELDS.form), platform: pick(AD_FIELDS.platform) };
}

/** When the row says the lead came in (the sheet's date column): a real time, not ahead, within the last two years. */
export function rowTime(body: Body, now = new Date()): Date | undefined {
  for (const [k, v] of Object.entries(body)) {
    if (!/^(created_time|created_at|created|date|time|timestamp|submitted_at|תאריך|תאריך_יצירה|נוצר|שעה)$/i.test(normKey(k))) continue;
    if (typeof v !== "string" && typeof v !== "number") continue;
    const t = parseTime(String(v).trim());
    if (t && t.getTime() <= now.getTime() + 3600_000 && t.getTime() > now.getTime() - 730 * 86_400_000) return t;
  }
  return undefined;
}

/** ISO from Facebook and the script, or a sheet's "23/12/2026 14:05" (day first, as in Israel). */
function parseTime(v: string): Date | null {
  const il = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(v);
  if (il) {
    const y = il[3].length === 2 ? 2000 + Number(il[3]) : Number(il[3]);
    const d = new Date(y, Number(il[2]) - 1, Number(il[1]), Number(il[4] ?? 0), Number(il[5] ?? 0), Number(il[6] ?? 0));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (!/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const d = new Date(v.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(d.getTime()) ? null : d;
}

export type TakeResult = { ok: true; id: string; created: boolean; warnings: string[] } | { ok: false; error: string };

/** One lead from Make (or a row of the sheet): new, or the same person again, by phone. */
export async function takeTaxLead(body: Body, opts: { at?: Date; by?: string; topic?: TaxTopic } = {}): Promise<TakeResult> {
  const mapped = mapLeadFields(body);
  if (!mapped.ok) return mapped;
  const { lead, warnings } = mapped;
  const ad = adDetails(body);
  const at = opts.at ?? new Date();
  const payload = cleanPayload(body) as Prisma.InputJsonValue;
  // capital gains tax or an income tax refund: by the sheet's column (told by the sheet), or by anything that came with it
  const topic = opts.topic === "shevach" ? "shevach" : topicOf([...Object.values(body), lead.campaign, ...Object.values(ad)]);
  const found = await prisma.taxLead.findUnique({ where: { phone: lead.phone } });
  if (found) {
    await prisma.$transaction([
      prisma.taxLead.update({
        where: { id: found.id },
        data: {
          lastInAt: at > found.lastInAt ? at : found.lastInAt,
          name: found.name === "ללא שם" && lead.name ? lead.name : undefined,
          email: found.email ?? lead.email,
          campaign: found.campaign ?? lead.campaign,
          adset: found.adset ?? ad.adset,
          ad: found.ad ?? ad.ad,
          form: found.form ?? ad.form,
          platform: found.platform ?? ad.platform,
          // asked about capital gains tax this time
          ...(topic === "shevach" && found.topic !== "shevach" ? { topic } : {}),
          // someone who was let go and asks again is worth another call
          ...(found.status === "lost" || found.status === "noans" ? { status: "new" } : {}),
        },
      }),
      prisma.taxNote.create({ data: { leadId: found.id, kind: "in", text: `נכנס שוב${lead.campaign ? ` מ״${lead.campaign}״` : ""}`, byName: opts.by ?? null, createdAt: at } }),
    ]);
    return { ok: true, id: found.id, created: false, warnings };
  }
  const created = await prisma.taxLead.create({
    data: { name: lead.name || "ללא שם", phone: lead.phone, email: lead.email, campaign: lead.campaign, ...ad, topic, payload, createdAt: at, lastInAt: at },
  });
  return { ok: true, id: created.id, created: true, warnings };
}

// ---------------------------------------------------------------- the numbers

export type CampaignLine = { campaign: string; leads: number; cost: number | null; cpl: number | null; working: number; refunded: number; fees: number; lost: number };
export type TaxReport = {
  month: string;
  lines: CampaignLine[];
  total: CampaignLine;
  byStatus: Record<TaxStatus, number>;
  days: { day: string; leads: number }[];
  today: number;
  week: number;
  due: number;
};

export async function taxReport(month = monthOf(new Date()), now = new Date(), scope: TaxScope = "all"): Promise<TaxReport> {
  const [from, to] = monthRange(month);
  const sw = scopeWhere(scope);
  const [leads, allCosts, open, due, kinds] = await Promise.all([
    prisma.taxLead.findMany({ where: { ...sw, createdAt: { gte: from, lt: to } }, select: { campaign: true, status: true, fee: true, createdAt: true } }),
    prisma.taxCost.findMany({ where: { month } }),
    prisma.taxLead.groupBy({ by: ["status"], where: sw, _count: true }),
    prisma.taxLead.count({ where: { ...sw, status: { in: TAX_OPEN }, nextAt: { lte: now } } }),
    campaignTopics(),
  ]);
  const costs = allCosts.filter((c) => inScope(kinds, c.campaign, scope));
  const map = new Map<string, CampaignLine>();
  const line = (c: string) => map.get(c) ?? map.set(c, { campaign: c, leads: 0, cost: null, cpl: null, working: 0, refunded: 0, fees: 0, lost: 0 }).get(c)!;
  for (const l of leads) {
    const x = line(l.campaign || NO_CAMPAIGN);
    x.leads++;
    if (l.status === "refunded") {
      x.refunded++;
      x.fees += l.fee ?? 0;
    } else if (l.status === "lost") x.lost++;
    else x.working++;
  }
  for (const c of costs) line(c.campaign).cost = c.amount;
  const lines = [...map.values()].map((x) => ({ ...x, cpl: x.cost && x.leads ? Math.round(x.cost / x.leads) : null })).sort((a, z) => z.leads - a.leads || (z.cost ?? 0) - (a.cost ?? 0));
  const sum = (k: "leads" | "working" | "refunded" | "fees" | "lost") => lines.reduce((n, x) => n + x[k], 0);
  const cost = lines.some((x) => x.cost != null) ? lines.reduce((n, x) => n + (x.cost ?? 0), 0) : null;
  const total = { campaign: "סה״כ", leads: sum("leads"), cost, cpl: cost && sum("leads") ? Math.round(cost / sum("leads")) : null, working: sum("working"), refunded: sum("refunded"), fees: sum("fees"), lost: sum("lost") };
  const byStatus = Object.fromEntries(TAX_ORDER.map((s) => [s, 0])) as Record<TaxStatus, number>;
  for (const g of open) if (isTaxStatus(g.status)) byStatus[g.status] = g._count;
  // leads a day this month
  const days: { day: string; leads: number }[] = [];
  for (let d = new Date(from); d < to && d <= now; d.setDate(d.getDate() + 1)) {
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    days.push({ day: k, leads: 0 });
  }
  const idx = new Map(days.map((d, i) => [d.day, i]));
  for (const l of leads) {
    const d = l.createdAt;
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const i = idx.get(k);
    if (i !== undefined) days[i].leads++;
  }
  const sod = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const [today, week] = await Promise.all([
    prisma.taxLead.count({ where: { ...sw, createdAt: { gte: sod } } }),
    prisma.taxLead.count({ where: { ...sw, createdAt: { gte: new Date(sod.getTime() - 6 * 86_400_000) } } }),
  ]);
  return { month, lines, total, byStatus, days, today, week, due };
}

export async function setTaxCost(campaign: string, month: string, amount: number | null) {
  if (amount == null) await prisma.taxCost.deleteMany({ where: { campaign, month } });
  else await prisma.taxCost.upsert({ where: { campaign_month: { campaign, month } }, update: { amount, source: "manual" }, create: { campaign, month, amount } });
}

// ---------------------------------------------------------------- since the start, month by month

export type TaxMonth = { month: string; leads: number; cost: number | null; cpl: number | null; refunded: number; fees: number };

/** Every month from the first lead or cost to this one (newest first), and the sums since the start. */
export async function taxHistory(now = new Date(), scope: TaxScope = "all"): Promise<{ months: TaxMonth[]; total: TaxMonth & { since: string | null } }> {
  const [leads, allCosts, kinds] = await Promise.all([
    prisma.taxLead.findMany({ where: scopeWhere(scope), select: { createdAt: true, status: true, fee: true } }),
    prisma.taxCost.findMany({ select: { campaign: true, month: true, amount: true } }),
    campaignTopics(),
  ]);
  const byMonth = new Map<string, number>();
  for (const c of allCosts) if (inScope(kinds, c.campaign, scope)) byMonth.set(c.month, (byMonth.get(c.month) ?? 0) + c.amount);
  const costs = [...byMonth].map(([month, amount]) => ({ month, _sum: { amount } }));
  const map = new Map<string, TaxMonth>();
  const at = (m: string) => map.get(m) ?? map.set(m, { month: m, leads: 0, cost: null, cpl: null, refunded: 0, fees: 0 }).get(m)!;
  for (const l of leads) {
    const x = at(monthOf(l.createdAt));
    x.leads++;
    if (l.status === "refunded") {
      x.refunded++;
      x.fees += l.fee ?? 0;
    }
  }
  for (const c of costs) if (c._sum.amount) at(c.month).cost = c._sum.amount;
  const thisMonth = monthOf(now);
  const first = [...map.keys()].filter((m) => m <= thisMonth).sort()[0] ?? null;
  const months: TaxMonth[] = [];
  if (first) for (let m = thisMonth; m >= first; m = shiftMonth(m, -1)) months.push(at(m));
  for (const x of months) x.cpl = x.cost && x.leads ? Math.round(x.cost / x.leads) : null;
  const sum = (k: "leads" | "refunded" | "fees") => months.reduce((n, x) => n + x[k], 0);
  const cost = months.some((x) => x.cost != null) ? months.reduce((n, x) => n + (x.cost ?? 0), 0) : null;
  const n = sum("leads");
  return { months, total: { month: "", since: first, leads: n, cost, cpl: cost && n ? Math.round(cost / n) : null, refunded: sum("refunded"), fees: sum("fees") } };
}

// ---------------------------------------------------------------- which campaign is which

/** Each campaign's kind, by its leads (a campaign whose leads are about capital gains tax is a capital gains one). */
export async function campaignTopics(): Promise<Map<string, TaxTopic>> {
  const g = await prisma.taxLead.groupBy({ by: ["campaign", "topic"], _count: true });
  const m = new Map<string, TaxTopic>();
  for (const x of g) {
    const name = x.campaign || NO_CAMPAIGN;
    const had = m.get(name);
    // a campaign with leads of both kinds goes by most of them
    const mine = x._count;
    const other = g.filter((y) => (y.campaign || NO_CAMPAIGN) === name && y.topic !== x.topic).reduce((n, y) => n + y._count, 0);
    if (!had || mine > other) m.set(name, x.topic === "shevach" ? "shevach" : "refund");
  }
  return m;
}

/** Whether a campaign's cost counts in what is shown: by its leads, else by its name. */
export function inScope(kinds: Map<string, TaxTopic>, campaign: string, scope: TaxScope): boolean {
  if (scope === "all") return true;
  return (kinds.get(campaign) ?? topicOf([campaign])) === scope;
}
