import { dayNumbers } from "@/lib/automations";
import Link from "next/link";
import { Icon } from "@/components/Icon";
import { Agenda } from "@/components/crm/Agenda";
import { AssignButtons, AutoAssignAll } from "@/components/crm/AssignButtons";
import { LeadLink, nOf, Owner, StatusPill } from "@/components/crm/bits";
import { TaskList } from "@/components/crm/TaskList";
import { TEAM_COLUMNS, TeamTable } from "@/components/crm/TeamTable";
import { ColumnPicker } from "@/components/ui/ColumnPicker";
import { hiddenColumns } from "@/lib/columns";
import { teamToday } from "@/lib/crm/team";
import { dayLabel, MON, relTime, WD } from "@/lib/crm/dates";
import { agentHome, managerDashboard } from "@/lib/crm/views";
import { performance, periodOf, type RepRow } from "@/lib/crm/performance";
import { can, isManagement, requirePageUser } from "@/lib/session";

export const metadata = { title: "ראשי" };

function greet(now = new Date()) {
  const h = now.getHours();
  return h < 12 ? "בוקר טוב" : h < 17 ? "צהריים טובים" : h < 21 ? "ערב טוב" : "לילה טוב";
}

function today(now = new Date()) {
  return `${WD[now.getDay()]}, ${now.getDate()} ב${MON[now.getMonth()]}`;
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const u = await requirePageUser();
  if (!can(u, "reports.view")) return <AgentHome />;
  const sp = await searchParams;
  const days = [1, 7, 30, 90].includes(Number(sp.d)) ? Number(sp.d) : 7;
  return <ManagerHome days={days} />;
}

