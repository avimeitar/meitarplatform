import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/Icon";
import { Agenda } from "@/components/crm/Agenda";
import { LeadLink, StatusPill } from "@/components/crm/bits";
import { TaskList } from "@/components/crm/TaskList";
import { fT, relTime } from "@/lib/crm/dates";
import { periodOf } from "@/lib/crm/performance";
import { fmtMin, PERIODS, pctText } from "@/lib/crm/perfFormat";
import { repDetail } from "@/lib/crm/team";
import { hhmm } from "@/lib/hours";
import { formatPhone } from "@/lib/phone";
import { requirePageUser } from "@/lib/session";
import type { IconName } from "@/components/Icon";

export const metadata = { title: "נציג" };

const KIND: Record<string, { icon: IconName; l: string }> = {
  call: { icon: "phone", l: "שיחה" },
  miss: { icon: "phone-x", l: "שיחה שלא נענתה" },
  wa: { icon: "wa", l: "וואטסאפ" },
  status: { icon: "flag", l: "סטטוס" },
  meeting: { icon: "cal", l: "פגישה" },
  note: { icon: "note", l: "הערה" },
};

export default async function RepPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  await requirePageUser("reports.view");
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const period = periodOf({ p: sp.p });
  const d = await repDetail(id, period);
  if (!d) notFound();
  const t = d.today;
  const p = d.perf;
  const leads = (extra: Record<string, string>) => `/leads?${new URLSearchParams({ view: "all", owner: d.id, ...extra })}`;
  const periodLeads = (view: string) => leads({ view, from: period.from, to: period.to });

  return (
    <section className="team-rep">
      <div className="page-head">
        <div>
          <p className="sub">
            <Link href="/team" className="link">
              ← כל הנציגים
            </Link>
          </p>
          <h1>{d.name}</h1>
          <p className="sub">
            {d.roleName}
            {d.phone ? <> · {formatPhone(d.phone)}</> : null}
            {" · "}
            {t.inShift && t.shiftStart ? <span className="team-on">במשמרת מ-{fT(new Date(t.shiftStart))}</span> : "לא במשמרת"}
            {" · "}
            {d.lastLoginAt ? `נכנס/ה למערכת ${relTime(new Date(d.lastLoginAt))}` : "עוד לא נכנס/ה למערכת"}
            {d.autoAssign ? " · מקבל/ת לקוחות בחלוקה האוטומטית" : ""}
          </p>
        </div>
        <div className="head-actions">
          <Link className="btn" href={leads({})}>
            <Icon name="users" />
            הלקוחות
          </Link>
          <Link className="btn" href={`/tasks?user=${d.id}`}>
            <Icon name="check" />
            המשימות
          </Link>
          <Link className="btn" href={`/performance?rep=${d.id}`}>
            <Icon name="chart" />
            ביצועים
          </Link>
        </div>
      </div>

      <h2 className="team-h">היום</h2>
      <div className="kpis">
        <div className="kpi">
          <span>בתור השיחות</span>
          <b>{d.queue}</b>
          <small>לקוחות שמחכים לו/ה עכשיו</small>
        </div>
        <div className="kpi">
          <span>שיחות</span>
          <b>{t.calls}</b>
          <small>{t.answered} נענו</small>
        </div>
        <div className="kpi">
          <span>פגישות שקבע/ה</span>
          <b>{t.set}</b>
          <small>היום</small>
        </div>
        <div className="kpi">
          <span>חדשים שלא טופלו</span>
          <b>{t.untouched ? <Link href={leads({ view: "untouched" })}>{t.untouched}</Link> : 0}</b>
          <small>עוד לא התקשרו אליהם</small>
        </div>
        <div className="kpi">
          <span>באיחור</span>
          <b>{t.late ? <Link href={leads({ view: "late" })}>{t.late}</Link> : 0}</b>
          <small>היה צריך לחזור אליהם</small>
        </div>
        <div className="kpi">
          <span>משימות באיחור</span>
          <b>{t.lateTasks ? <Link href={`/tasks?f=late&user=${d.id}`}>{t.lateTasks}</Link> : 0}</b>
          <small>{t.lastActionAt ? `פעולה אחרונה ${relTime(new Date(t.lastActionAt))}` : "עוד אין פעולות"}</small>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>{period.title}</h2>
          <div className="seg" role="group" aria-label="תקופה">
            {PERIODS.map((x) => (
              <Link key={x.key} className={x.key === period.key ? "on" : ""} href={x.key === "month" ? `/team/${d.id}` : `/team/${d.id}?p=${x.key}`}>
                {x.label}
              </Link>
            ))}
          </div>
        </div>
        {p ? (
          <div className="kpis" style={{ marginBottom: 0 }}>
            <div className="kpi">
              <span>לקוחות שקיבל/ה</span>
              <b>{p.received}</b>
              <small>{p.untouched ? `${p.untouched} מהם עוד לא טופלו` : "כולם טופלו"}</small>
            </div>
            <div className="kpi">
              <span>שיחות</span>
              <b>{p.calls}</b>
              <small>{p.answered} נענו</small>
            </div>
            <div className="kpi">
              <span>זמן תגובה</span>
              <b>{fmtMin(p.responseMin)}</b>
              <small>חציון, בשעות העבודה</small>
            </div>
            <div className="kpi">
              <span>פגישות שנקבעו</span>
              <b>{p.set}</b>
              <small>{p.held === 1 ? "פגישה אחת התקיימה" : `${p.held} התקיימו`}</small>
            </div>
            <div className="kpi">
              <span>אחוז הגעה</span>
              <b>{pctText(p.showUpPct)}</b>
              <small>
                {p.held + p.canceled ? `${p.held} הגיעו מתוך ${p.held + p.canceled}` : "עוד אין פגישות שעברו"}
                {p.unmarked ? <em className="warn-text">, {p.unmarked} לא עודכנו</em> : null}
              </small>
            </div>
            <div className="kpi">
              <span>עסקאות</span>
              <b>{p.deals ? <Link href={periodLeads("won")}>{p.deals}</Link> : 0}</b>
              <small>שנחתמו בתקופה</small>
            </div>
            <div className="kpi">
              <span>שעות עבודה</span>
              <b>{hhmm(p.minutes)}</b>
              <small>מהחתימות בטלפון</small>
            </div>
          </div>
        ) : (
          <p className="empty">אין נתונים בתקופה הזאת.</p>
        )}
        <p className="muted" style={{ marginTop: 10 }}>
          אותם מספרים כמו במסך ביצועים, מסוננים לנציג הזה.
        </p>
      </div>

      <div className="grid-2 wide">
        <div className="panel">
          <div className="panel-head">
            <h2>הלקוחות שלו/ה לפי סטטוס</h2>
            <Link className="link" href={leads({})}>
              לכל הלקוחות
            </Link>
          </div>
          <ul className="team-status">
            {d.statuses
              .filter((s) => s.n > 0)
              .map((s) => (
                <li key={s.status}>
                  <Link href={leads({ status: s.status })}>
                    <StatusPill status={s.status} />
                    <b>{s.n}</b>
                  </Link>
                </li>
              ))}
            {!d.statuses.some((s) => s.n > 0) && <li className="empty">אין לקוחות משויכים.</li>}
          </ul>
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2>פגישות היום וביום העבודה הבא</h2>
          </div>
          <Agenda items={d.agenda} />
        </div>
      </div>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-head">
            <h2>משימות פתוחות</h2>
            <Link className="link" href={`/tasks?user=${d.id}`}>
              לכל המשימות
            </Link>
          </div>
          <TaskList tasks={d.tasks} empty="אין משימות פתוחות." />
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2>פעולות אחרונות</h2>
          </div>
          {d.recent.length ? (
            <ul className="team-recent">
              {d.recent.map((a) => (
                <li key={a.id}>
                  <Icon name={KIND[a.kind]?.icon ?? "note"} />
                  <div>
                    <LeadLink id={a.leadId} name={a.leadName} sub={`${KIND[a.kind]?.l ?? ""}${a.text ? ": " + a.text : ""}`} />
                  </div>
                  <time>{relTime(new Date(a.at))}</time>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">עוד אין פעולות.</p>
          )}
        </div>
      </div>
    </section>
  );
}
