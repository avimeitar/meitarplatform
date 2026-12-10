import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/Icon";
import { Agenda } from "@/components/crm/Agenda";
import { LeadLink, StatusPill } from "@/components/crm/bits";
import { TaskList } from "@/components/crm/TaskList";
import { addDays, dayLabel, fT, relTime, sod } from "@/lib/crm/dates";
import { periodOf } from "@/lib/crm/performance";
import { fmtMin, PERIODS, pctText } from "@/lib/crm/perfFormat";
import { repDetail } from "@/lib/crm/team";
import { LEVEL_ORDER, LEVELS } from "@/lib/crm/score";
import { ScorePill } from "@/components/crm/Score";
import { hhmm } from "@/lib/hours";
import { fmtActive, GAP_MIN, type DaySummary } from "@/lib/presence";
import { formatPhone } from "@/lib/phone";
import { redirect } from "next/navigation";
import { isManagement, requirePageUser } from "@/lib/session";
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
  // system administrators only: active time and breaks are not for sales managers or agents
  if (!isManagement(await requirePageUser())) redirect("/denied");
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const period = periodOf({ p: sp.p });
  const day = dayOf(sp.day);
  const d = await repDetail(id, period, day);
  if (!d) notFound();
  const t = d.today;
  const p = d.perf;
  const leads = (extra: Record<string, string>) => `/leads?${new URLSearchParams({ view: "all", owner: d.id, ...extra })}`;
  const periodLeads = (view: string) => leads({ view, from: period.from, to: period.to });
  const here = (extra: Record<string, string | null>) => {
    const q = new URLSearchParams();
    const all = { p: period.key === "month" ? null : period.key, day: sp.day && dayOf(sp.day).getTime() !== sod(new Date()).getTime() ? ymd(day) : null, ...extra };
    for (const [k, v] of Object.entries(all)) if (v) q.set(k, v);
    const qs = q.toString();
    return `/team/${d.id}${qs ? "?" + qs : ""}`;
  };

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

      <WorkDay s={d.day} prevHref={here({ day: ymd(addDays(day, -1)) })} nextHref={day < sod(new Date()) ? here({ day: addDays(day, 1).getTime() === sod(new Date()).getTime() ? null : ymd(addDays(day, 1)) }) : null} todayHref={here({ day: null })} />

      <div className="panel">
        <div className="panel-head">
          <h2>{period.title}</h2>
          <div className="seg" role="group" aria-label="תקופה">
            {PERIODS.map((x) => (
              <Link key={x.key} className={x.key === period.key ? "on" : ""} href={here({ p: x.key === "month" ? null : x.key })}>
                {x.label}
              </Link>
            ))}
          </div>
        </div>
        {p ? (
          <div className="kpis" style={{ marginBottom: 0, gridTemplateColumns: "repeat(auto-fit,minmax(125px,1fr))" }}>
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
            <div className="kpi">
              <span>זמן פעיל במערכת</span>
              <b>{fmtActive(d.periodActiveMin)}</b>
              <small>זמן שבו נגע/ה במערכת</small>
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
          {Object.keys(t.levels).length > 0 && (
            <>
              <h3 className="wd-h">הלקוחות הפתוחים לפי רמה</h3>
              <ul className="team-status">
                {LEVEL_ORDER.filter((l) => t.levels[l]).map((l) => (
                  <li key={l}>
                    <Link href={leads({ level: l })} title={LEVELS[l].l}>
                      <ScorePill level={l} />
                      <b>{t.levels[l]}</b>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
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

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** ?day=2026-12-09, never after today; today when missing. */
function dayOf(v: string | undefined): Date {
  const today = sod(new Date());
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v ?? "");
  if (!m) return today;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  if (d.getDate() !== +m[3] || d > today) return today;
  return d;
}

/** One day of work in the system: the stretches of touches on a line across the day, and the breaks between them. */
function WorkDay({ s, prevHref, nextHref, todayHref }: { s: DaySummary & { date: string; shiftMin: number; inShiftNow: boolean }; prevHref: string; nextHref: string | null; todayHref: string }) {
  const date = new Date(s.date);
  const isToday = date.getTime() === sod(new Date()).getTime();
  // the line runs at least 8:00–20:00, and wider when the day was
  const h = (iso: string) => (new Date(iso).getTime() - date.getTime()) / 3_600_000;
  const from = Math.min(8, s.first ? Math.floor(h(s.first)) : 8);
  const to = Math.max(20, s.last ? Math.ceil(h(s.last)) : 20);
  const pos = (iso: string) => ((h(iso) - from) / (to - from)) * 100;
  const ticks: number[] = [];
  for (let x = from; x <= to; x += 2) ticks.push(x);
  const long = s.breaks.filter((b) => b.minutes >= 30).length;
  return (
    <div className="panel workday">
      <div className="panel-head">
        <h2>זמן עבודה במערכת: {isToday ? "היום" : dayLabel(date)}</h2>
        <div className="seg" role="group" aria-label="יום">
          <Link href={prevHref}>יום קודם</Link>
          {nextHref ? <Link href={nextHref}>יום הבא</Link> : null}
          {!isToday ? <Link href={todayHref}>היום</Link> : null}
        </div>
      </div>
      {s.first && s.last ? (
        <>
          <div className="kpis" style={{ marginBottom: 14 }}>
            <div className="kpi">
              <span>נגיעה ראשונה</span>
              <b>{fT(new Date(s.first))}</b>
              <small>נגיעה אחרונה {fT(new Date(s.last))}</small>
            </div>
            <div className="kpi">
              <span>זמן פעיל</span>
              <b>{fmtActive(s.activeMin)}</b>
              <small>מתוך {fmtActive(Math.round((new Date(s.last).getTime() - new Date(s.first).getTime()) / 60_000))} מהנגיעה הראשונה לאחרונה</small>
            </div>
            <div className="kpi">
              <span>הפסקות</span>
              <b>{s.breaks.length}</b>
              <small>{s.breaks.length ? `בסך הכול ${fmtActive(s.breakMin)}${long ? `, ${long} מעל חצי שעה` : ""}` : `אף פעם לא יותר מ-${GAP_MIN} דק׳ בלי לגעת`}</small>
            </div>
            <div className="kpi">
              <span>ההפסקה הכי ארוכה</span>
              <b>{s.longestBreakMin ? fmtActive(s.longestBreakMin) : "—"}</b>
              <small>&nbsp;</small>
            </div>
            <div className="kpi">
              <span>זמן במשמרת</span>
              <b>{s.shiftMin ? hhmm(s.shiftMin) : "—"}</b>
              <small>{s.inShiftNow ? "עדיין במשמרת" : s.shiftMin ? "מהחתימות בטלפון" : "לא נחתמה משמרת"}</small>
            </div>
          </div>
          <div className="wd-line" aria-hidden="true">
            {s.spans.map((x) => (
              <span key={x.from} className="wd-on" style={{ insetInlineStart: `${pos(x.from)}%`, width: `max(2px, ${pos(x.to) - pos(x.from)}%)` }} title={`${fT(new Date(x.from))}–${fT(new Date(x.to))}`} />
            ))}
          </div>
          <div className="wd-ticks" aria-hidden="true">
            {ticks.map((t) => (
              <span key={t} style={{ insetInlineStart: `${((t - from) / (to - from)) * 100}%` }}>
                {t}:00
              </span>
            ))}
          </div>
          {s.breaks.length > 0 && (
            <>
              <h3 className="wd-h">הפסקות של יותר מ-{GAP_MIN} דקות בלי לגעת במערכת</h3>
              <ul className="wd-breaks">
                {s.breaks.map((b) => (
                  <li key={b.from} className={b.minutes >= 30 ? "long" : ""}>
                    <b>
                      {fT(new Date(b.from))}–{fT(new Date(b.to))}
                    </b>
                    <span>{fmtActive(b.minutes)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="muted wd-note">
            נגיעה היא הקלדה, לחיצה או גלילה במערכת (תזוזת עכבר לבד לא נחשבת). עד {GAP_MIN} דקות בלי נגיעה נחשבות עבודה, למשל קריאה או שיחה קצרה. שיחת טלפון ארוכה בלי לגעת במערכת תופיע כהפסקה.
          </p>
        </>
      ) : (
        <p className="empty">{isToday ? "עוד לא נגע/ה במערכת היום." : "לא נגע/ה במערכת ביום הזה."}</p>
      )}
    </div>
  );
}
