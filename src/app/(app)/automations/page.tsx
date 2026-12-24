import Link from "next/link";
import { redirect } from "next/navigation";
import { AUTO_KEYS, AUTOS, getAutoConfig } from "@/lib/automations";
import { getCapi, STAGES } from "@/lib/capi";
import { fD, fT, DAY } from "@/lib/crm/dates";
import { prisma } from "@/lib/db";
import { isManagement, requirePageUser } from "@/lib/session";
import { waConfig } from "@/lib/whatsapp/config";
import { getRules, hoursText } from "@/lib/whatsapp/rules";
import { READY, READY_FOR, READY_NO_ANSWER } from "@/lib/whatsapp/ready";
import { AutoCard, CapiForm, FlowCard } from "./AutoTools";

export const metadata = { title: "אוטומציות" };

const KIND_LABEL: Record<string, string> = { ...Object.fromEntries(AUTO_KEYS.map((k) => [k, AUTOS[k].title])), capi: "דיווח ל-Meta" };
const STATUS: Record<string, [string, string]> = { SENT: ["נשלח", "ok"], FAILED: ["נכשל", "bad"], SKIPPED: ["דולג", "wait"], SENDING: ["בשליחה", "wait"] };

export default async function AutomationsPage({ searchParams }: { searchParams: Promise<{ k?: string }> }) {
  if (!isManagement(await requirePageUser())) redirect("/denied");
  const sp = await searchParams;
  const now = new Date();
  const week = new Date(now.getTime() - 7 * DAY);
  const filter = sp.k && (sp.k in KIND_LABEL) ? sp.k : null;
  const [cfg, capi, rules, templates, counts, runs, flowWeek, running] = await Promise.all([
    getAutoConfig(),
    getCapi(),
    getRules(),
    prisma.waTemplate.findMany({ where: { status: "APPROVED" }, orderBy: { title: "asc" }, select: { id: true, title: true, category: true, body: true } }),
    prisma.automationRun.groupBy({ by: ["kind", "status"], where: { createdAt: { gte: week } }, _count: { _all: true } }),
    prisma.automationRun.findMany({ where: filter ? { kind: filter } : {}, orderBy: { createdAt: "desc" }, take: 60 }),
    prisma.leadFlow.findMany({ where: { kind: "noAnswer", OR: [{ startedAt: { gte: week } }, { updatedAt: { gte: week } }] }, select: { startedAt: true, status: true, stopWhy: true, stoppedAt: true, updatedAt: true } }),
    prisma.leadFlow.count({ where: { kind: "noAnswer", status: "ACTIVE" } }),
  ]);
  const leadIds = [...new Set(runs.map((r) => r.leadId).filter((x): x is string => !!x))];
  const names = new Map((await prisma.lead.findMany({ where: { id: { in: leadIds } }, select: { id: true, name: true } })).map((l) => [l.id, l.name]));
  const count = (kind: string, status: string) => counts.find((c) => c.kind === kind && c.status === status)?._count._all ?? 0;
  // the messages to a client who didn't answer: each step's template (also one Meta hasn't approved yet), and the week
  const naIds = cfg.noAnswer.steps.filter((x): x is string => !!x);
  const naTpls = naIds.length ? await prisma.waTemplate.findMany({ where: { id: { in: naIds } }, select: { id: true, title: true, status: true } }) : [];
  const naSteps = cfg.noAnswer.steps.map((id) => (id ? (naTpls.find((t) => t.id === id) ?? null) : null));
  const readyTitles = READY_NO_ANSWER.map((k) => READY[k].title);
  const haveReady = await prisma.waTemplate.count({ where: { title: { in: readyTitles }, status: { notIn: ["DELETED", "PENDING_DELETION"] } } });
  // the other automations: the templates chosen that Meta hasn't approved yet, and the ready-made ones still missing
  const chosenIds = AUTO_KEYS.filter((k) => k !== "noAnswer").flatMap((k) => [cfg[k].templateId, ...cfg[k].steps]).filter((x): x is string => !!x);
  const waiting = chosenIds.length ? await prisma.waTemplate.findMany({ where: { id: { in: chosenIds }, status: { not: "APPROVED" } }, select: { id: true, title: true } }) : [];
  const allTitles = Object.values(READY).map((t) => t.title);
  const present = new Set((await prisma.waTemplate.findMany({ where: { title: { in: allTitles }, status: { notIn: ["DELETED", "PENDING_DELETION"] } }, select: { title: true } })).map((t) => t.title));
  const readyText = (k: (typeof AUTO_KEYS)[number]): string | null => {
    const keys = READY_FOR[k];
    if (!keys) return null;
    const missing = keys.some((r) => !present.has(READY[r].title));
    const empty = !cfg[k].templateId || (cfg[k].steps.length > 1 && !cfg[k].steps[1]);
    if (!missing && !empty) return null;
    return `יש ${keys.length === 1 ? "תבנית מוכנה" : `${keys.length} תבניות מוכנות`}: ${keys.map((r) => `״${READY[r].title}״`).join(" ו")}${keys.length === 1 ? ". היא תתווסף כטיוטה ותוגש" : ". הן יתווספו כטיוטות ויוגשו"} לאישור Meta.`;
  };
  const inWeek = (d: Date | null) => !!d && d >= week;
  const flowStats = {
    sent: count("noAnswer", "SENT"),
    started: flowWeek.filter((f) => inWeek(f.startedAt)).length,
    running,
    reached: flowWeek.filter((f) => inWeek(f.stoppedAt) && ["answered", "replied", "meeting", "status"].includes(f.stopWhy ?? "")).length,
    done: flowWeek.filter((f) => f.status === "DONE" && inWeek(f.updatedAt)).length,
    failed: flowWeek.filter((f) => inWeek(f.stoppedAt) && (f.stopWhy === "failed" || f.stopWhy === "template")).length,
  };
  const wa = waConfig();

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>אוטומציות</h1>
          <p className="sub">הודעות וואטסאפ שיוצאות לבד ברגעים הנכונים, התראות למנהלים, ודיווח ל-Meta על לקוחות שהתקדמו. כל אחת נדלקת בנפרד, ופועלת רק על מה שקורה מהרגע שהודלקה.</p>
        </div>
      </div>

      {!wa && <p className="auto-warn">המספר העסקי עוד לא מחובר, ולכן הודעות הוואטסאפ לא ייצאו. <Link href="/whatsapp/connect">להגדרות הוואטסאפ</Link></p>}
      {wa?.fake && <p className="auto-warn">הוואטסאפ במצב בדיקה: ההודעות נרשמות בשיחות אבל לא יוצאות באמת.</p>}

      <div className="auto-grid">
        {AUTO_KEYS.map((k) =>
          k === "noAnswer" ? (
            <FlowCard
              key={k}
              title={AUTOS[k].title}
              when={AUTOS[k].when}
              hint={AUTOS[k].hint ?? ""}
              on={cfg[k].on}
              steps={naSteps}
              templates={templates}
              canAddReady={haveReady < readyTitles.length || naSteps.some((s) => !s)}
              week={flowStats}
            />
          ) : (
            <AutoCard
            key={k}
            k={k}
            title={AUTOS[k].title}
            when={AUTOS[k].when}
            hint={AUTOS[k].hint ?? null}
            wa={AUTOS[k].wa}
            state={{ on: cfg[k].on, templateId: cfg[k].templateId, steps: cfg[k].steps }}
            waiting={waiting}
            second={k === "meetDayBefore" ? "תבנית כשאין מספר רכב (מבקשת אותו)" : undefined}
            ready={readyText(k)}
            templates={templates}
            week={{ sent: count(k, "SENT"), failed: count(k, "FAILED"), skipped: count(k, "SKIPPED") }}
            />
          ),
        )}
      </div>
      <p className="muted auto-note">הודעות שאינן על פגישה יוצאות רק {hoursText(rules)} (משנים בהגדרות הוואטסאפ). אישור פגישה ותזכורת שעתיים לפני יוצאים בכל שעה. תבנית שיווקית נשלחת רק ללקוח שאישר לקבל הודעות ולא ביקש הסרה.</p>

      <div className="panel auto-capi">
        <div className="panel-head">
          <h2>דיווח ל-Meta על לקוחות שהתקדמו</h2>
          <span className={"tag" + (capi.on ? " ok" : "")}>{capi.on ? "פועל" : "כבוי"}</span>
        </div>
        <p className="muted">
          לקוח שהגיע מטופס בפייסבוק או באינסטגרם וקבע פגישה, הגיע לפגישה או חתם, מדווח ל-Meta ({Object.values(STAGES).map((s) => s.event).join(", ")}). כך הקמפיינים לומדים איזה לידים הופכים לעסקאות ומחפשים עוד כמותם. בהגדרות ב-Meta:
          Events Manager, ״חיבור מקורות נתונים״, CRM, ומשם מעתיקים את מזהה ה-Dataset ויוצרים מפתח גישה.
        </p>
        <CapiForm s={{ on: capi.on, datasetId: capi.datasetId, hasToken: !!capi.token, testCode: capi.testCode }} week={{ sent: count("capi", "SENT"), failed: count("capi", "FAILED") }} />
      </div>

      <div className="panel flush auto-log">
        <div className="panel-head">
          <h2>מה קרה לאחרונה</h2>
          <div className="seg" role="group" aria-label="סינון">
            <Link className={!filter ? "on" : ""} href="/automations">הכל</Link>
            {Object.entries(KIND_LABEL).map(([k, l]) => (
              <Link key={k} className={filter === k ? "on" : ""} href={`/automations?k=${k}`}>
                {l}
              </Link>
            ))}
          </div>
        </div>
        {!runs.length ? (
          <p className="empty">עוד לא קרה כלום. כשאוטומציה תפעל, כל פעולה שלה תופיע כאן.</p>
        ) : (
          <table className="data">
            <thead>
              <tr>
                <th>מתי</th>
                <th>אוטומציה</th>
                <th>לקוח</th>
                <th>מצב</th>
                <th>פרטים</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => {
                const st = STATUS[r.status] ?? [r.status, "wait"];
                return (
                  <tr key={r.id}>
                    <td className="muted">
                      {fD(r.createdAt)} {fT(r.createdAt)}
                    </td>
                    <td>{KIND_LABEL[r.kind] ?? r.kind}</td>
                    <td>{r.leadId ? <Link href={`/leads/${r.leadId}`}>{names.get(r.leadId) ?? "לקוח שנמחק"}</Link> : <span className="muted">—</span>}</td>
                    <td>
                      <span className={`tag auto-${st[1]}`}>{st[0]}</span>
                    </td>
                    <td className="auto-detail">{r.detail ?? ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
