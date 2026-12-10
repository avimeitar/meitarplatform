// What each campaign (or source) cost in a month, against what it brought: leads, meetings, meetings held and deals.
// A lead belongs to the month it came in and to the campaign of its first inquiry that names one.
import { prisma } from "@/lib/db";

export type CostKind = "campaign" | "source";
export const isCostKind = (k: string): k is CostKind => k === "campaign" || k === "source";
export const NO_CAMPAIGN = "ללא קמפיין";

export type CampaignRow = { name: string; cost: number | null; leads: number; meetings: number; held: number; deals: number };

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