async function AgentHome() {
  const u = await requirePageUser();
  const d = await agentHome(u);
  const q = d.queue;
  return (
    <section>
      <div className="page-head">
        <div>
          <h1>
            {greet()}, {u.firstName}
          </h1>
          <p className="sub">{today()}</p>
        </div>
      </div>
      <div className="hero-work">
        <div>
          <h2>{q.length ? nOf(q.length, "לקוח אחד מחכה לך", "לקוחות מחכים לך") : "אין לקוחות שמחכים לך עכשיו"}</h2>
          <p>מטפלים בלקוח אחד בכל פעם, לפי הסדר שהמערכת קובעת.</p>
          <div className="today-stats">
            <span>
              <b>{d.calls}</b> שיחות היום
            </span>
            <span>
              <b>{d.meets}</b> פגישות נקבעו היום
            </span>
          </div>
        </div>
        {q.length > 0 && (
          <Link className="bigbtn" href="/work">
            <Icon name="phone" />
            להתחיל לעבוד
          </Link>
        )}
      </div>
      <div className="grid-2">
        <div className="panel">
          <div className="panel-head">
            <h2>הבאים בתור</h2>
            {q.length > 0 && (
              <Link className="link" href="/work">
                לתור השיחות
              </Link>
            )}
          </div>
          {q.length ? (
            <ul className="qlist">
              {q.slice(0, 5).map((x) => (
                <li key={x.leadId}>
                  <LeadLink id={x.leadId} name={x.name} sub={x.why} />
                  <StatusPill status={x.status} sub={x.sub} conf={x.conf} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">הכול מטופל. לקוחות חדשים יופיעו כאן.</p>
          )}
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2>הפגישות שלי</h2>
            <Link className="link" href="/meetings">
              ליומן
            </Link>
          </div>
          <Agenda items={d.meetings} />
        </div>
      </div>
      <div className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head">
          <h2>המשימות שלי</h2>
          <Link className="link" href="/tasks">
            לכל המשימות
          </Link>
        </div>
        <TaskList tasks={d.tasks} empty="אין משימות פתוחות." />
      </div>
    </section>
  );
}

async function ManagerHome({ days }: { days: number }) {
  const u = await requirePageUser("reports.view");
  const [d, perf, team, now] = await Promise.all([
    managerDashboard(days),
    performance(periodOf({ p: "month" }), { projectId: null, source: null, repId: null }),
    isManagement(u) ? teamToday() : Promise.resolve(null),
    dayNumbers(new Date()),
  ]);
  const unassigned = d.unassignedIds;
  const canAssign = can(u, "leads.assign");
  const night = new Date(d.nightStart);
  const F = ["לקוחות", "נוצר קשר", "נקבעה פגישה", "התקיימה פגישה", "נחתמה עסקה"];
  const rate = (a: number, b: number) => (b ? Math.round((a / b) * 100) + "%" : "0%");
  return (
    <section>
      <div className="page-head">
        <div>
          <h1>
            {greet()}, {u.firstName}
          </h1>
          <p className="sub">
            {today()}. {d.overnightCount === 1 ? "לקוח אחד נכנס" : `${d.overnightCount} לקוחות נכנסו`} מאז {dayLabel(night)} ב-19:00.
          </p>
        </div>
      </div>
      {/* today at a glance */}
      <div className="kpis today-kpis" aria-label="היום במספרים">
        <Link className="kpi" href="/leads?when=today">
          <span>לידים חדשים היום</span>
          <b>{now.leads}</b>
          {now.untouched > 0 ? <small className="bad">{now.untouched} עוד לא טופלו</small> : <small>כולם טופלו</small>}
        </Link>
        <div className="kpi">
          <span>שיחות היום</span>
          <b>{now.calls}</b>
          <small>{now.answered} עם מענה</small>
        </div>
        <div className="kpi">
          <span>פגישות שנקבעו היום</span>
          <b>{now.set}</b>
        </div>
        <div className="kpi">
          <span>פגישות שהתקיימו היום</span>
          <b>{now.held}</b>
        </div>
        <div className="kpi">
          <span>עסקאות היום</span>
          <b>{now.won}</b>
        </div>
      </div>
      <div className="alerts-row">
        {unassigned.length > 0 && (
          <a className="achip red" href="#night">
            <Icon name="users" />
            {unassigned.length === 1 ? "לקוח חדש אחד עוד לא שויך" : `${unassigned.length} לקוחות חדשים עוד לא שויכו`}
          </a>
        )}
        {d.stale > 0 && (
          <Link className="achip amber" href="/meetings?range=stale">
            <Icon name="alert" />
            {d.stale === 1 ? "פגישה אחת עברה ועוד לא סומן מה קרה בה" : `${d.stale} פגישות עברו ועוד לא סומן מה קרה בהן`}
          </Link>
        )}
        {d.overdue > 0 && (
          <Link className="achip amber" href="/tasks?f=late">
            <Icon name="clock" />
            {nOf(d.overdue, "משימה אחת באיחור", "משימות באיחור")}
          </Link>
        )}
        {!unassigned.length && !d.stale && !d.overdue && (
          <span className="achip ok">
            <Icon name="cc" />
            אין משהו דחוף
          </span>
        )}
      </div>
      {team && (
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-head">
          <h2>הנציגים היום</h2>
          <Link className="link" href="/team">
            לחיצה על נציג פותחת את כל הנתונים שלו
          </Link>
          <ColumnPicker table="team" columns={TEAM_COLUMNS} hidden={await hiddenColumns("team")} />
        </div>
        <TeamTable rows={team} />
      </div>
      )}
      <div className="grid-2 wide" style={{ marginTop: 0 }}>
        <div className="panel" id="night">
          <div className="panel-head">
            <h2>לקוחות חדשים</h2>
            <span className="muted">מאז {dayLabel(night)} 19:00</span>
          </div>
          {d.overnight.length ? (
            <ul className="nightlist">
              {d.overnight.map((l) => (
                <li key={l.id}>
                  <LeadLink id={l.id} name={l.name} sub={[l.projectName, l.source].filter(Boolean).join(", ")} />
                  <time>{relTime(new Date(l.createdAt))}</time>
                  {l.ownerId || !canAssign ? <Owner name={l.ownerName} /> : <AssignButtons leadId={l.id} people={d.people} />}
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">לא נכנסו לקוחות חדשים.</p>
          )}
          {canAssign && <AutoAssignAll leadIds={unassigned} />}
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2>פגישות היום וביום העבודה הבא</h2>
            <Link className="link" href="/meetings">
              לכל הפגישות
            </Link>
          </div>
          <Agenda items={d.agenda} />
        </div>
      </div>
      <div className="panel funnel">
        <div className="panel-head">
          <h2>מלקוח לעסקה {days === 1 ? "היום" : `ב-${days} הימים האחרונים`}</h2>
          <div className="seg" role="group" aria-label="תקופה">
            {[
              [1, "היום"],
              [7, "7 ימים"],
              [30, "30 יום"],
              [90, "90 יום"],
            ].map(([v, l]) => (
              <Link key={v} className={v === days ? "on" : ""} href={`/dashboard?d=${v}`}>
                {l}
              </Link>
            ))}
          </div>
        </div>
        <ol className="metro big" aria-label="משפך לקוחות">
          {d.funnel.map((n, i) => (
            <li key={F[i]}>
              <b className="n">{n}</b>
              <span className="dot" />
              <span className="lbl">{F[i]}</span>
              {i > 0 && <em className="rate">{rate(n, d.funnel[i - 1])}</em>}
            </li>
          ))}
        </ol>
      </div>
      <Achievements reps={perf.reps} tiles={perf.tiles} prev={perf.prev} />
      <div className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head">
          <h2>משימות הצוות</h2>
          <Link className="link" href="/tasks">
            לכל המשימות
          </Link>
        </div>
        <div style={{ overflow: "auto" }}>
          <table className="mini">
            <thead>
              <tr>
                <th>שם</th>
                <th>פתוחות</th>
                <th>באיחור</th>
                <th>להיום</th>
                <th>בוצעו השבוע</th>
              </tr>
            </thead>
            <tbody>
              {d.taskStats.map((t) => (
                <tr key={t.id}>
                  <td>
                    <Link href={`/tasks?user=${t.id}`} className="owner-link">
                      <Owner name={t.name} />
                    </Link>
                  </td>
                  <td>{t.open}</td>
                  <td className={t.late ? "late" : ""}>{t.late}</td>
                  <td>{t.dueToday}</td>
                  <td>{t.doneWeek}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

type Totals = { deals: number; held: number; set: number };

/** This month's achievements: the team's totals against last month, and who leads in deals and meetings. */
function Achievements({ reps, tiles, prev }: { reps: RepRow[]; tiles: Totals; prev: Totals }) {
  // the people who did something this month, best first: deals, then meetings held, then meetings set
  const board = reps
    .filter((r) => r.deals || r.held || r.set || r.received)
    .sort((a, b) => b.deals - a.deals || b.held - a.held || b.set - a.set || b.received - a.received);
  const lead = (k: "deals" | "held" | "set") => {
    const top = board.reduce<RepRow | null>((best, r) => (r[k] > 0 && (!best || r[k] > best[k]) ? r : best), null);
    return top ? { name: top.name, n: top[k] } : null;
  };
  const stars: { title: string; icon: "key" | "cc" | "cal"; who: { name: string; n: number } | null }[] = [
    { title: "הכי הרבה עסקאות", icon: "key", who: lead("deals") },
    { title: "הכי הרבה פגישות שהתקיימו", icon: "cc", who: lead("held") },
    { title: "הכי הרבה פגישות שנקבעו", icon: "cal", who: lead("set") },
  ];
  const change = (a: number, b: number) => (a === b ? "כמו בחודש שעבר" : a > b ? `${a - b}+ מאותם ימים בחודש שעבר` : `${b - a}- מאותם ימים בחודש שעבר`);
  const totals: [string, number, number][] = [
    ["עסקאות שנחתמו", tiles.deals, prev.deals],
    ["פגישות שהתקיימו", tiles.held, prev.held],
    ["פגישות שנקבעו", tiles.set, prev.set],
  ];
  const medal = ["🥇", "🥈", "🥉"];
  return (
    <div className="panel achieve" style={{ marginTop: 16 }}>
      <div className="panel-head">
        <h2>הישגים החודש</h2>
        <Link className="link" href="/performance">
          לכל הביצועים
        </Link>
      </div>
      <div className="ach-totals">
        {totals.map(([l, n, p]) => (
          <div key={l} className="ach-tile">
            <b>{n}</b>
            <span>{l}</span>
            <small className={n > p ? "up" : n < p ? "down" : ""}>{change(n, p)}</small>
          </div>
        ))}
      </div>
      <div className="ach-stars">
        {stars.map((s) => (
          <div key={s.title} className="ach-star">
            <Icon name={s.icon} />
            <div>
              <small>{s.title}</small>
              <b>{s.who ? `${s.who.name} (${s.who.n})` : "עוד אין"}</b>
            </div>
          </div>
        ))}
      </div>
      {board.length > 0 ? (
        <div style={{ overflow: "auto" }}>
          <table className="mini">
            <thead>
              <tr>
                <th>מקום</th>
                <th>שם</th>
                <th>לקוחות שקיבלו</th>
                <th>שיחות</th>
                <th>פגישות שנקבעו</th>
                <th>פגישות שהתקיימו</th>
                <th>עסקאות</th>
              </tr>
            </thead>
            <tbody>
              {board.map((r, i) => (
                <tr key={r.id}>
                  <td>{medal[i] ?? i + 1}</td>
                  <td>
                    <Owner name={r.name} />
                  </td>
                  <td>{r.received}</td>
                  <td>{r.calls}</td>
                  <td>{r.set}</td>
                  <td>{r.held}</td>
                  <td>
                    <b>{r.deals}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">עוד אין הישגים החודש.</p>
      )}
    </div>
  );
}
