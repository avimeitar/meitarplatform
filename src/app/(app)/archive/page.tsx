import Link from "next/link";
import { Icon } from "@/components/Icon";
import { AutoSubmitForm } from "@/components/ui/AutoSubmitForm";
import { ARCHIVE_KINDS, likelyKept } from "@/lib/archive";
import { prisma } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { requirePageUser } from "@/lib/session";
import { redirect } from "next/navigation";
import { archiveAccessList, archiveScope } from "@/lib/archiveAccess";
import { ArchiveAccess } from "./ArchiveAccess";
import { RestoreButton } from "./RestoreButton";
import { hiddenColumns } from "@/lib/columns";
import { ColumnPicker } from "@/components/ui/ColumnPicker";
import { SortTh, type ColumnSorts } from "@/components/ui/SortTh";
import { ARCHIVE_COLUMNS, archiveSort } from "./columns";
import { ArchiveRun } from "./ArchiveRun";
import { day, dayTime, statusText } from "./labels";
import { archivePageIds, archiveQuery, type ArchiveParams } from "./query";

export const metadata = { title: "ארכיון" };

const PAGE = 50;
type Counts = { leads?: number; meetings?: number; tasks?: number; projects?: number };

/** What moved to the archive, read only. System administrators only. */
export default async function ArchivePage({ searchParams }: { searchParams: Promise<ArchiveParams> }) {
  const u = await requirePageUser();
  const scope = await archiveScope(u);
  if (!scope) redirect("/denied");
  const from = scope.full ? undefined : scope.from;
  const sp = await searchParams;
  const { kind, q, project, where } = archiveQuery(sp, from);
  const page = Math.max(0, Math.floor(Number(sp.p)) || 0);
  const ids = await archivePageIds(sp, page * PAGE, PAGE, from);
  const [found, total, byKind, projectNames, batches, projects, access, people] = await Promise.all([
    prisma.archiveRecord.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, phone: true, project: true, status: true, owner: true, at: true, data: true } }),
    prisma.archiveRecord.count({ where }),
    prisma.archiveRecord.groupBy({ by: ["kind"], where: from ? { kind: "lead", at: { gte: from } } : {}, _count: { _all: true } }),
    prisma.archiveRecord.groupBy({ by: ["project"], where: { project: { not: null }, ...(from ? { kind: "lead", at: { gte: from } } : {}) }, orderBy: { project: "asc" } }),
    scope.full ? prisma.archiveBatch.findMany({ orderBy: { createdAt: "desc" }, take: 10 }) : Promise.resolve([]),
    scope.full ? prisma.project.findMany({ orderBy: [{ active: "desc" }, { sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, active: true } }) : Promise.resolve([]),
    scope.full ? archiveAccessList() : Promise.resolve([]),
    scope.full ? prisma.user.findMany({ where: { active: true, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : Promise.resolve([]),
  ]);
  const order = new Map(ids.map((id, i) => [id, i]));
  const rows = found.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const columns = ARCHIVE_COLUMNS[kind];
  const table = `archive-${kind}`;
  const defaults = columns.filter((c) => c.off).map((c) => c.key);
  const hidden = await hiddenColumns(table, defaults);
  const sort = archiveSort(kind, sp.sort, sp.dir);
  const kindCount = (k: string) => byKind.find((x) => x.kind === k)?._count._all ?? 0;
  const href = (extra: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries({ kind, q: q || undefined, project: project || undefined, sort: sort.chosen ? sort.col.key : undefined, dir: sort.chosen ? sort.dir : undefined, ...extra }).filter(([, v]) => v) as [string, string][]);
    return `/archive?${p}`;
  };
  const exportHref = `/api/export/archive?${new URLSearchParams(Object.entries({ kind, q, project }).filter(([, v]) => v) as [string, string][])}`;
  const pages = Math.ceil(total / PAGE);
  // the column names sort the list: the first click one way, the next click the other way
  const sorts: ColumnSorts = Object.fromEntries(
    columns.map((c) => {
      const on = sort.col.key === c.key ? sort.dir : null;
      const next = on ? (on === "asc" ? "desc" : "asc") : (c.first ?? "asc");
      return [c.key, { href: href({ sort: c.key, dir: next, p: undefined }), on, next: next === "asc" ? `מיון לפי ${c.label}, מהקטן לגדול` : `מיון לפי ${c.label}, מהגדול לקטן` }];
    }),
  );
  type Data = Record<string, unknown> & { confirmed?: boolean; meetings?: unknown[] };
  const txt = (v: unknown) => (typeof v === "string" ? v : "");
  const cell = (key: string, r: (typeof rows)[number]) => {
    const d = (r.data ?? {}) as Data;
    switch (key) {
      case "phone":
        return <span className="ltr">{r.phone ? formatPhone(r.phone) : ""}</span>;
      case "project":
        return r.project ?? "";
      case "status":
        return statusText(kind, r.status, !!d.confirmed);
      case "owner":
        return r.owner ?? "";
      case "at":
        return kind === "meeting" ? dayTime(r.at) : day(r.at);
      case "email":
        return <span className="ltr">{txt(d.email)}</span>;
      case "meetings":
        return Array.isArray(d.meetings) ? d.meetings.length : 0;
      case "lastActivity":
        return dayTime(txt(d.lastActivityAt) || null);
      case "closedAt":
      case "doneAt":
        return day(txt(d[key]) || null);
      default:
        return txt(d[key]);
    }
  };

  return (
    <section className="archive">
      <div className="page-head">
        <div>
          <h1>ארכיון</h1>
          <p className="sub">
            {scope.full
              ? "לקוחות, פגישות, משימות ופרויקטים שהועברו לארכיון, כמו שהיו ביום ההעברה, עם כל ההיסטוריה. רק מנהלי מערכת ומי שקיבל גישה רואים את המסך הזה."
              : `לקוחות שהועברו לארכיון ונוצרו מ-${day(from!)} והלאה, כמו שהיו ביום ההעברה, עם כל ההיסטוריה. ״לקוח שלי״ מחזיר לקוח למערכת, משייך אותו אליך ומוציא אותו מהארכיון.`}
          </p>
        </div>
        {scope.full && (
        <div className="head-actions">
          {/* a plain link: the file downloads, and can go straight into a Google Drive folder */}
          <a className="btn ghost" href="/api/backup" download>
            <Icon name="lock" />
            הורדת גיבוי מלא
          </a>
          {total > 0 && (
            <a className="btn ghost" href={exportHref}>
              <Icon name="upload" />
              ייצוא לאקסל
            </a>
          )}
          <ArchiveRun projects={projects.map((p) => ({ id: p.id, name: p.name, active: p.active, suggested: likelyKept(p.name) }))} />
        </div>
        )}
      </div>
      {scope.full && <ArchiveAccess people={people.filter((p) => p.id !== u.id)} access={access} />}

      {batches.length > 0 && (
        <div className="panel ar-batches">
          <h2>העברות לארכיון</h2>
          <ul>
            {batches.map((b) => {
              const c = (b.counts ?? {}) as Counts;
              return (
                <li key={b.id}>
                  <b>{dayTime(b.createdAt)}</b>
                  <span>{b.byName}</span>
                  <span>
                    {c.leads ?? 0} לקוחות · {c.meetings ?? 0} פגישות · {c.tasks ?? 0} משימות · {c.projects ?? 0} פרויקטים
                  </span>
                  <small className="muted">{b.what === "facebook" ? "הלקוחות שהגיעו מפייסבוק ומאינסטגרם" : b.what === "selected" ? "לקוחות שנבחרו ברשימת הלקוחות" : b.kept.length ? `הכול. נשארו במערכת: ${b.kept.join(", ")}` : "הכול. לא נשאר אף פרויקט"}</small>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="views" role="group" aria-label="מה בארכיון">
        {ARCHIVE_KINDS.filter((k) => scope.full || k.key === "lead").map((k) => (
          <Link key={k.key} className={"view" + (k.key === kind ? " on" : "")} href={`/archive?kind=${k.key}`} aria-current={k.key === kind ? "page" : undefined}>
            {k.label} <b>{kindCount(k.key)}</b>
          </Link>
        ))}
      </div>
      <div className="ar-toolrow">
      <AutoSubmitForm className="toolbar ar-tools" action="/archive" role="search">
        <input type="hidden" name="kind" value={kind} />
        {sort.chosen && <input type="hidden" name="sort" value={sort.col.key} />}
        {sort.chosen && <input type="hidden" name="dir" value={sort.dir} />}
        <label className="search ar-search">
          <Icon name="search" />
          <span className="sr">חיפוש בארכיון</span>
          <input type="search" name="q" defaultValue={q} placeholder={kind === "lead" ? "חיפוש לפי שם או טלפון" : "חיפוש לפי שם"} />
        </label>
        {kind !== "project" && projectNames.length > 0 && (
          <label className="sel">
            <span className="sr">פרויקט</span>
            <select name="project" defaultValue={project}>
              <option value="">כל הפרויקטים</option>
              {projectNames.map((p) => (
                <option key={p.project} value={p.project ?? ""}>
                  {p.project}
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="submit" className="btn sm">
          חיפוש
        </button>
        {(q || project) && (
          <Link className="filter on" href={`/archive?kind=${kind}`}>
            ניקוי <Icon name="x" />
          </Link>
        )}
      </AutoSubmitForm>
      <ColumnPicker table={table} columns={columns} hidden={hidden} defaults={defaults} />
      </div>

      {rows.length ? (
        <div className="panel flush">
          <table className="data ar-table" data-cols={table}>
            <thead>
              <tr>
                {columns.map((c) => (
                  <SortTh key={c.key} col={c.key} sorts={sorts}>
                    {c.label}
                  </SortTh>
                ))}
                {kind === "lead" && <th />}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  {columns.map((c) =>
                    c.key === "name" ? (
                      <td key={c.key} data-col="name">
                        <Link className="lk" href={`/archive/${r.id}`}>
                          {r.name}
                        </Link>
                      </td>
                    ) : (
                      <td key={c.key} data-col={c.key} data-label={c.label} className={c.key === "at" || c.key === "meetings" ? "num" : undefined}>
                        {cell(c.key, r)}
                      </td>
                    ),
                  )}
                  {kind === "lead" && (
                    <td className="ar-restore">
                      <RestoreButton id={r.id} small />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="panel">
          <p className="empty">
            {kindCount(kind) === 0 && !q && !project
              ? "עוד אין כאן כלום. ״העברה לארכיון״ מעבירה לכאן את כל הלקוחות, הפגישות והמשימות, עם כל ההיסטוריה שלהם."
              : "לא נמצא כלום בחיפוש הזה."}
          </p>
        </div>
      )}
      {pages > 1 && (
        <div className="more-row ar-pages">
          {page > 0 && (
            <Link className="btn sm" href={href({ p: String(page - 1) })}>
              הקודמים
            </Link>
          )}
          <span className="muted">
            עמוד {page + 1} מתוך {pages} · {total} בסך הכול
          </span>
          {page < pages - 1 && (
            <Link className="btn sm" href={href({ p: String(page + 1) })}>
              הבאים
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
