import Link from "next/link";
import { Icon } from "@/components/Icon";
import { campaignNumbers, rangeOf, RANGES, ZERO, type Numbers } from "@/lib/campaignReport";
import { relTime } from "@/lib/crm/dates";
import { prisma } from "@/lib/db";
import { metaConfig } from "@/lib/meta";
import { adsConnection } from "@/lib/metaAds";
import { effectiveOf, money, per } from "@/lib/metaAdsSpec";
import { capiSettings } from "@/lib/metaCapi";
import { requirePageUser } from "@/lib/session";
import { RangeSeg, StatusButton, SyncButton } from "./CampaignControls";
import "../reports.css";
import "./campaigns.css";

export const metadata = { title: "קמפיינים" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "—");

/** Facebook and Instagram lead campaigns: what they cost, and what became of their leads here. */
export default async function CampaignsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser("campaigns.manage");
  const sp = await searchParams;
  const r = rangeOf(one(sp.d));
  const showAll = one(sp.all) === "1";
  const configured = !!metaConfig();
  const [conn, capi, accounts, campaigns, nums] = await Promise.all([
    adsConnection(),
    capiSettings(),
    prisma.metaAdAccount.findMany({ orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
    prisma.metaCampaign.findMany({
      where: showAll ? {} : { status: { notIn: ["ARCHIVED", "DELETED"] } },
      include: { project: { select: { name: true } }, account: { select: { name: true, currency: true } } },
      orderBy: [{ createdAt: "desc" }],
    }),
    campaignNumbers(r),
  ]);
  const currency = accounts.find((a) => a.isDefault)?.currency ?? accounts[0]?.currency ?? "ILS";
  const t = nums.total;
  const numOf = (id: string): Numbers => nums.by.get(id) ?? ZERO;
  // running first, then by what they spent in the period
  const rows = [...campaigns].sort((a, b) => Number(b.status === "ACTIVE") - Number(a.status === "ACTIVE") || numOf(b.id).spend - numOf(a.id).spend);
  const manyAccounts = new Set(campaigns.map((c) => c.accountId)).size > 1;
  const lastSync = accounts.map((a) => a.lastSyncAt).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0];
  const hidden = showAll ? 0 : await prisma.metaCampaign.count({ where: { status: { in: ["ARCHIVED", "DELETED"] } } });
  const extra = showAll ? "all=1" : "";

  return (
    <section className="reports cp">
      <div className="page-head">
        <div>
          <h1>קמפיינים בפייסבוק ובאינסטגרם</h1>
          <p className="sub">בונים ומפרסמים קמפיינים של לידים, ורואים מה קרה ללידים שלהם: פגישות ועסקאות, ומה כל אחד מהם עלה.</p>
        </div>
        <div className="head-actions">
          {conn && <SyncButton />}
          <Link className="btn" href="/campaigns/settings">
            <Icon name="filter" />
            הגדרות
          </Link>
          {conn && (
            <Link className="btn primary" href="/campaigns/new">
              <Icon name="plus" />
              קמפיין חדש
            </Link>
          )}
        </div>
      </div>

      {!configured ? (
        <div className="panel cp-start">
          <h2 className="h-sm">החיבור לפייסבוק עוד לא הוגדר</h2>
          <p className="muted">
            צריך אפליקציה של Meta ואת המשתנים <code className="cp-code">META_APP_ID</code> ו-<code className="cp-code">META_APP_SECRET</code> ב-Railway. ההוראות בקובץ docs/META_SETUP.md.
          </p>
        </div>
      ) : !conn ? (
        <div className="panel cp-start">
          <span className="cp-start-ic" aria-hidden="true">
            <Icon name="mega" />
          </span>
          <div>
            <h2 className="h-sm">לחבר את חשבון המודעות</h2>
            <p className="muted">פעם אחת: מחברים את חשבון המודעות של פייסבוק, ומאז בונים, מפרסמים ומודדים את הקמפיינים מכאן.</p>
          </div>
          <Link className="btn primary" href="/campaigns/settings">
            לחיבור
          </Link>
        </div>
      ) : (
        <>
          {conn.lastError && (
            <p className="warn-line cp-line">
              <Icon name="alert" />
              <span>
                {conn.lastError}{" "}
                <Link className="link" href="/campaigns/settings">
                  להגדרות
                </Link>
              </span>
            </p>
          )}
          {!capi.enabled && (
            <p className="warn-line cp-line cp-tip">
              <Icon name="zap" />
              <span>
                פייסבוק עוד לא יודעים אילו לידים הגיעו לפגישות. כששולחים להם את תוצאות הטיפול, הקמפיינים לומדים להביא עוד לידים כאלה.{" "}
                <Link className="link" href="/campaigns/settings#capi">
                  להפעלה
                </Link>
              </span>
            </p>
          )}
        </>
      )}

      {(campaigns.length > 0 || hidden > 0) && (
        <>
          <div className="toolbar">
            <RangeSeg value={r.key} options={RANGES} base="/campaigns" extra={extra} />
            <Link className={"filter" + (showAll ? " on" : "")} href={showAll ? (r.key === "30" ? "/campaigns" : `/campaigns?d=${r.key}`) : `/campaigns?${new URLSearchParams({ ...(r.key !== "30" ? { d: r.key } : {}), all: "1" })}`} scroll={false}>
              {showAll ? "בלי הקמפיינים שהסתיימו" : `גם קמפיינים שהסתיימו${hidden ? ` (${hidden})` : ""}`}
            </Link>
            {lastSync && <span className="muted cp-sync">עודכן מפייסבוק {relTime(lastSync)}</span>}
          </div>
          <div className="rp-body">
            <div className="kpis perf-kpis">
              <div className="kpi">
                <span>הוצאה</span>
                <b className="num">{money(t.spend, currency)}</b>
                <small>{r.title}</small>
              </div>
              <div className="kpi">
                <span>לידים שנכנסו למערכת</span>
                <b className="num">{t.leads}</b>
                <small>פייסבוק ספרו {t.metaLeads}</small>
              </div>
              <div className="kpi">
                <span>עלות לליד</span>
                <b className="num">{money(per(t.spend, t.leads), currency)}</b>
                <small>לפי הלידים שנכנסו</small>
              </div>
              <div className="kpi">
                <span>פגישות שנקבעו</span>
                <b className="num">{t.meetings}</b>
                <small>{t.leads ? `${pct(t.meetings, t.leads)} מהלידים · ${t.held} התקיימו` : "עוד אין לידים"}</small>
              </div>
              <div className="kpi">
                <span>עלות לפגישה</span>
                <b className="num">{money(per(t.spend, t.meetings), currency)}</b>
                <small>{t.held ? `${money(per(t.spend, t.held), currency)} לפגישה שהתקיימה` : "עוד אין פגישות שהתקיימו"}</small>
              </div>
              <div className="kpi">
                <span>עסקאות</span>
                <b className="num">{t.won}</b>
                <small>{t.won ? `${money(per(t.spend, t.won), currency)} לעסקה` : `${t.lost} סומנו לא רלוונטיים`}</small>
              </div>
            </div>

            <div className="panel perf-table">
              <div className="panel-head">
                <h3>הקמפיינים</h3>
                <span className="muted">המספרים של {r.title}. לידים, פגישות ועסקאות לפי מה שקרה במערכת ללידים שהקמפיין הביא</span>
              </div>
              {rows.length ? (
                <div className="rp-scroll">
                  <table className="mini cp-table">
                    <thead>
                      <tr>
                        <th scope="col">קמפיין</th>
                        <th scope="col">מצב</th>
                        <th scope="col" className="num">תקציב יומי</th>
                        <th scope="col" className="num">הוצאה</th>
                        <th scope="col" className="num">לידים</th>
                        <th scope="col" className="num">עלות לליד</th>
                        <th scope="col" className="num">פגישות</th>
                        <th scope="col" className="num">עלות לפגישה</th>
                        <th scope="col" className="num">עסקאות</th>
                        <th scope="col">
                          <span className="sr">פעולות</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((c) => {
                        const n = numOf(c.id);
                        const st = effectiveOf(c.effective ?? c.status);
                        const cur = c.account.currency;
                        return (
                          <tr key={c.id} className={c.status === "ARCHIVED" || c.status === "DELETED" ? "cp-off" : undefined}>
                            <td className="cp-name">
                              <Link href={`/campaigns/${c.id}`}>{c.name}</Link>
                              <small>
                                {c.project?.name ?? "בלי פרויקט"}
                                {manyAccounts ? ` · ${c.account.name}` : ""}
                                {!c.builtById ? " · נבנה במנהל המודעות" : ""}
                              </small>
                            </td>
                            <td>
                              <span className={"st-pill " + st.c}>{st.l}</span>
                            </td>
                            <td className="num">{c.dailyBudget !== null ? money(c.dailyBudget, cur) : <span className="muted">בקבוצות</span>}</td>
                            <td className="num">{money(n.spend, cur)}</td>
                            <td className="num">
                              {n.leads}
                              {n.metaLeads !== n.leads && <small>פייסבוק: {n.metaLeads}</small>}
                            </td>
                            <td className="num">{money(per(n.spend, n.leads), cur)}</td>
                            <td className="num">
                              {n.meetings}
                              {n.held > 0 && <small>{n.held} התקיימו</small>}
                            </td>
                            <td className="num">{money(per(n.spend, n.meetings), cur)}</td>
                            <td className="num">{n.won}</td>
                            <td className="cp-acts">
                              <StatusButton c={{ id: c.id, name: c.name, status: c.status, budget: c.dailyBudget !== null ? money(c.dailyBudget, cur) : null, published: !!c.publishedAt || !c.builtById }} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="empty">אין קמפיינים פעילים. {hidden ? "קמפיינים שהסתיימו מוצגים בלחיצה למעלה." : ""}</p>
              )}
            </div>

            <details className="perf-how">
              <summary>איך סופרים</summary>
              <dl>
                <dt>הוצאה</dt>
                <dd>כמו בפייסבוק, לפי הימים בתקופה. המספרים מתעדכנים מפייסבוק כל שעה, ואפשר לעדכן גם עכשיו בכפתור למעלה.</dd>
                <dt>לידים</dt>
                <dd>לקוחות שהגיעו מהטפסים של הקמפיין בתקופה, כולל לקוחות קיימים שמילאו שוב. פייסבוק סופרים קצת אחרת (לפי היום שבו ראו את המודעה), ולכן המספר שלהם מוצג לידו.</dd>
                <dt>פגישות ועסקאות</dt>
                <dd>מה קרה עד היום ללידים שנכנסו בתקופה: נקבעה להם פגישה, הפגישה התקיימה, או שנחתמה עסקה.</dd>
                <dt>עלות</dt>
                <dd>ההוצאה בתקופה חלקי המספר. כשאין עדיין במה לחלק, מופיע ״—״.</dd>
              </dl>
            </details>
          </div>
        </>
      )}
      {conn && !campaigns.length && !hidden && (
        <div className="panel cp-start">
          <span className="cp-start-ic" aria-hidden="true">
            <Icon name="mega" />
          </span>
          <div>
            <h2 className="h-sm">עוד אין קמפיינים</h2>
            <p className="muted">קמפיין חדש נבנה כאן בכמה שלבים: טופס הלידים, הקהל, התקציב והמודעות. הוא נשמר מושהה, ומתחיל לרוץ רק כשמפרסמים אותו.</p>
          </div>
          <Link className="btn primary" href="/campaigns/new">
            <Icon name="plus" />
            קמפיין חדש
          </Link>
        </div>
      )}
    </section>
  );
}
