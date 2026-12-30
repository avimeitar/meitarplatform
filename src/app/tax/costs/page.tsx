import Link from "next/link";
import { isMonth, monthOf, monthRange, shiftMonth } from "@/lib/crm/campaigns";
import { prisma } from "@/lib/db";
import { NO_CAMPAIGN } from "@/lib/tax";
import { TAX_TYPE_KEYS, TAX_TYPES, taxTypeMap, typeOf } from "@/lib/taxTypes";
import { ils, int } from "../money";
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
  const [costs, leads, meta, types] = await Promise.all([
    prisma.taxCost.findMany({ where: { month } }),
    prisma.taxLead.groupBy({ by: ["campaign"], where: { createdAt: { gte: from, lt: to } }, _count: true }),
    taxMetaState(),
    taxTypeMap(),
  ]);
  const names = new Set<string>([...leads.map((l) => l.campaign || NO_CAMPAIGN), ...costs.map((c) => c.campaign)]);
  const rows = [...names]
    .map((name) => ({ name, leads: leads.find((l) => (l.campaign || NO_CAMPAIGN) === name)?._count ?? 0, cost: costs.find((c) => c.campaign === name)?.amount ?? null, meta: costs.find((c) => c.campaign === name)?.source === "meta", type: typeOf(types, name) }))
    .sort((a, z) => z.leads - a.leads);
  return (
    <>
      <div className="tx-head">
        <div>
          <h1>עלויות</h1>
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
      <div className="tx-kpis tx-types">
        {TAX_TYPE_KEYS.map((k) => {
          const mine = rows.filter((r) => r.type === k);
          const leadsN = mine.reduce((n, r) => n + r.leads, 0);
          const cost = mine.some((r) => r.cost != null) ? mine.reduce((n, r) => n + (r.cost ?? 0), 0) : null;
          return (
            <div key={k} className={"tx-kpi" + (k === "gain" ? " gold" : " em")}>
              <span>{TAX_TYPES[k]}</span>
              <b>{ils(cost)}</b>
              <small>
                {int(leadsN)} לידים · {cost && leadsN ? `${ils(Math.round(cost / leadsN))} לליד` : "—"}
              </small>
            </div>
          );
        })}
      </div>
      <CostsTable month={month} rows={rows} />
    </>
  );
}
