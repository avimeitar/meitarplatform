// What each campaign (or source) cost in a month, against what it brought: leads, meetings, meetings held and deals.
// A lead belongs to the month it came in and to the campaign of its first inquiry that names one.
import { prisma } from "@/lib/db";

export type CostKind = "campaign" | "source";
export const isCostKind = (k: string): k is CostKind => k === "campaign" || k === "source";
export const NO_CAMPAIGN = "ללא קמפיין";

/**
 * Where a row's cost comes from: written for the month, the source's price for each lead times its leads, or (by
 * source) the month's cost of the Meta campaigns whose leads come from it.
 */
export type CostFrom = "manual" | "price" | "campaigns";
export type CampaignRow = { name: string; cost: number | null; leads: number; meetings: number; held: number; deals: number; from?: CostFrom | null; price?: number | null; manual?: number | null };

/** A source's price for each lead, from a month on: kept as a cost row of this kind, its month the first it applies to. */
export const PRICE_KIND = "leadPrice";

export const isMonth = (m: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
export const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
export function monthRange(m: string): [Date, Date] {
  const [y, mo] = m.split("-").map(Number);
  return [new Date(y, mo - 1, 1), new Date(y, mo, 1)];
}
export function shiftMonth(m: string, n: number): string {
  const [y, mo] = m.split("-").map(Number);
  return monthOf(new Date(y, mo - 1 + n, 1));
}

/** Cost for each result: null when there is no cost or no result. */
export const per = (cost: number | null, n: number) => (cost == null || cost <= 0 || n <= 0 ? null : Math.round(cost / n));

export async function campaignReport(kind: CostKind, month: string): Promise<CampaignRow[]> {
  const rows = await baseReport(kind, month);
  if (kind !== "source") return rows.map((r) => ({ ...r, from: r.cost != null ? "manual" : null, manual: r.cost }));
  // by source: a cost written for the month, else the price for each lead, else the source's Meta campaigns
  const [prices, fromCampaigns] = await Promise.all([leadPrices(month), campaignCostBySource(month)]);
  for (const name of [...prices.keys(), ...fromCampaigns.keys()]) if (!rows.some((r) => r.name === name)) rows.push({ name, cost: null, leads: 0, meetings: 0, held: 0, deals: 0 });
  const out = rows.map((r): CampaignRow => {
    const price = prices.get(r.name) ?? null;
    if (r.cost != null) return { ...r, from: "manual", price, manual: r.cost };
    if (price != null) return { ...r, cost: price * r.leads, from: "price", price, manual: null };
    const c = fromCampaigns.get(r.name);
    if (c != null) return { ...r, cost: c, from: "campaigns", price: null, manual: null };
    return { ...r, from: null, price: null, manual: null };
  });
  // a price with no leads this month is not a cost
  return out.filter((r) => r.leads > 0 || r.manual != null || r.from === "campaigns").sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.leads - a.leads || a.name.localeCompare(b.name, "he"));
}

/** Each source's price for a lead in this month: the latest one set from this month or before. */
export async function leadPrices(month: string): Promise<Map<string, number>> {
  const rows = await prisma.campaignCost.findMany({ where: { kind: PRICE_KIND, month: { lte: month } }, orderBy: { month: "asc" } });
  const out = new Map<string, number>();
  for (const r of rows) {
    if (r.amount > 0) out.set(r.name, r.amount);
    else out.delete(r.name);
  }
  return out;
}

/** The price for each lead of a source from this month on (0 or null: no price from this month). */
export async function setLeadPrice(name: string, month: string, amount: number | null): Promise<void> {
  // a price that stops: a 0 row from this month, unless nothing came before it
  const before = await prisma.campaignCost.findFirst({ where: { kind: PRICE_KIND, name, month: { lt: month } }, orderBy: { month: "desc" } });
  if (!amount && (!before || before.amount === 0)) {
    await prisma.campaignCost.deleteMany({ where: { kind: PRICE_KIND, name, month } });
    return;
  }
  await prisma.campaignCost.upsert({ where: { kind_name_month: { kind: PRICE_KIND, name, month } }, create: { kind: PRICE_KIND, name, month, amount: amount ?? 0 }, update: { amount: amount ?? 0 } });
}

