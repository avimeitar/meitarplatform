import Link from "next/link";
import { isMonth, monthOf, shiftMonth } from "@/lib/crm/campaigns";
import { prisma } from "@/lib/db";
import { TAX_OPEN, TAX_ORDER, TAX_STATUS, taxHistory, taxKey, taxReport } from "@/lib/tax";
import { syncTaxMetaIfStale } from "@/lib/taxMeta";
import { syncTaxSheetsIfStale } from "@/lib/taxSheets";
import { ils, int, monthName } from "./money";
import { TAX_TYPE_KEYS, TAX_TYPES } from "@/lib/taxTypes";

export const metadata = { title: "לוח בקרה" };

export default async function TaxDashboard({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const sp = await searchParams;
  const now = new Date();
  const month = sp.m && isMonth(sp.m) ? sp.m : monthOf(now);
  await Promise.all([syncTaxMetaIfStale(now), syncTaxSheetsIfStale(now)]);
  const [r, key, latest, h] = await Promise.all([
    taxReport(month, now),
    taxKey(),
    prisma.taxLead.findMany({ orderBy: { createdAt: "desc" }, take: 8, select: { id: true, name: true, campaign: true, status: true, createdAt: true } }),
    taxHistory(now),
  ]);
  const ht = h.total;
  const hroi = ht.cost && ht.fees ? Math.round(((ht.fees - ht.cost) / ht.cost) * 100) : null;
  const hmax = Math.max(1, ...h.months.map((x) => x.cost ?? 0));
  const t = r.total;
  const roi = t.cost ? Math.round(((t.fees - t.cost) / t.cost) * 100) : null;
  const max = Math.max(1, ...r.days.map((d) => d.leads));
  const open = TAX_OPEN.reduce((n, s) => n + r.byStatus[s], 0);
  return (
    <>
      <div className="tx-head">
        <div>
          <h1>לוח בקרה</h1>
          <p>
            {monthName(month)} · {int(t.leads)} לידים · {open} בטיפול עכשיו
          </p>
        </div>
        <div className="tx-acts">
          <Link className="tx-btn ghost sm" href={`/tax?m=${shiftMonth(month, -1)}`}>
            → החודש הקודם
          </Link>
          {month !== monthOf(now) && (
            <Link className="tx-btn ghost sm" href={`/tax?m=${shiftMonth(month, 1)}`}>
              החודש הבא ←
            </Link>
          )}
        </div>
      </div>

      {!key && (
        <div className="tx-card" style={{ marginBottom: 16, borderColor: "var(--tx-gold)" }}>
          <b>עוד לא מחובר ל-Make.</b> <span className="tx-muted">כדי שהלידים ייכנסו לכאן לבד, יוצרים כתובת קליטה ומוסיפים אותה בתרחיש של Make.</span>{" "}
          <Link href="/tax/connect">לחיבור ←</Link>
        </div>
      )}

      <div className="tx-kpis">
        <div className="tx-kpi em">
          <span>לידים היום</span>
          <b>{int(r.today)}</b>
          <small>{int(r.week)} בשבעת הימים האחרונים</small>
        </div>
        <div className="tx-kpi">
          <span>לידים החודש</span>
          <b>{int(t.leads)}</b>
        </div>
        <div className="tx-kpi">
          <span>עלות החודש</span>
          <b>{ils(t.cost)}</b>
          <small>
            <Link href={`/tax/costs?m=${month}`}>{t.cost == null ? "להזין עלויות" : "לעדכן"}</Link>
          </small>
        </div>
        <div className="tx-kpi gold">
          <span>עלות לליד</span>
          <b>{ils(t.cpl)}</b>
        </div>
        <div className="tx-kpi em">
          <span>הכסף הוחזר</span>
          <b>{int(t.refunded)}</b>
          <small>{t.leads ? `${Math.round((t.refunded / t.leads) * 100)}% מהלידים` : ""}</small>
        </div>
        <div className="tx-kpi gold">
          <span>הכנסות (עמלות)</span>
          <b>{ils(t.fees)}</b>
          <small>{roi == null ? "" : `החזר על ההשקעה ${roi}%`}</small>
        </div>
      </div>

      <div className="tx-card">
        <h2>
          החזרי מס מול מס שבח · <Link href={`/tax/costs?m=${month}`}>לשייך קמפיינים</Link>
        </h2>
        <div className="tx-scroll">
          <table className="tx-table">
            <thead>
              <tr>
                <th>סוג</th>
                <th className="n">לידים החודש</th>
                <th className="n">עלות החודש</th>
                <th className="n">עלות לליד</th>
                <th className="n">הוחזר</th>
                <th className="n">עמלות</th>
                <th className="n">עלות מההתחלה</th>
                <th className="n">לליד מההתחלה</th>
              </tr>
            </thead>
            <tbody>
              {TAX_TYPE_KEYS.map((k) => {
                const m = r.byType[k];
                const all = h.byType[k];
                return (
                  <tr key={k}>
                    <td>
                      <b>{TAX_TYPES[k]}</b>
                    </td>
                    <td className="n">{int(m.leads)}</td>
                    <td className="n">{ils(m.cost)}</td>
                    <td className="n">{ils(m.cpl)}</td>
                    <td className="n">{int(m.refunded)}</td>
                    <td className="n">{ils(m.fees)}</td>
                    <td className="n">{ils(all.cost)}</td>
                    <td className="n">{ils(all.cpl)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {h.months.length > 0 && (
        <div className="tx-card tx-hist">
          <h2>עלויות מתחילת הפעילות{ht.since ? ` · מאז ${monthName(ht.since)}` : ""}</h2>
          <div className="tx-kpis tx-kpis-sm">
            <div className="tx-kpi">
              <span>עלות כוללת</span>
              <b>{ils(ht.cost)}</b>
            </div>
            <div className="tx-kpi">
              <span>לידים</span>
              <b>{int(ht.leads)}</b>
            </div>
            <div className="tx-kpi gold">
              <span>עלות לליד</span>
              <b>{ils(ht.cpl)}</b>
            </div>
            <div className="tx-kpi em">
              <span>הכסף הוחזר</span>
              <b>{int(ht.refunded)}</b>
            </div>
            <div className="tx-kpi gold">
              <span>הכנסות (עמלות)</span>
              <b>{ils(ht.fees)}</b>
              <small>{hroi == null ? "" : `החזר על ההשקעה ${hroi}%`}</small>
            </div>
          </div>
          <div className="tx-scroll">
            <table className="tx-table">
              <thead>
                <tr>
                  <th>חודש</th>
                  <th>עלות</th>
                  <th className="n">לידים</th>
                  <th className="n">עלות לליד</th>
                  <th className="n">הוחזר</th>
                  <th className="n">עמלות</th>
                </tr>
              </thead>
              <tbody>
                {h.months.map((x) => (
                  <tr key={x.month} className={x.month === month ? "on" : ""}>
                    <td>
                      <Link className="row" href={`/tax?m=${x.month}`}>
                        {monthName(x.month)}
                      </Link>
                    </td>
                    <td className="tx-cbar">
                      <i style={{ width: `${((x.cost ?? 0) / hmax) * 100}%` }} />
                      <span>{ils(x.cost)}</span>
                    </td>
                    <td className="n">{int(x.leads)}</td>
                    <td className="n">{ils(x.cpl)}</td>
                    <td className="n">{int(x.refunded)}</td>
                    <td className="n">{ils(x.fees)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>סה״כ</td>
                  <td>{ils(ht.cost)}</td>
                  <td className="n">{int(ht.leads)}</td>
                  <td className="n">{ils(ht.cpl)}</td>
                  <td className="n">{int(ht.refunded)}</td>
                  <td className="n">{ils(ht.fees)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      <div className="tx-grid tx-2">
        <div>
          <div className="tx-card">
            <h2>לידים ביום</h2>
            <div className="tx-bars" role="img" aria-label={`לידים ביום ב${monthName(month)}`}>
              {r.days.map((d) => (
                <i key={d.day} className={d.leads ? "" : "zero"} style={{ height: `${(d.leads / max) * 100}%` }} title={`${d.day.slice(8)}.${d.day.slice(5, 7)}: ${d.leads} לידים`} />
              ))}
            </div>
            <div className="tx-bars-axis">
              <span>{r.days[0]?.day.slice(8)}.{r.days[0]?.day.slice(5, 7)}</span>
              <span>{r.days.at(-1)?.day.slice(8)}.{r.days.at(-1)?.day.slice(5, 7)}</span>
            </div>
          </div>
          <div className="tx-card">
            <h2>לפי קמפיין</h2>
            {r.lines.length ? (
              <div className="tx-scroll">
                <table className="tx-table">
                  <thead>
                    <tr>
                      <th>קמפיין</th>
                      <th>סוג</th>
                      <th className="n">לידים</th>
                      <th className="n">עלות</th>
                      <th className="n">עלות לליד</th>
                      <th className="n">בטיפול</th>
                      <th className="n">הוחזר</th>
                      <th className="n">עמלות</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.lines.map((l) => (
                      <tr key={l.campaign}>
                        <td>
                          <Link className="row" href={`/tax/leads?c=${encodeURIComponent(l.campaign)}`}>
                            {l.campaign}
                          </Link>
                        </td>
                        <td className="tx-muted">{l.type ? TAX_TYPES[l.type] : ""}</td>
                        <td className="n">{int(l.leads)}</td>
                        <td className="n">{ils(l.cost)}</td>
                        <td className="n">{ils(l.cpl)}</td>
                        <td className="n">{int(l.working)}</td>
                        <td className="n">{int(l.refunded)}</td>
                        <td className="n">{ils(l.fees)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>סה״כ</td>
                      <td />
                      <td className="n">{int(t.leads)}</td>
                      <td className="n">{ils(t.cost)}</td>
                      <td className="n">{ils(t.cpl)}</td>
                      <td className="n">{int(t.working)}</td>
                      <td className="n">{int(t.refunded)}</td>
                      <td className="n">{ils(t.fees)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : (
              <p className="tx-empty">עוד אין לידים בחודש הזה.</p>
            )}
          </div>
        </div>
        <div>
          <div className="tx-card">
            <h2>איפה כולם עומדים</h2>
            <div className="tx-pipe">
              {TAX_ORDER.map((s) => (
                <Link key={s} href={`/tax/leads?s=${s}`}>
                  <span className={"tx-st " + TAX_STATUS[s].tone}>{TAX_STATUS[s].l}</span>
                  <b>{int(r.byStatus[s])}</b>
                </Link>
              ))}
            </div>
            {r.due > 0 && (
              <p style={{ marginTop: 12 }}>
                <Link href="/tax/leads?s=due">{r.due} לידים מחכים לחזרה עכשיו ←</Link>
              </p>
            )}
          </div>
          <div className="tx-card">
            <h2>נכנסו לאחרונה</h2>
            {latest.length ? (
              <table className="tx-table">
                <tbody>
                  {latest.map((l) => (
                    <tr key={l.id}>
                      <td>
                        <Link className="row" href={`/tax/leads/${l.id}`}>
                          {l.name}
                        </Link>
                        <div className="tx-muted" style={{ fontSize: "var(--fs-1)" }}>
                          {l.campaign || "ללא קמפיין"}
                        </div>
                      </td>
                      <td>
                        <span className={"tx-st " + (TAX_STATUS[l.status as keyof typeof TAX_STATUS]?.tone ?? "new")}>{TAX_STATUS[l.status as keyof typeof TAX_STATUS]?.l ?? l.status}</span>
                      </td>
                      <td className="n tx-muted" suppressHydrationWarning>
                        {l.createdAt.toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="tx-empty">עוד לא נכנסו לידים.</p>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
