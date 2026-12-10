import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { IBar, MonthChart, Owner } from "@/components/reports/ReportParts";
import { fD, MON } from "@/lib/crm/dates";
import { DEAL_SORTS, dealsPeople, dealsReport, pct, type DealSort } from "@/lib/crm/reports";
import { ColumnPicker } from "@/components/ui/ColumnPicker";
import { SortTh, type ColumnSorts } from "@/components/ui/SortTh";
import { hiddenColumns } from "@/lib/columns";
import { prisma } from "@/lib/db";
import { requirePageUser } from "@/lib/session";
import { DealsFilters } from "./DealsFilters";
import "../reports.css";

export const metadata = { title: "עסקאות סגורות" };
const PAGE = 50;
const DEAL_COLUMNS = [
  { key: "date", label: "תאריך", first: "desc" as const },
  { key: "name", label: "לקוח", fixed: true },
  { key: "project", label: "פרויקט" },
  { key: "owner", label: "מנהל לקוח" },
  { key: "source", label: "מקור הגעה" },
];

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const dateText = (d: Date) => `${fD(d)}.${String(d.getFullYear()).slice(2)}`;

export default async function DealsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser("reports.view");
  const sp = await searchParams;
  const now = new Date();
  const [projects, people] = await Promise.all([
    prisma.project.findMany({ orderBy: [{ active: "desc" }, { sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, active: true } }),
    dealsPeople(now),
  ]);
  // only filters that point at a real project or person; anything else shows everything
  const projectId = projects.find((p) => p.id === one(sp.project))?.id ?? null;
  const ownerId = people.find((p) => p.id === one(sp.agent))?.id ?? null;
  const pageNo = Math.max(0, Math.floor(Number(one(sp.p))) || 0);
  const sortCol = DEAL_SORTS.find((c) => c === one(sp.sort));
  const sort: DealSort | undefined = sortCol ? { col: sortCol, dir: one(sp.dir) === "asc" ? "asc" : one(sp.dir) === "desc" ? "desc" : sortCol === "date" ? "desc" : "asc" } : undefined;
  const r = await dealsReport({ projectId, ownerId }, { skip: pageNo * PAGE, take: PAGE, sort }, now);
  const hidden = await hiddenColumns("deals");

  const href = (p: number, s: DealSort | undefined = sort) => {
    const q = new URLSearchParams();
    if (ownerId) q.set("agent", ownerId);
    if (projectId) q.set("project", projectId);
    if (s) {
      q.set("sort", s.col);
      q.set("dir", s.dir);
    }
    if (p) q.set("p", String(p));
    const qs = q.toString();
    return (qs ? `/deals?${qs}` : "/deals") + "#list";
  };
  const lastPage = Math.max(0, Math.ceil(r.total / PAGE) - 1);
  if (pageNo > lastPage) redirect(href(lastPage));

  // the column names sort the list: the first click one way, the next click the other way (from the newest by default)
  const cur: DealSort = sort ?? { col: "date", dir: "desc" };
  const sorts: ColumnSorts = Object.fromEntries(
    DEAL_COLUMNS.map((c) => {
      const on = cur.col === c.key ? cur.dir : null;
      const next = on ? (on === "asc" ? "desc" : "asc") : (c.first ?? "asc");
      return [c.key, { href: href(0, { col: c.key as DealSort["col"], dir: next }), on, next: `מיון לפי ${c.label}, ${next === "asc" ? "מהקטן לגדול" : "מהגדול לקטן"}` }];
    }),
  );
  const filtered = !!(projectId || ownerId);
  const person = new Map(people.map((p) => [p.id, p]));
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const since = r.months[0].start;
  const thisMonth = r.months[r.months.length - 1].deals;
  const none = filtered ? "אין עסקאות שמתאימות לסינון." : "אין עסקאות ב-6 החודשים האחרונים.";

  return (
    <section className="reports">
      <div className="page-head">
        <div>
          <h1>עסקאות סגורות</h1>
          <p className="sub">
            כל לקוח שעבר ל״נחתמה עסקה״ מ-1 ב{MON[since.getMonth()]} עד היום, לפי חודש, מנהל לקוח, פרויקט ומקור.
          </p>
        </div>
      </div>
      <DealsFilters
        agents={people.map((p) => ({ id: p.id, label: p.name + (p.inactive ? " (לא פעיל)" : "") }))}
        projects={projects.map((p) => ({ id: p.id, label: p.name + (p.active ? "" : " (לא פעיל)") }))}
        agent={ownerId ?? ""}
        project={projectId ?? ""}
      />
      <div className="rp-body">
        <div className="kpis">
          <div className="kpi">
            <span>נחתמו החודש</span>
            <b>{thisMonth}</b>
          </div>
          <div className="kpi">
            <span>ב-6 חודשים</span>
            <b>{r.total}</b>
          </div>
          <div className="kpi">
            <span>ממוצע לחודש</span>
            <b>{(r.total / 6).toFixed(1)}</b>
          </div>
          <div className="kpi">
            <span>מלקוח לעסקה</span>
            <b>{pct(r.total, r.leads)}</b>
          </div>
        </div>

        <div className="grid-2 rp-first">
          <div className="panel">
            <div className="panel-head">
              <h2>עסקאות שנחתמו בכל חודש</h2>
            </div>
            <MonthChart months={r.months} />
          </div>
          <div className="panel">
            <div className="panel-head">
              <h2>לפי מנהל לקוח</h2>
            </div>
            <Bars
              label="עסקאות לפי מנהל לקוח"
              empty={none}
              rows={r.byOwner.map((o) => {
                const p = o.key ? person.get(o.key) : undefined;
                return { key: o.key ?? "none", label: <Owner id={o.key} name={p?.name ?? null} inactive={p?.inactive} />, n: o.deals };
              })}
            />
          </div>
        </div>
        <div className="grid-2">
          <div className="panel">
            <div className="panel-head">
              <h2>לפי פרויקט</h2>
            </div>
            <Bars
              label="עסקאות לפי פרויקט"
              empty={none}
              rows={r.byProject.map((x) => ({ key: x.key ?? "none", label: (x.key && projectName.get(x.key)) || <span className="muted">בלי פרויקט</span>, n: x.deals }))}
            />
          </div>
          <div className="panel">
            <div className="panel-head">
              <h2>לפי מקור הגעה</h2>
            </div>
            <Bars label="עסקאות לפי מקור הגעה" empty={none} rows={r.bySource.map((x) => ({ key: x.key, label: x.key, n: x.deals }))} />
          </div>
        </div>

        <div className="cols-bar">
          <ColumnPicker table="deals" columns={DEAL_COLUMNS} hidden={hidden} />
        </div>
        <div className="panel flush rp-list rp-deals" id="list">
          <table className="data" data-cols="deals">
            <thead>
              <tr>
                {DEAL_COLUMNS.map((c) => (
                  <SortTh key={c.key} col={c.key} sorts={sorts}>
                    {c.label}
                  </SortTh>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.list.map((d) => (
                <tr key={d.id}>
                  <td className="c-date" data-col="date">
                    <span className="num">{dateText(d.closedAt)}</span>
                  </td>
                  <td className="c-lead" data-col="name">
                    <Link className="lk" href={`/leads/${d.id}`}>
                      <b>{d.name}</b>
                      <small className="rp-m">{[d.project ?? "בלי פרויקט", d.owner ?? "לא שויך", d.source].join(" · ")}</small>
                    </Link>
                  </td>
                  <td className="c-proj" data-col="project">{d.project ?? <span className="muted">בלי פרויקט</span>}</td>
                  <td className="c-owner" data-col="owner">
                    <Owner id={d.ownerId} name={d.owner} />
                  </td>
                  <td className="c-src" data-col="source">{d.source}</td>
                </tr>
              ))}
              {!r.list.length && (
                <tr>
                  <td colSpan={5} className="empty">
                    {none}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {r.total > PAGE && (
          <div className="more-row">
            {pageNo > 0 && (
              <Link className="btn" href={href(pageNo - 1)}>
                חדשות יותר
              </Link>
            )}
            <span className="muted">
              <span className="num">{pageNo * PAGE + 1}</span> עד <span className="num">{Math.min(r.total, (pageNo + 1) * PAGE)}</span> מתוך <span className="num">{r.total}</span>
            </span>
            {pageNo < lastPage && (
              <Link className="btn" href={href(pageNo + 1)}>
                ישנות יותר
              </Link>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function Bars({ rows, label, empty }: { rows: { key: string; label: ReactNode; n: number }[]; label: string; empty: string }) {
  if (!rows.length) return <p className="empty">{empty}</p>;
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <table className="mini rp-bars" aria-label={label}>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <td>{r.label}</td>
            <td>
              <IBar n={r.n} max={max} width={120} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