/** The month's cost of the Meta campaigns, under the source most of each campaign's leads came from. */
async function campaignCostBySource(month: string): Promise<Map<string, number>> {
  const costs = await prisma.campaignCost.findMany({ where: { kind: "campaign", month } });
  const out = new Map<string, number>();
  if (!costs.length) return out;
  const names = costs.map((c) => c.name);
  const rows = await prisma.$queryRaw<{ campaign: string; source: string; n: bigint }[]>`
    SELECT i.campaign, l.source, count(DISTINCT l.id) AS n FROM "Inquiry" i JOIN "Lead" l ON l.id = i."leadId"
    WHERE i.campaign = ANY(${names}) GROUP BY 1, 2`;
  for (const c of costs) {
    const best = rows.filter((r) => r.campaign === c.name).sort((a, b) => Number(b.n - a.n))[0];
    const source = best?.source?.trim() || "פייסבוק";
    out.set(source, (out.get(source) ?? 0) + c.amount);
  }
  return out;
}

async function baseReport(kind: CostKind, month: string): Promise<CampaignRow[]> {
  const [from, to] = monthRange(month);
  const rows = await prisma.$queryRaw<{ name: string | null; leads: bigint; meetings: bigint; held: bigint; deals: bigint }[]>`
    WITH l AS (
      SELECT l.id, l.status, l.source,
        (SELECT i.campaign FROM "Inquiry" i WHERE i."leadId" = l.id AND coalesce(i.campaign, '') <> '' ORDER BY i."createdAt" ASC LIMIT 1) AS campaign
      FROM "Lead" l WHERE l."createdAt" >= ${from} AND l."createdAt" < ${to}
    )
    SELECT CASE WHEN ${kind}::text = 'source' THEN l.source ELSE l.campaign END AS name,
      count(*) AS leads,
      count(*) FILTER (WHERE l.status IN ('meet', 'held', 'follow', 'won') OR EXISTS (SELECT 1 FROM "Meeting" m WHERE m."leadId" = l.id)) AS meetings,
      count(*) FILTER (WHERE l.status IN ('held', 'follow', 'won') OR EXISTS (SELECT 1 FROM "Meeting" m WHERE m."leadId" = l.id AND m.status = 'held')) AS held,
      count(*) FILTER (WHERE l.status = 'won') AS deals
    FROM l GROUP BY 1`;
  const costs = await prisma.campaignCost.findMany({ where: { kind, month } });
  const out = new Map<string, CampaignRow>();
  for (const r of rows) {
    const name = r.name?.trim() || (kind === "campaign" ? NO_CAMPAIGN : "ללא מקור");
    const was = out.get(name);
    const add = { leads: Number(r.leads), meetings: Number(r.meetings), held: Number(r.held), deals: Number(r.deals) };
    out.set(name, was ? { ...was, leads: was.leads + add.leads, meetings: was.meetings + add.meetings, held: was.held + add.held, deals: was.deals + add.deals } : { name, cost: null, ...add });
  }
  for (const c of costs) {
    const was = out.get(c.name);
    if (was) was.cost = c.amount;
    else out.set(c.name, { name: c.name, cost: c.amount, leads: 0, meetings: 0, held: 0, deals: 0 });
  }
  return [...out.values()].sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.leads - a.leads || a.name.localeCompare(b.name, "he"));
}

export function totals(rows: CampaignRow[]): CampaignRow {
  const sum = (f: (r: CampaignRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  const withCost = rows.filter((r) => r.cost != null);
  return { name: "סה״כ", cost: withCost.length ? sum((r) => r.cost ?? 0) : null, leads: sum((r) => r.leads), meetings: sum((r) => r.meetings), held: sum((r) => r.held), deals: sum((r) => r.deals) };
}

/** amount null or 0 removes the cost. */
export async function setCost(kind: CostKind, name: string, month: string, amount: number | null): Promise<void> {
  if (!amount) {
    await prisma.campaignCost.deleteMany({ where: { kind, name, month } });
    return;
  }
  await prisma.campaignCost.upsert({ where: { kind_name_month: { kind, name, month } }, create: { kind, name, month, amount }, update: { amount } });
}
