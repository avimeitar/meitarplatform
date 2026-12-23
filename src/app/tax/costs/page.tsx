import Link from "next/link";
import { isMonth, monthOf, monthRange, shiftMonth } from "@/lib/crm/campaigns";
import { prisma } from "@/lib/db";
import { NO_CAMPAIGN } from "@/lib/tax";
import { monthName } from "../money";
import { CostsTable } from "./CostsTable";

export const metadata = { title: "עלויות" };

export default async function TaxCosts({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const sp = await searchParams;
  const month = sp.m && isMonth(sp.m) ? sp.m : monthOf(new Date());
  const [from, to] = monthRange(month);
  const [costs, leads] = await Promise.all([
    prisma.taxCost.findMany({ where: { month } }),
    prisma.taxLead.groupBy({ by: ["campaign"], where: { createdAt: { gte: from, lt: to } }, _count: true }),
  ]);
  const names = new Set<string>([...leads.map((l) => l.campaign || NO_CAMPAIGN), ...costs.map((c) => c.campaign)]);
  const rows = [...names]
    .map((name) => ({ name, leads: leads.find((l) => (l.campaign || NO_CAMPAIGN) === name)?._count ?? 0, cost: costs.find((c) => c.campaign === name)?.amount ?? null }))
    .sort((a, z) => z.leads - a.leads);
  return (
    <>
      <div className="tx-head">
        <div>
          <h1>עלויות</h1>
          <p>כמה עלה כל קמפיין ב{monthName(month)}. אפשר להעתיק את הסכום ממנהל המודעות של פייסבוק.</p>
        </div>
        <div className="tx-acts">
          <Link className="tx-btn ghost sm" href={`/tax/costs?m=${shiftMonth(month, -1)}`}>
            → החודש הקודם
          </Link>
          {month !== monthOf(new Date()) && (
            <Link className="tx-btn ghost sm" href={`/tax/costs?m=${shiftMonth(month, 1)}`}>
              החודש הבא ←
            </Link>
          )}
        </div>
      </div>
      <CostsTable month={month} rows={rows} />
    </>
  );
}
