// The numbers on the campaign screens: what Meta spent and counted (the synced daily rows of each ad), next to what
// happened to those leads here (clients, meetings, deals), per campaign, per ad and per day.
import { Prisma } from "@/generated/prisma/client";
import { addDays, pad, sod } from "./crm/dates";
import { prisma } from "./db";

export type RangeKey = "7" | "30" | "90" | "all";
export const RANGES: { key: RangeKey; label: string }[] = [
  { key: "7", label: "7 ימים" },
  { key: "30", label: "30 יום" },
  { key: "90", label: "90 יום" },
  { key: "all", label: "מההתחלה" },
];

/** A period that ends today: `from` for the clients, `fromDay` for Meta's daily rows (a calendar day). */
export type Range = { key: RangeKey; from: Date | null; fromDay: Date | null; title: string };

/** A local calendar day as the database keeps a date (midnight UTC of that day). */
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const asDate = (d: Date) => new Date(`${dayKey(d)}T00:00:00Z`);

export function rangeOf(v: string | undefined, now = new Date()): Range {
  const key: RangeKey = v === "7" || v === "90" || v === "all" ? v : "30";
  if (key === "all") return { key, from: null, fromDay: null, title: "מאז שהקמפיינים התחילו" };
  const from = sod(addDays(now, -(Number(key) - 1)));
  return { key, from, fromDay: asDate(from), title: `${key} הימים האחרונים` };
}

export type Numbers = {
  /** in the account currency's smallest unit */
  spend: number;
  impressions: number;
  clicks: number;
  /** leads as Meta counts them */
  metaLeads: number;
  /** clients that came from the campaign's forms in the period (new or returning) */
  leads: number;
  /** of those: a meeting was set, a meeting took place, a deal was signed, marked not relevant */
  meetings: number;
  held: number;
  won: number;
  lost: number;
};
export const ZERO: Numbers = { spend: 0, impressions: 0, clicks: 0, metaLeads: 0, leads: 0, meetings: 0, held: 0, won: 0, lost: 0 };

type Crm = { id: string | null; leads: number; meetings: number; held: number; won: number; lost: number };

/** What happened to the clients a campaign (or an ad) brought, by its id. Without `by`, all of them together. */
async function crm(r: Range, by: "metaCampaignId" | "metaAdId" | null, where: { campaignId?: string } = {}): Promise<Crm[]> {
  const col = by === "metaAdId" ? Prisma.sql`i."metaAdId"` : Prisma.sql`i."metaCampaignId"`;
  const conds = [Prisma.sql`i."metaCampaignId" IS NOT NULL`];
  if (r.from) conds.push(Prisma.sql`i."createdAt" >= ${r.from}`);
  if (where.campaignId) conds.push(Prisma.sql`i."metaCampaignId" = ${where.campaignId}`);
  if (by === "metaAdId") conds.push(Prisma.sql`i."metaAdId" IS NOT NULL`);
  const rows = await prisma.$queryRaw<Crm[]>`
    SELECT ${by ? col : Prisma.sql`NULL`} AS "id",
      COUNT(DISTINCT i."leadId")::int AS "leads",
      COUNT(DISTINCT i."leadId") FILTER (WHERE l."status" IN ('meet','resched','held','follow','won') OR EXISTS (SELECT 1 FROM "Meeting" m WHERE m."leadId" = l."id"))::int AS "meetings",
      COUNT(DISTINCT i."leadId") FILTER (WHERE l."status" IN ('held','follow','won') OR EXISTS (SELECT 1 FROM "Meeting" m WHERE m."leadId" = l."id" AND m."status" = 'held'))::int AS "held",
      COUNT(DISTINCT i."leadId") FILTER (WHERE l."status" = 'won')::int AS "won",
      COUNT(DISTINCT i."leadId") FILTER (WHERE l."status" = 'lost')::int AS "lost"
    FROM "Inquiry" i JOIN "Lead" l ON l."id" = i."leadId"
    WHERE ${Prisma.join(conds, " AND ")}
    ${by ? Prisma.sql`GROUP BY 1` : Prisma.empty}`;
  return rows;
}

