import Link from "next/link";
import { isMonth, monthOf, monthRange, shiftMonth } from "@/lib/crm/campaigns";
import { prisma } from "@/lib/db";
import { campaignTopics, inScope, NO_CAMPAIGN, scopeWhere, TAX_TOPICS } from "@/lib/tax";
import { taxScope } from "../scope";
import { syncTaxMetaIfStale, taxMetaState } from "@/lib/taxMeta";
import { SyncButton } from "./SyncButton";
import { monthName } from "../money";
import { CostsTable } from "./CostsTable";

export const metadata = { title: "עלויות" };

export default async function TaxCosts({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const sp = await searchParams;
  const month = sp.m && isMonth(sp.m) ? sp.m : monthOf(new Date());
  const [from, to] = monthRange(month);
  await syncTaxMetaIfStale();
  const scope = await taxScope();
  const [allCosts, leads, meta, kinds] = await Promise.all([
    prisma.taxCost.findMany({ where: { month } }),
    prisma.taxLead.groupBy({ by: ["campaign"], where: { ...scopeWhere(scope), createdAt: { gte: from, lt: to } }, _count: true }),
    taxMetaState(),
    campaignTopics(),
  ]);
  const costs = allCosts.filter((c) => inScope(kinds, c.campaign, scope));
  const names = new Set<string>([...leads.map((l) => l.campaign || NO_CAMPAIGN), ...costs.map((c) => c.campaign)]);
  const rows = [...names]
    .map((name) => ({ name, leads: leads.find((l) => (l.campaign || NO_CAMPAIGN) === name)?._count ?? 0, cost: costs.find((c) => c.campaign === name)?.amount ?? null, meta: costs.find((c) => c.campaign === name)?.source === "meta" }))
    .sort((a, z) => z.leads - a.leads);
  return (
    <>
      <div className="tx-head">
        <div>
          <h1>עלויות{scope !== "all" && <span className="tx-topic">{TAX_TOPICS[scope]}</span>}</h1>
          <p>
            כמה עלה כל קמפיין ב{monthName(month)}.{" "}
            {meta.connected ? (
              <>
                נמשך מפייסבוק ({meta.accountName})
                {meta.syncedAt ? `, לאחרונה ב-${meta.syncedAt.toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}.
              </>
            ) : (
              <>
                אפשר להקליד, או <Link href="/tax/connect">לחבר את חשבון המודעות</Link> והעלויות יגיעו לבד.
              </>
            )}
          </p>
          {meta.connected && meta.error && <p className="tx-warn">המשיכה האחרונה מפייסבוק נכשלה: {meta.error}</p>}
        </div>
        <div className="tx-acts">
          {meta.connected && <SyncButton />}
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
