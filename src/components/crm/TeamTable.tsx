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

/** Every agent with today's numbers. The name opens the agent's page. */
export function TeamTable({ rows }: { rows: TeamRow[] }) {
  if (!rows.length) return <p className="empty">עוד אין נציגים במערכת. מוסיפים אותם במסך משתמשים.</p>;
  const leads = (id: string, view: string) => `/leads?view=${view}&owner=${id}`;
  return (
    <div style={{ overflow: "auto" }}>
      <table className="mini team-table">
        <thead>
          <tr>
            <th>נציג</th>
            <th>משמרת</th>
            <th>לקוחות פתוחים</th>
            <th>🔥 חמים</th>
            <th>חדשים שלא טופלו</th>
            <th>באיחור</th>
            <th>שיחות היום</th>
            <th>פגישות שקבע היום</th>
            <th>פגישות היום</th>
            <th>משימות באיחור</th>
            <th>זמן פעיל היום</th>
            <th>נגיעה אחרונה</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <Link href={`/team/${r.id}`} className="owner-link">
                  <Owner id={r.id} name={r.name} />
                </Link>
              </td>
              <td>{r.inShift && r.shiftStart ? <span className="team-on">מ-{fT(new Date(r.shiftStart))}</span> : <span className="muted">לא במשמרת</span>}</td>
              <td>
                <N n={r.open} href={leads(r.id, "all")} />
              </td>
              <td>
                <N n={r.levels.hot ?? 0} href={`${leads(r.id, "all")}&level=hot`} />
              </td>
              <td>
                <N n={r.untouched} href={leads(r.id, "untouched")} warn />
              </td>
              <td>
                <N n={r.late} href={leads(r.id, "late")} warn />
              </td>
              <td>
                {r.calls}
                {r.calls > 0 && <small className="muted"> ({r.answered} נענו)</small>}
              </td>
              <td>{r.set}</td>
              <td>{r.meetingsToday}</td>
              <td>
                <N n={r.lateTasks} href={`/tasks?f=late&user=${r.id}`} warn />
              </td>
              <td>{r.activeMin ? <b>{fmtActive(r.activeMin)}</b> : <span className="muted">—</span>}</td>
              <td className="muted">{r.lastTouchAt ? relTime(new Date(r.lastTouchAt)) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