type MetaSum = { spend: number; impressions: number; clicks: number; metaLeads: number };
const metaOf = (s: { spend: number | null; impressions: number | null; clicks: number | null; leads: number | null }): MetaSum => ({
  spend: s.spend ?? 0,
  impressions: s.impressions ?? 0,
  clicks: s.clicks ?? 0,
  metaLeads: s.leads ?? 0,
});
const merge = (m: MetaSum | undefined, c: Crm | undefined): Numbers => ({
  ...ZERO,
  ...(m ?? {}),
  ...(c ? { leads: c.leads, meetings: c.meetings, held: c.held, won: c.won, lost: c.lost } : {}),
});

/** Each campaign's numbers in the period, and all of them together (a client from two campaigns counts once there). */
export async function campaignNumbers(r: Range): Promise<{ by: Map<string, Numbers>; total: Numbers }> {
  const dates = r.fromDay ? { date: { gte: r.fromDay } } : {};
  const [meta, total, crmRows, crmAll] = await Promise.all([
    prisma.metaAdDay.groupBy({ by: ["campaignId"], where: dates, _sum: { spend: true, impressions: true, clicks: true, leads: true } }),
    prisma.metaAdDay.aggregate({ where: dates, _sum: { spend: true, impressions: true, clicks: true, leads: true } }),
    crm(r, "metaCampaignId"),
    crm(r, null),
  ]);
  const by = new Map<string, Numbers>();
  const metaBy = new Map(meta.map((m) => [m.campaignId, metaOf(m._sum)]));
  const crmBy = new Map(crmRows.map((c) => [c.id as string, c]));
  for (const id of new Set([...metaBy.keys(), ...crmBy.keys()])) by.set(id, merge(metaBy.get(id), crmBy.get(id)));
  return { by, total: merge(metaOf(total._sum), crmAll[0]) };
}

/** One campaign: its numbers, each ad's, and each day's. */
export async function campaignDetail(id: string, r: Range) {
  const dates = { campaignId: id, ...(r.fromDay ? { date: { gte: r.fromDay } } : {}) };
  const [sum, ads, crmTotal, crmAds, days, leadDays] = await Promise.all([
    prisma.metaAdDay.aggregate({ where: dates, _sum: { spend: true, impressions: true, clicks: true, leads: true } }),
    prisma.metaAdDay.groupBy({ by: ["adId"], where: dates, _sum: { spend: true, impressions: true, clicks: true, leads: true } }),
    crm(r, null, { campaignId: id }),
    crm(r, "metaAdId", { campaignId: id }),
    prisma.metaAdDay.groupBy({ by: ["date"], where: dates, _sum: { spend: true, leads: true }, orderBy: { date: "asc" } }),
    prisma.$queryRaw<{ day: string; n: number }[]>`
      SELECT to_char(i."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jerusalem', 'YYYY-MM-DD') AS "day", COUNT(DISTINCT i."leadId")::int AS "n"
      FROM "Inquiry" i
      WHERE i."metaCampaignId" = ${id} ${r.from ? Prisma.sql`AND i."createdAt" >= ${r.from}` : Prisma.empty}
      GROUP BY 1`,
  ]);
  const crmAd = new Map(crmAds.map((c) => [c.id as string, c]));
  const byAd = new Map<string, Numbers>();
  for (const a of ads) byAd.set(a.adId, merge(metaOf(a._sum), crmAd.get(a.adId)));
  for (const c of crmAds) if (c.id && !byAd.has(c.id)) byAd.set(c.id, merge(undefined, c));
  const leadsOn = new Map(leadDays.map((d) => [d.day, d.n]));
  const series = new Map<string, { spend: number; metaLeads: number; leads: number }>();
  for (const d of days) {
    const k = d.date.toISOString().slice(0, 10);
    series.set(k, { spend: d._sum.spend ?? 0, metaLeads: d._sum.leads ?? 0, leads: leadsOn.get(k) ?? 0 });
  }
  for (const [k, n] of leadsOn) if (!series.has(k)) series.set(k, { spend: 0, metaLeads: 0, leads: n });
  return { total: merge(metaOf(sum._sum), crmTotal[0]), byAd, days: series };
}

/** The days of a period, oldest first, for the daily chart (at most the last 90). */
export function daysOf(r: Range, first: Date | null, now = new Date()): string[] {
  const start = r.from ?? (first ? sod(first) : sod(addDays(now, -29)));
  const out: string[] = [];
  for (let d = sod(now); d >= start && out.length < 90; d = addDays(d, -1)) out.unshift(dayKey(d));
  return out;
}
