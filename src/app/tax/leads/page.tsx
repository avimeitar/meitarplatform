import Link from "next/link";
import { syncTaxSheetsIfStale } from "@/lib/taxSheets";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { isTaxStatus, NO_CAMPAIGN, scopeWhere, TAX_OPEN, TAX_ORDER, TAX_STATUS, TAX_TOPICS, type TaxStatus } from "@/lib/tax";
import { taxScope } from "../scope";
import { int } from "../money";
import { NewTaxLead } from "./NewTaxLead";

export const metadata = { title: "לידים" };

type SP = { s?: string; c?: string; q?: string; p?: string };
const PAGE = 100;

export default async function TaxLeads({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  // new rows in the connected sheets come in before the list is read
  await syncTaxSheetsIfStale();
  const now = new Date();
  const s = sp.s === "due" || sp.s === "open" || (sp.s && isTaxStatus(sp.s)) ? sp.s : "";
  const q = (sp.q ?? "").trim();
  const page = Math.max(1, Number(sp.p) || 1);
  const digits = q.replace(/\D/g, "");
  const scope = await taxScope();
  const sw = scopeWhere(scope);
  const where: Prisma.TaxLeadWhereInput = {
    AND: [
      sw,
      s === "due" ? { status: { in: TAX_OPEN }, nextAt: { lte: now } } : s === "open" ? { status: { in: TAX_OPEN } } : s ? { status: s } : {},
      sp.c ? (sp.c === NO_CAMPAIGN ? { campaign: null } : { campaign: sp.c }) : {},
      q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, ...(digits.length >= 3 ? [{ phone: { contains: digits.replace(/^0/, "") } }] : []), { email: { contains: q, mode: "insensitive" } }] } : {},
    ],
  };
  const [rows, count, byStatus, campaigns, due] = await Promise.all([
    prisma.taxLead.findMany({ where, orderBy: s === "due" ? { nextAt: "asc" } : { createdAt: "desc" }, take: PAGE, skip: (page - 1) * PAGE, include: { _count: { select: { notes: true } } } }),
    prisma.taxLead.count({ where }),
    prisma.taxLead.groupBy({ by: ["status"], where: sw, _count: true }),
    prisma.taxLead.groupBy({ by: ["campaign"], where: sw, _count: true, orderBy: { _count: { campaign: "desc" } } }),
    prisma.taxLead.count({ where: { ...sw, status: { in: TAX_OPEN }, nextAt: { lte: now } } }),
  ]);
  const n = (st: TaxStatus) => byStatus.find((g) => g.status === st)?._count ?? 0;
  const all = byStatus.reduce((a, g) => a + g._count, 0);
  const href = (extra: Partial<SP>) => {
    const p = new URLSearchParams(Object.entries({ s, c: sp.c ?? "", q, ...extra }).filter(([, v]) => v) as [string, string][]);
    return `/tax/leads${p.size ? "?" + p : ""}`;
  };
  return (
    <>
      <div className="tx-head">
        <div>
          <h1>לידים{scope !== "all" && <span className="tx-topic">{TAX_TOPICS[scope]}</span>}</h1>
          <p>{int(count)} לידים במסך הזה</p>
        </div>
        <div className="tx-acts">
          <NewTaxLead topic={scope === "all" ? "refund" : scope} />
        </div>
      </div>
      <div className="tx-filters">
        <nav className="tx-tabs" aria-label="סטטוס">
          <Link className={!s ? "on" : ""} href={href({ s: "", p: "" })}>
            הכול<em>{int(all)}</em>
          </Link>
          <Link className={s === "due" ? "on" : ""} href={href({ s: "due", p: "" })}>
            לחזור עכשיו<em>{int(due)}</em>
          </Link>
          {TAX_ORDER.map((st) => (
            <Link key={st} className={s === st ? "on" : ""} href={href({ s: st, p: "" })}>
              {TAX_STATUS[st].l}
              <em>{int(n(st))}</em>
            </Link>
          ))}
        </nav>
      </div>
      <form className="tx-filters" action="/tax/leads">
        {s && <input type="hidden" name="s" value={s} />}
        <input name="q" defaultValue={q} placeholder="חיפוש לפי שם, טלפון או מייל" aria-label="חיפוש" style={{ minWidth: 260 }} />
        <select name="c" defaultValue={sp.c ?? ""} aria-label="קמפיין">
          <option value="">כל הקמפיינים</option>
          {campaigns.map((c) => (
            <option key={c.campaign ?? NO_CAMPAIGN} value={c.campaign ?? NO_CAMPAIGN}>
              {(c.campaign ?? NO_CAMPAIGN) + ` (${c._count})`}
            </option>
          ))}
        </select>
        <button className="tx-btn sm" type="submit">
          סינון
        </button>
        {(q || sp.c) && (
          <Link className="tx-btn ghost sm" href={href({ q: "", c: "", p: "" })}>
            ניקוי
          </Link>
        )}
      </form>
      <div className="tx-card" style={{ padding: 0 }}>
        {rows.length ? (
          <div className="tx-scroll">
            <table className="tx-table">
              <thead>
                <tr>
                  <th>שם</th>
                  <th>טלפון</th>
                  <th>קמפיין</th>
                  <th>סטטוס</th>
                  <th>נכנס</th>
                  <th>לחזור</th>
                  <th className="n">החזר צפוי</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => {
                  const st = TAX_STATUS[l.status as TaxStatus];
                  const late = l.nextAt && l.nextAt <= now && TAX_OPEN.includes(l.status as TaxStatus);
                  return (
                    <tr key={l.id}>
                      <td>
                        <Link className="row" href={`/tax/leads/${l.id}`}>
                          {l.name}
                        </Link>
                        {l._count.notes > 0 && <span className="tx-muted"> · {l._count.notes}</span>}
                        {scope === "all" && l.topic === "shevach" && <span className="tx-topic">{TAX_TOPICS.shevach}</span>}
                      </td>
                      <td className="n" dir="ltr">
                        <a href={`tel:${l.phone}`}>{formatPhone(l.phone)}</a>
                      </td>
                      <td className="tx-muted">{l.campaign || "—"}</td>
                      <td>
                        <span className={"tx-st " + (st?.tone ?? "new")}>{st?.l ?? l.status}</span>
                      </td>
                      <td className="n tx-muted" suppressHydrationWarning>
                        {l.createdAt.toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </td>
                      <td className="n" style={{ color: late ? "var(--tx-gold)" : undefined }} suppressHydrationWarning>
                        {l.nextAt ? l.nextAt.toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"}
                      </td>
                      <td className="n">{l.refund ? "₪" + l.refund.toLocaleString("he-IL") : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="tx-empty">אין לידים כאן.</p>
        )}
      </div>
      {count > PAGE && (
        <div className="tx-filters" style={{ marginTop: 12 }}>
          {page > 1 && (
            <Link className="tx-btn sm" href={href({ p: String(page - 1) })}>
              → הקודמים
            </Link>
          )}
          <span className="tx-muted">
            עמוד {page} מתוך {Math.ceil(count / PAGE)}
          </span>
          {page * PAGE < count && (
            <Link className="tx-btn sm" href={href({ p: String(page + 1) })}>
              הבאים ←
            </Link>
          )}
        </div>
      )}
    </>
  );
}
