import Link from "next/link";
import { Owner } from "@/components/reports/ReportParts";
import { fT, relTime } from "@/lib/crm/dates";
import type { TeamRow } from "@/lib/crm/team";
import { fmtActive } from "@/lib/presence";

/** A number that opens the list behind it; nothing to open when it is zero. */
function N({ n, href, warn }: { n: number; href: string; warn?: boolean }) {
  if (!n) return <span className="muted">0</span>;
  return (
    <Link href={href} className={"team-n" + (warn ? " late" : "")}>
      {n}
    </Link>
  );
}

/** The team table's columns, for "עמודות". */
export const TEAM_COLUMNS: { key: string; label: string; fixed?: boolean }[] = [
  { key: "agent", label: "נציג", fixed: true },
  { key: "shift", label: "משמרת" },
  { key: "open", label: "לקוחות פתוחים" },
  { key: "hot", label: "🔥 חמים" },
  { key: "untouched", label: "חדשים שלא טופלו" },
  { key: "late", label: "באיחור" },
  { key: "calls", label: "שיחות היום" },
  { key: "set", label: "פגישות שקבע היום" },
  { key: "meetings", label: "פגישות היום" },
  { key: "lateTasks", label: "משימות באיחור" },
  { key: "active", label: "זמן פעיל היום" },
  { key: "touch", label: "נגיעה אחרונה" },
];

/** Every agent with today's numbers. The name opens the agent's page. */
export function TeamTable({ rows }: { rows: TeamRow[] }) {
  if (!rows.length) return <p className="empty">עוד אין נציגים במערכת. מוסיפים אותם במסך משתמשים.</p>;
  const leads = (id: string, view: string) => `/leads?view=${view}&owner=${id}`;
  return (
    <div style={{ overflow: "auto" }}>
      <table className="mini team-table" data-cols="team">
        <thead>
          <tr>
            {TEAM_COLUMNS.map((c) => (
              <th key={c.key} data-col={c.key}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td data-col="agent">
                <Link href={`/team/${r.id}`} className="owner-link">
                  <Owner id={r.id} name={r.name} />
                </Link>
              </td>
              <td data-col="shift">{r.inShift && r.shiftStart ? <span className="team-on">מ-{fT(new Date(r.shiftStart))}</span> : <span className="muted">לא במשמרת</span>}</td>
              <td data-col="open">
                <N n={r.open} href={leads(r.id, "all")} />
              </td>
              <td data-col="hot">
                <N n={r.levels.hot ?? 0} href={`${leads(r.id, "all")}&level=hot`} />
              </td>
              <td data-col="untouched">
                <N n={r.untouched} href={leads(r.id, "untouched")} warn />
              </td>
              <td data-col="late">
                <N n={r.late} href={leads(r.id, "late")} warn />
              </td>
              <td data-col="calls">
                {r.calls}
                {r.calls > 0 && <small className="muted"> ({r.answered} נענו)</small>}
              </td>
              <td data-col="set">{r.set}</td>
              <td data-col="meetings">{r.meetingsToday}</td>
              <td data-col="lateTasks">
                <N n={r.lateTasks} href={`/tasks?f=late&user=${r.id}`} warn />
              </td>
              <td data-col="active">{r.activeMin ? <b>{fmtActive(r.activeMin)}</b> : <span className="muted">—</span>}</td>
              <td data-col="touch" className="muted">{r.lastTouchAt ? relTime(new Date(r.lastTouchAt)) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
