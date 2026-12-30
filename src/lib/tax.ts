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
import { TAX_TYPE_KEYS, TAX_TYPES, taxTypeMap, typeOf, type TaxType } from "./taxTypes";
import { isTaxStatus, NO_CAMPAIGN, TAX_OPEN, TAX_ORDER, type TaxStatus } from "./taxStatus";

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
export async function takeTaxLead(body: Body, opts: { at?: Date; by?: string } = {}): Promise<TakeResult> {
  const mapped = mapLeadFields(body);
  if (!mapped.ok) return mapped;
  const { lead, warnings } = mapped;
  const ad = adDetails(body);
  const at = opts.at ?? new Date();
  const payload = cleanPayload(body) as Prisma.InputJsonValue;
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
          // someone who was let go and asks again is worth another call
          ...(found.status === "lost" || found.status === "noans" ? { status: "new" } : {}),
        },
      }),
      prisma.taxNote.create({ data: { leadId: found.id, kind: "in", text: `נכנס שוב${lead.campaign ? ` מ״${lead.campaign}״` : ""}`, byName: opts.by ?? null, createdAt: at } }),
    ]);
    return { ok: true, id: found.id, created: false, warnings };
  }
  const created = await prisma.taxLead.create({
    data: { name: lead.name || "ללא שם", phone: lead.phone, email: lead.email, campaign: lead.campaign, ...ad, payload, createdAt: at, lastInAt: at },
  });
  return { ok: true, id: created.id, created: true, warnings };
}

// ---------------------------------------------------------------- the numbers

export type CampaignLine = { campaign: string; type?: TaxType; leads: number; cost: number | null; cpl: number | null; working: number; refunded: number; fees: number; lost: number };
export type TaxReport = {
  month: string;
  lines: CampaignLine[];
  total: CampaignLine;
  /** the month for each kind: tax refunds, betterment tax */
  byType: Record<TaxType, CampaignLine>;
  byStatus: Record<TaxStatus, number>;
  days: { day: string; leads: number }[];
  today: number;
  week: number;
  due: number;
};

/** The sums of some campaigns' lines. */
export function sumLines(campaign: string, lines: CampaignLine[]): CampaignLine {
  const sum = (k: "leads" | "working" | "refunded" | "fees" | "lost") => lines.reduce((n, x) => n + x[k], 0);
  const cost = lines.some((x) => x.cost != null) ? lines.reduce((n, x) => n + (x.cost ?? 0), 0) : null;
  const leads = sum("leads");
  return { campaign, leads, cost, cpl: cost && leads ? Math.round(cost / leads) : null, working: sum("working"), refunded: sum("refunded"), fees: sum("fees"), lost: sum("lost") };
}

export async function taxReport(month = monthOf(new Date()), now = new Date()): Promise<TaxReport> {
  const [from, to] = monthRange(month);
  const [leads, costs, open, due, types] = await Promise.all([
    prisma.taxLead.findMany({ where: { createdAt: { gte: from, lt: to } }, select: { campaign: true, status: true, fee: true, createdAt: true } }),
    prisma.taxCost.findMany({ where: { month } }),
    prisma.taxLead.groupBy({ by: ["status"], _count: true }),
    prisma.taxLead.count({ where: { status: { in: TAX_OPEN }, nextAt: { lte: now } } }),
    taxTypeMap(),
  ]);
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
  const lines = [...map.values()].map((x) => ({ ...x, type: typeOf(types, x.campaign), cpl: x.cost && x.leads ? Math.round(x.cost / x.leads) : null })).sort((a, z) => z.leads - a.leads || (z.cost ?? 0) - (a.cost ?? 0));
  const total = sumLines("סה״כ", lines);
  const byType = Object.fromEntries(TAX_TYPE_KEYS.map((k) => [k, { ...sumLines(TAX_TYPES[k], lines.filter((x) => x.type === k)), type: k }])) as Record<TaxType, CampaignLine>;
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
    prisma.taxLead.count({ where: { createdAt: { gte: sod } } }),
    prisma.taxLead.count({ where: { createdAt: { gte: new Date(sod.getTime() - 6 * 86_400_000) } } }),
  ]);
  return { month, lines, total, byType, byStatus, days, today, week, due };
}

export async function setTaxCost(campaign: string, month: string, amount: number | null) {
  if (amount == null) await prisma.taxCost.deleteMany({ where: { campaign, month } });
  else await prisma.taxCost.upsert({ where: { campaign_month: { campaign, month } }, update: { amount, source: "manual" }, create: { campaign, month, amount } });
}

// ---------------------------------------------------------------- since the start, month by month

export type TaxMonth = { month: string; leads: number; cost: number | null; cpl: number | null; refunded: number; fees: number };

/** Every month from the first lead or cost to this one (newest first), and the sums since the start. */
export async function taxHistory(now = new Date()): Promise<{ months: TaxMonth[]; total: TaxMonth & { since: string | null }; byType: Record<TaxType, TaxMonth> }> {
  const [leads, costs, all, types] = await Promise.all([
    prisma.taxLead.findMany({ select: { createdAt: true, status: true, fee: true, campaign: true } }),
    prisma.taxCost.groupBy({ by: ["month"], _sum: { amount: true } }),
    prisma.taxCost.findMany({ select: { campaign: true, amount: true } }),
    taxTypeMap(),
  ]);
  // since the start, for each kind
  const byType = Object.fromEntries(TAX_TYPE_KEYS.map((k) => [k, { month: "", leads: 0, cost: null, cpl: null, refunded: 0, fees: 0 } as TaxMonth])) as Record<TaxType, TaxMonth>;
  for (const l of leads) {
    const x = byType[typeOf(types, l.campaign || NO_CAMPAIGN)];
    x.leads++;
    if (l.status === "refunded") {
      x.refunded++;
      x.fees += l.fee ?? 0;
    }
  }
  for (const c of all) {
    const x = byType[typeOf(types, c.campaign)];
    x.cost = (x.cost ?? 0) + c.amount;
  }
  for (const x of Object.values(byType)) x.cpl = x.cost && x.leads ? Math.round(x.cost / x.leads) : null;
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
  return { byType, months, total: { month: "", since: first, leads: n, cost, cpl: cost && n ? Math.round(cost / n) : null, refunded: sum("refunded"), fees: sum("fees") } };
}
