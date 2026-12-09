import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/Icon";
import { campaignDetail, daysOf, rangeOf, RANGES, ZERO } from "@/lib/campaignReport";
import { ST, isLeadStatus } from "@/lib/crm/constants";
import { fD, fT, relTime } from "@/lib/crm/dates";
import { prisma } from "@/lib/db";
import { ACCOUNT_STATUS, accountUsable } from "@/lib/metaAds";
import { adsManagerUrl, effectiveOf, fromMinor, GOAL_LABELS, money, per, type Goal } from "@/lib/metaAdsSpec";
import { requirePageUser } from "@/lib/session";
import { BudgetButton, ProjectSelect, RangeSeg, StatusButton } from "../CampaignControls";
import { DayBars } from "../DayBars";
import "../../reports.css";
import "../campaigns.css";

export const metadata = { title: "קמפיין" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "—");
const symbolOf = (currency: string) => (currency === "ILS" ? "₪" : currency);

export default async function CampaignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser("campaigns.manage");
  const { id } = await params;
  const sp = await searchParams;
  const c = /^\d{1,30}$/.test(id)
    ? await prisma.metaCampaign.findUnique({ where: { id }, include: { account: true, project: { select: { id: true, name: true } }, ads: { orderBy: { createdAt: "asc" } } } })
    : null;
  if (!c) notFound();
  const r = rangeOf(one(sp.d));
  const [d, projects, form, page, recent, builder, publisher] = await Promise.all([
    campaignDetail(c.id, r),
    prisma.project.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    c.formId ? prisma.metaForm.findUnique({ where: { id: c.formId }, select: { name: true } }) : null,
    c.pageId ? prisma.metaPage.findUnique({ where: { id: c.pageId }, select: { name: true, active: true } }) : null,
    prisma.inquiry.findMany({
      where: { metaCampaignId: c.id },
      orderBy: { createdAt: "desc" },
      take: 12,
      select: { id: true, createdAt: true, metaAdId: true, lead: { select: { id: true, name: true, status: true, owner: { select: { name: true } } } } },
    }),
    c.builtById ? prisma.user.findUnique({ where: { id: c.builtById }, select: { name: true } }) : null,
    c.publishedById ? prisma.user.findUnique({ where: { id: c.publishedById }, select: { name: true } }) : null,
  ]);
  const cur = c.account.currency;
  const t = d.total;
  const st = effectiveOf(c.effective ?? c.status);
  const built = !!c.builtById;
  const waiting = built && !c.publishedAt && c.status === "PAUSED";
  const warnings = one(sp.w)
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 5);
  const projectList = c.project && !projects.some((p) => p.id === c.project?.id) ? [...projects, c.project] : projects;
  const adName = new Map(c.ads.map((a) => [a.id, a.name]));
  const days = daysOf(r, c.metaCreatedAt ?? c.createdAt).map((k) => ({ key: k, ...(d.days.get(k) ?? { spend: 0, metaLeads: 0, leads: 0 }) }));
  const funnel: [string, number][] = [
    ["לידים", t.leads],
    ["נקבעה פגישה", t.meetings],
    ["התקיימה פגישה", t.held],
    ["נחתמה עסקה", t.won],
  ];

  return (
    <section className="reports cp">
      <Link href="/campaigns" className="back cp-back">
        <Icon name="back" />
        כל הקמפיינים
      </Link>
      <div className="page-head">
        <div>
          <h1>
            {c.name} <span className={"st-pill " + st.c}>{st.l}</span>
          </h1>
          <p className="sub">
            <span>{c.account.name}</span>
            <ProjectSelect id={c.id} value={c.project?.id ?? null} projects={projectList} />
            {c.goal && <span className="chip">{GOAL_LABELS[c.goal as Goal] ?? c.goal}</span>}
          </p>
        </div>
        <div className="head-actions">
          <BudgetButton id={c.id} name={c.name} daily={c.dailyBudget !== null ? fromMinor(c.dailyBudget, cur) : null} symbol={symbolOf(cur)} />
          <a className="btn" href={adsManagerUrl(c.accountId, c.id)} target="_blank" rel="noopener noreferrer">
            במנהל המודעות
          </a>
          <StatusButton size="lg" c={{ id: c.id, name: c.name, status: c.status, budget: c.dailyBudget !== null ? money(c.dailyBudget, cur) : null, published: !!c.publishedAt || !built }} />
        </div>
      </div>

      {warnings.map((w) => (
        <p key={w} className="warn-line cp-line">
          <Icon name="alert" />
          <span>{w}</span>
        </p>
      ))}
      {!accountUsable(c.account.status) && (
        <p className="warn-line cp-line">
          <Icon name="alert" />
          <span>חשבון המודעות ״{c.account.name}״ לא יכול להריץ מודעות כרגע ({ACCOUNT_STATUS[c.account.status] ?? c.account.status}). מסדרים את זה בפייסבוק, בהגדרות התשלום של החשבון.</span>
        </p>
      )}

      {waiting && (
        <div className="panel cp-ready">
          <div>
            <h2 className="h-sm">הקמפיין מוכן ומחכה לפרסום</h2>
            <p className="muted">
              הכול נבנה בפייסבוק: {c.ads.length === 1 ? "המודעה" : `${c.ads.length} המודעות`}, הקהל והתקציב. שום דבר לא רץ ושום דבר לא עולה כסף עד שלוחצים ״פרסום״. אפשר לבדוק כאן את
              המודעות, או במנהל המודעות של פייסבוק.
            </p>
          </div>
          <StatusButton size="lg" c={{ id: c.id, name: c.name, status: c.status, budget: c.dailyBudget !== null ? money(c.dailyBudget, cur) : null, published: false }} />
        </div>
      )}

      <div className="toolbar">
        <RangeSeg value={r.key} options={RANGES} base={`/campaigns/${c.id}`} />
        {c.syncedAt && <span className="muted cp-sync">עודכן מפייסבוק {relTime(c.syncedAt)}</span>}
      </div>
      <div className="rp-body">
        <div className="kpis perf-kpis">
          <div className="kpi">
            <span>הוצאה</span>
            <b className="num">{money(t.spend, cur)}</b>
            <small>{t.impressions ? `${t.impressions.toLocaleString("he-IL")} חשיפות · ${t.clicks.toLocaleString("he-IL")} קליקים` : r.title}</small>
          </div>
          <div className="kpi">
            <span>לידים שנכנסו למערכת</span>
            <b className="num">{t.leads}</b>
            <small>פייסבוק ספרו {t.metaLeads}</small>
          </div>
          <div className="kpi">
            <span>עלות לליד</span>
            <b className="num">{money(per(t.spend, t.leads), cur)}</b>
            <small>{t.lost ? `${t.lost} סומנו לא רלוונטיים` : "לפי הלידים שנכנסו"}</small>
          </div>
          <div className="kpi">
            <span>פגישות שנקבעו</span>
            <b className="num">{t.meetings}</b>
            <small>{t.leads ? `${pct(t.meetings, t.leads)} מהלידים` : "עוד אין לידים"}</small>
          </div>
          <div className="kpi">
            <span>עלות לפגישה</span>
            <b className="num">{money(per(t.spend, t.meetings), cur)}</b>
            <small>{t.held ? `${t.held} התקיימו` : "עוד אין פגישות שהתקיימו"}</small>
          </div>
          <div className="kpi">
            <span>עסקאות</span>
            <b className="num">{t.won}</b>
            <small>{t.won ? `${money(per(t.spend, t.won), cur)} לעסקה` : "עוד אין"}</small>
          </div>
        </div>

        <div className="grid-2 cp-grid">
          <div className="panel">
            <div className="panel-head">
              <h3>מליד לעסקה</h3>
              <span className="muted">הלידים של {r.title}</span>
            </div>
            <ol className="metro big" aria-label="מליד לעסקה">
              {funnel.map(([label, n], i) => (
                <li key={label}>
                  <b className="n num">{n}</b>
                  <span className="dot" />
                  <span className="lbl">{label}</span>
                  {i > 0 && <em className="rate">{pct(n, funnel[i - 1][1])}</em>}
                </li>
              ))}
            </ol>
          </div>
          <div className="panel">
            <div className="panel-head">
              <h3>הוצאה ולידים בכל יום</h3>
            </div>
            <DayBars days={days} currency={cur} />
          </div>
        </div>

        <div className="panel perf-table">
          <div className="panel-head">
            <h3>המודעות</h3>
            <span className="muted">{c.ads.length > 1 ? `${c.ads.length} מודעות` : c.ads.length ? "מודעה אחת" : "המודעות יופיעו אחרי העדכון הבא מפייסבוק"}</span>
          </div>
          {c.ads.length > 0 && (
            <ul className="cp-ads">
              {c.ads.map((a) => {
                const n = d.byAd.get(a.id) ?? ZERO;
                const ast = effectiveOf(a.effective ?? a.status);
                return (
                  <li key={a.id} className="cp-ad">
                    {a.thumb ? (
                      // a picture on Facebook's servers: Next's image optimizer is not used for it
                      <img className="cp-thumb" src={a.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" />
                    ) : (
                      <span className="cp-thumb cp-nothumb" aria-hidden="true">
                        <Icon name="mega" />
                      </span>
                    )}
                    <div className="cp-ad-body">
                      <div className="cp-ad-head">
                        <b>{a.title || a.name}</b>
                        <span className={"st-pill " + ast.c}>{ast.l}</span>
                      </div>
                      {a.body && <p className="cp-ad-text">{a.body}</p>}
                      <dl className="cp-ad-nums">
                        <div>
                          <dt>הוצאה</dt>
                          <dd className="num">{money(n.spend, cur)}</dd>
                        </div>
                        <div>
                          <dt>לידים</dt>
                          <dd className="num">{n.leads}</dd>
                        </div>
                        <div>
                          <dt>עלות לליד</dt>
                          <dd className="num">{money(per(n.spend, n.leads), cur)}</dd>
                        </div>
                        <div>
                          <dt>פגישות</dt>
                          <dd className="num">{n.meetings}</dd>
                        </div>
                      </dl>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="grid-2 cp-grid">
          <div className="panel">
            <div className="panel-head">
              <h3>הלידים האחרונים מהקמפיין</h3>
              {recent.length > 0 && <span className="muted">לחיצה פותחת את כרטיס הלקוח</span>}
            </div>
            {recent.length ? (
              <ul className="cp-leads">
                {recent.map((iq) => {
                  const s = isLeadStatus(iq.lead.status) ? ST[iq.lead.status] : { l: iq.lead.status, c: "s-new" };
                  return (
                    <li key={iq.id}>
                      <Link href={`/leads/${iq.lead.id}`}>
                        <b>{iq.lead.name}</b>
                        <small>
                          {fD(iq.createdAt)} {fT(iq.createdAt)}
                          {iq.lead.owner ? ` · ${iq.lead.owner.name}` : ""}
                          {iq.metaAdId && adName.get(iq.metaAdId) && c.ads.length > 1 ? ` · ${adName.get(iq.metaAdId)}` : ""}
                        </small>
                      </Link>
                      <span className={"st-pill " + s.c}>{s.l}</span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="empty">עוד לא נכנסו לידים מהקמפיין הזה.</p>
            )}
          </div>
          <div className="panel">
            <div className="panel-head">
              <h3>פרטי הקמפיין</h3>
            </div>
            <dl className="cp-kv">
              <dt>תקציב יומי</dt>
              <dd>{c.dailyBudget !== null ? money(c.dailyBudget, cur) : c.lifetimeBudget !== null ? `${money(c.lifetimeBudget, cur)} לכל התקופה` : "מוגדר בקבוצות המודעות"}</dd>
              {page && (
                <>
                  <dt>עמוד</dt>
                  <dd>
                    {page.name}
                    {!page.active && <small className="warn-text"> · לא מחובר לקליטת לידים</small>}
                  </dd>
                </>
              )}
              {form && (
                <>
                  <dt>טופס לידים</dt>
                  <dd>{form.name}</dd>
                </>
              )}
              {(c.startAt || c.endAt) && (
                <>
                  <dt>תאריכים</dt>
                  <dd>
                    {c.startAt ? `מ-${fD(c.startAt)}` : "מהפרסום"}
                    {c.endAt ? ` עד ${fD(c.endAt)}` : ", בלי תאריך סיום"}
                  </dd>
                </>
              )}
              <dt>נבנה</dt>
              <dd>{built ? `במערכת${builder ? `, על ידי ${builder.name}` : ""}${c.metaCreatedAt ? `, ${fD(c.metaCreatedAt)}` : ""}` : "במנהל המודעות של פייסבוק"}</dd>
              {c.publishedAt && (
                <>
                  <dt>פורסם</dt>
                  <dd>
                    {fD(c.publishedAt)} {fT(c.publishedAt)}
                    {publisher ? `, על ידי ${publisher.name}` : ""}
                  </dd>
                </>
              )}
              <dt>מספר בפייסבוק</dt>
              <dd>
                <span className="ltr">{c.id}</span>
              </dd>
            </dl>
          </div>
        </div>
      </div>
    </section>
  );
}
