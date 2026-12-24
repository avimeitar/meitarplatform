"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { useNewLead } from "@/components/Shell";
import { Due, Owner, StatusPill } from "@/components/crm/bits";
import { useLeadSheets, type SheetLead } from "@/components/crm/Sheets";
import { BulkBar, type BulkLists } from "./BulkBar";
import { ScorePill } from "@/components/crm/Score";
import { SortTh, type ColumnSorts } from "@/components/ui/SortTh";
import { rememberLeadList } from "@/components/leads/LeadNav";

export type LeadRow = { id: string; name: string; phone: string; phoneRaw: string; source: string; projectName: string; status: string; sub: string | null; conf: string | null; lostReason: string | null; email: string | null; lastActivity: string | null; ownerName: string | null; nextAt: string | null; created: string; createdIso: string; consent: boolean; optedOut: boolean; level: string | null; points: number | null };

export type { ColumnSorts };

export function LeadsTable({ rows, canBulk, bulk, total, filter, query, sorts, canCreate, showLevel }: { showLevel: boolean; rows: LeadRow[]; canBulk: boolean; bulk: BulkLists; total: number; filter: Record<string, string>; query: string; sorts: ColumnSorts; canCreate: boolean }) {
  const router = useRouter();
  const sheets = useLeadSheets();
  const newLead = useNewLead();
  const [sel, setSel] = useState<Set<string>>(new Set());
  // the client card moves to the one before or after in this list, with these filters
  const order = rows.map((r) => r.id).join(",");
  useEffect(() => {
    rememberLeadList(order ? order.split(",") : [], window.location.pathname + window.location.search);
  }, [order]);

  const toggle = (id: string) => {
    const n = new Set(sel);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setSel(n);
  };
  const lead = (r: LeadRow): SheetLead => ({ id: r.id, name: r.name, phoneRaw: r.phoneRaw, projectName: r.projectName });

  return (
    <>
      {canBulk && sel.size > 0 && <BulkBar rows={rows} sel={sel} clear={() => setSel(new Set())} total={total} filter={filter} lists={bulk} />}
      <div className="table-wrap">
        <table className={"leads" + (canBulk ? "" : " nocb")} data-cols="leads">
          <thead>
            <tr>
              {canBulk && (
                <th className="c-cb">
                  <label className="cbx">
                    <input type="checkbox" aria-label="בחירת כל הלקוחות המוצגים" checked={rows.length > 0 && rows.every((r) => sel.has(r.id))} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />
                  </label>
                </th>
              )}
              <SortTh col="name" sorts={sorts}>
                שם
              </SortTh>
              <SortTh col="phone" sorts={sorts}>
                טלפון
              </SortTh>
              <SortTh col="email" sorts={sorts}>
                אימייל
              </SortTh>
              <SortTh col="created" sorts={sorts}>
                נוצר
              </SortTh>
              <SortTh col="source" sorts={sorts}>
                מקור הגעה
              </SortTh>
              <SortTh col="project" sorts={sorts}>
                פרויקט
              </SortTh>
              <SortTh col="status" sorts={sorts}>
                סטטוס
              </SortTh>
              {showLevel && (
                <SortTh col="level" sorts={sorts}>
                  רמה
                </SortTh>
              )}
              <SortTh col="owner" sorts={sorts}>
                מנהל לקוח
              </SortTh>
              <SortTh col="next" sorts={sorts}>
                מתי לחזור
              </SortTh>
              <SortTh col="activity" sorts={sorts}>
                פעילות אחרונה
              </SortTh>
              <th className="c-act">
                <span className="sr">פעולות</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={sel.has(r.id) ? "sel" : ""} onClick={() => router.push(`/leads/${r.id}`)}>
                {canBulk && (
                  <td className="c-cb" onClick={(e) => e.stopPropagation()}>
                    <label className="cbx">
                      <input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} aria-label={`בחירת ${r.name}`} />
                    </label>
                  </td>
                )}
                <td className="c-name" data-col="name">
                  {/* a real link: reachable with the keyboard, and opens in a new tab with a middle click */}
                  <Link className="name" href={`/leads/${r.id}`} onClick={(e) => e.stopPropagation()}>
                    {r.name}
                  </Link>
                  <small className="m-only">
                    {r.projectName ? r.projectName + " · " : ""}
                    <span className="ltr">{r.phone}</span>
                  </small>
                </td>
                <td className="c-phone" data-col="phone">
                  <span className="ltr">{r.phone}</span>
                </td>
                <td className="c-email" data-col="email">
                  <span className="ltr">{r.email ?? ""}</span>
                </td>
                <td className="c-created" data-col="created">
                  <time className="ltr" dateTime={r.createdIso}>
                    {r.created}
                  </time>
                </td>
                <td className="c-src" data-col="source">{r.source}</td>
                <td className="c-proj" data-col="project">{r.projectName}</td>
                <td className="c-status" data-col="status">
                  <StatusPill status={r.status} sub={r.sub} conf={r.conf} />
                  {r.status === "lost" && r.lostReason && !r.sub ? <span className="st-note">{r.lostReason}</span> : null}
                </td>
                {showLevel && (
                  <td className="c-level" data-col="level">
                    <ScorePill level={r.level} points={r.points ?? undefined} />
                  </td>
                )}
                <td className="c-owner" data-col="owner">
                  <Owner name={r.ownerName} />
                </td>
                <td className="c-next" data-col="next">{r.nextAt ? <Due at={r.nextAt} /> : null}</td>
                <td className="c-activity" data-col="activity">
                  {r.lastActivity ? <span className="ltr">{r.lastActivity}</span> : null}
                </td>
                <td className="c-act" onClick={(e) => e.stopPropagation()}>
                  <a className="ib" href={`tel:${r.phoneRaw}`} aria-label={`התקשרות ל${r.name}`} onClick={() => sheets.afterCall(lead(r))}>
                    <Icon name="phone" />
                  </a>
                  <button type="button" className="ib wa" aria-label={`וואטסאפ ל${r.name}`} onClick={() => sheets.wa(lead(r))}>
                    <Icon name="wa" />
                  </button>
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={showLevel ? 13 : 12} className="empty" style={{ textAlign: "center" }}>
                  {query ? (
                    <>
                      לא מצאנו לקוח עם ״{query}״.
                      {canCreate && (
                        <>
                          <br />
                          <button type="button" className="btn primary" style={{ marginTop: 12 }} onClick={() => newLead(query)}>
                            <Icon name="plus" />
                            להוסיף כלקוח חדש
                          </button>
                        </>
                      )}
                    </>
                  ) : (
                    "אין כאן לקוחות כרגע."
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
