import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Prisma } from "@/generated/prisma/client";
import { Icon } from "@/components/Icon";
import { ST, ST_ORDER } from "@/lib/crm/constants";
import { fD, fT } from "@/lib/crm/dates";
import { ACT, BC_ANY, BCR, MEETING, NEXT, TRIES, VIEWS, WHEN, YES_NO } from "@/lib/crm/leadViews";
import { leadScope } from "@/lib/crm/views";
import { prisma } from "@/lib/db";
import { getLists } from "@/lib/lists";
import { formatPhone } from "@/lib/phone";
import { can, requirePageUser, type CurrentUser } from "@/lib/session";
import { cleanAudience, cleanFill, countsOf, dailyLimit, emptyCounts, phoneState, planView, usedToday } from "@/lib/whatsapp/broadcast";
import { waConfig } from "@/lib/whatsapp/config";
import { getRules, hoursText, inHours, nextOpening } from "@/lib/whatsapp/rules";
import { parseButtons } from "@/lib/whatsapp/templates";
import { LiveRefresh } from "../../Chat";
import { BcStatus, fmt, pct, sameDay, whenText } from "../../ui";
import { Builder, type BTemplate, type BuilderOptions } from "./Builder";
import { FollowUp, ReportControls } from "./ReportTools";

type Params = Promise<{ id: string }>;
type SP = Promise<Record<string, string | undefined>>;

export async function generateMetadata({ params }: { params: Params }) {
  const { id } = await params;
  const b = await prisma.broadcast.findUnique({ where: { id }, select: { name: true, status: true } });
  return { title: !b ? "דיוור" : b.status === "DRAFT" ? "דיוור חדש" : b.name };
}

export default async function BroadcastPage({ params, searchParams }: { params: Params; searchParams: SP }) {
  const u = await requirePageUser();
  if (!can(u, "whatsapp.send")) redirect(can(u, "whatsapp.chat") ? "/whatsapp" : "/denied");
  const { id } = await params;
  const b = await prisma.broadcast.findUnique({ where: { id }, include: { template: true } });
  if (!b) notFound();
  if (b.status === "DRAFT") return <Draft u={u} b={b} />;
  return <Report u={u} b={b} sp={await searchParams} />;
}

type Full = Prisma.BroadcastGetPayload<{ include: { template: true } }>;

// ---------------------------------------------------------------- a draft: the builder

/** Filters from the clients list that the builder has no control for, in words. */
const EXTRA: [string, (v: string) => string | null][] = [
  ["view", (v) => (v !== "all" && VIEWS[v] ? `תצוגה: ${VIEWS[v].label}` : null)],
  ["q", (v) => `חיפוש: ${v}`],
  ["next", (v) => (NEXT[v] ? `מתי לחזור: ${NEXT[v]}` : null)],
  ["meeting", (v) => (MEETING[v] ? `פגישות: ${MEETING[v]}` : null)],
  ["tries", (v) => (TRIES[v] ? `שיחות בלי מענה: ${TRIES[v]}` : null)],
  ["reason", (v) => `סיבה ל״לא רלוונטי״: ${v}`],
  ["campaign", (v) => `קמפיין: ${v}`],
  ["consent", (v) => (YES_NO[v] ? `אישור דיוור: ${YES_NO[v]}` : null)],
  ["email", (v) => (v === "yes" ? "יש אימייל" : v === "no" ? "אין אימייל" : null)],
];

async function Draft({ u, b }: { u: CurrentUser; b: Full }) {
  const audience = cleanAudience(b.audience);
  const scope = leadScope(u);
  const firstIds = audience.mode === "ids" ? audience.ids.slice(0, 200) : [];
  const [plan, templates, pending, projects, users, stored, lists, earlier, rules, named] = await Promise.all([
    planView(u, b.id),
    prisma.waTemplate.findMany({ where: { OR: [{ status: "APPROVED" }, ...(b.templateId ? [{ id: b.templateId }] : [])] }, orderBy: { updatedAt: "desc" } }),
    prisma.waTemplate.count({ where: { status: { in: ["PENDING", "IN_APPEAL"] } } }),
    prisma.project.findMany({ where: { OR: [{ active: true }, { leads: { some: scope } }] }, orderBy: [{ active: "desc" }, { sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, active: true } }),
    prisma.user.findMany({ where: { OR: [{ active: true, deletedAt: null }, { ownedLeads: { some: scope } }] }, orderBy: { name: "asc" }, select: { id: true, name: true, active: true, deletedAt: true } }),
    prisma.lead.groupBy({ by: ["source"], where: scope }),
    getLists(),
    prisma.broadcast.findMany({ where: { status: { not: "DRAFT" }, id: { not: b.id } }, orderBy: { createdAt: "desc" }, take: 40, select: { id: true, name: true, startedAt: true, confirmedAt: true, createdAt: true } }),
    getRules(),
    firstIds.length ? prisma.lead.findMany({ where: { AND: [{ id: { in: firstIds } }, scope] }, select: { id: true, name: true, phone: true } }) : [],
  ]);
  const filter = audience.mode === "filter" ? audience.filter : {};
  const others = stored.map((x) => x.source).filter((x) => !lists.sources.includes(x));
  const sources = [...new Set([...lists.sources, ...others.sort((x, y) => x.localeCompare(y, "he"))])];
  const options: BuilderOptions = {
    projects: [["none", "בלי פרויקט"], ...projects.map((p): [string, string] => [p.id, p.name + (p.active ? "" : " (לא פעיל)")])],
    sources: sources.map((x): [string, string] => [x, x]),
    statuses: ST_ORDER.map((x): [string, string] => [x, ST[x].l]),
    owners: can(u, "leads.assign") ? [["none", "לא שויכו"], ...users.map((p): [string, string] => [p.id, p.name + (p.active && !p.deletedAt ? "" : " (לא פעיל)")])] : null,
    when: Object.entries(WHEN),
    act: Object.entries(ACT),
    bc: [...Object.entries(BC_ANY), ...earlier.map((x): [string, string] => [x.id, `${x.name} (${fD(x.startedAt ?? x.confirmedAt ?? x.createdAt)})`])],
    bcr: Object.entries(BCR),
    extras: EXTRA.map(([k, say]) => (filter[k] ? say(filter[k]) : null)).filter((x): x is string => !!x),
    extraKeys: EXTRA.map(([k]) => k),
  };
  const list: BTemplate[] = templates.map((t) => ({ id: t.id, title: t.title, category: t.category, status: t.status, body: t.body, headerKind: t.headerKind, header: t.header, footer: t.footer, buttons: parseButtons(t.buttons) }));
  return (
    <Builder
      draft={{
        id: b.id,
        name: b.name,
        mode: audience.mode,
        filter,
        ids: audience.mode === "ids" ? audience.ids : [],
        names: Object.fromEntries(named.map((l) => [l.id, { name: l.name, phone: formatPhone(l.phone) }])),
        skipRecent: b.skipRecent,
        templateId: b.templateId,
        fill: cleanFill(b.fill),
        sendAt: b.sendAt?.toISOString() ?? null,
      }}
      plan={plan}
      templates={list}
      pending={pending}
      options={options}
      hours={hoursText(rules)}
      gapDays={rules.gapDays}
      myPhone={u.phone ? formatPhone(u.phone) : ""}
      canTemplates={can(u, "whatsapp.templates")}
      connected={!!waConfig()}
    />
  );
}

// ---------------------------------------------------------------- confirmed: the report

/** The tabs over the recipients, each a condition on them. "unread" also means sent and not yet delivered. */
const SEGS: Record<string, { label: string; where: Prisma.BroadcastRecipientWhereInput; bcr?: string }> = {
  replied: { label: "השיבו", where: { repliedAt: { not: null } }, bcr: "replied" },
  read: { label: "קראו", where: { OR: [{ status: "READ" }, { repliedAt: { not: null } }] }, bcr: "read" },
  unread: { label: "לא קראו", where: { status: { in: ["SENT", "DELIVERED"] }, repliedAt: null }, bcr: "unread" },
  failed: { label: "לא נמסרו", where: { status: "FAILED" }, bcr: "failed" },
  optout: { label: "ביקשו הסרה", where: { optedOutAt: { not: null } }, bcr: "optout" },
  skipped: { label: "לא נשלחו", where: { status: "SKIPPED" } },
  queued: { label: "בתור", where: { status: { in: ["QUEUED", "SENDING"] } } },
};
/** What failed and can be sent again: anything but a number that is not on WhatsApp (as the follow-up copies it). */
const RETRY: Prisma.BroadcastRecipientWhereInput = { status: "FAILED", errorCode: { not: 131026 } };

function What({ r }: { r: { status: string; repliedAt: Date | null; optedOutAt: Date | null; error: string | null; nextTryAt: Date | null } }) {
  if (r.optedOutAt) return <span className="wa-st bad">הסרה מדיוורים</span>;
  if (r.repliedAt) return <span className="wa-st ok">יש תשובה</span>;
  switch (r.status) {
    case "QUEUED":
    case "SENDING":
      return (
        <>
          <span className="wa-st wait">
            <Icon name="clock" />
            בתור
          </span>
          {r.nextTryAt && <small>ניסיון נוסף ב-{fT(r.nextTryAt)}</small>}
        </>
      );
    case "SENT":
      return (
        <span className="wa-st">
          <Icon name="check" />
          נשלח
        </span>
      );
    case "DELIVERED":
      return (
        <span className="wa-st">
          <Icon name="checks" />
          נמסר
        </span>
      );
    case "READ":
      return (
        <span className="wa-st live">
          <Icon name="checks" />
          נקרא
        </span>
      );
    case "FAILED":
      return (
        <>
          <span className="wa-st bad">לא נמסר</span>
          {r.error && <small>{r.error}</small>}
        </>
      );
  }
  return (
    <>
      <span className="wa-st">לא נשלח</span>
      {r.error && <small>{r.error}</small>}
    </>
  );
}

async function Report({ u, b, sp }: { u: CurrentUser; b: Full; sp: Record<string, string | undefined> }) {
  const now = new Date();
  const seg = sp.r && SEGS[sp.r] ? sp.r : "";
  const q = (sp.q ?? "").trim().slice(0, 60);
  const limit = Math.min(2000, Math.max(100, Number(sp.limit) || 100));
  const digits = q.replace(/\D/g, "").replace(/^0/, "");
  const where: Prisma.BroadcastRecipientWhereInput = {
    broadcastId: b.id,
    ...(seg ? SEGS[seg].where : {}),
    ...(q ? { lead: { OR: [{ name: { contains: q, mode: "insensitive" } }, ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : [])] } } : {}),
  };
  const [counts, rows, shown, unread, retry, reasons, clicks, confirmer, rules, phone, used] = await Promise.all([
    countsOf([b.id]),
    prisma.broadcastRecipient.findMany({
      where,
      orderBy: [{ repliedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
      take: limit,
      include: { lead: { select: { id: true, name: true, owner: { select: { name: true } } } } },
    }),
    prisma.broadcastRecipient.count({ where }),
    prisma.broadcastRecipient.count({ where: { broadcastId: b.id, ...SEGS.unread.where } }),
    prisma.broadcastRecipient.count({ where: { broadcastId: b.id, ...RETRY } }),
    prisma.broadcastRecipient.groupBy({ by: ["status", "error"], where: { broadcastId: b.id, status: { in: ["FAILED", "SKIPPED"] } }, _count: { _all: true } }),
    prisma.$queryRaw<{ text: string | null; n: bigint }[]>`
      SELECT m.text, COUNT(DISTINCT m."chatId")::bigint AS n FROM "WaMessage" m
      JOIN "BroadcastRecipient" r ON r."waId" = m."replyTo"
      WHERE r."broadcastId" = ${b.id} AND m.direction = 'in' AND m.kind IN ('button', 'interactive')
      GROUP BY m.text`,
    b.confirmedById ? prisma.user.findUnique({ where: { id: b.confirmedById }, select: { name: true } }) : null,
    getRules(),
    phoneState(),
    usedToday(now),
  ]);
  const c = counts.get(b.id) ?? emptyCounts();
  // each answer of the rows on screen: the client's message at the moment the answer was recorded
  const answered = rows.filter((r) => r.repliedAt);
  const answers = answered.length
    ? await prisma.waMessage.findMany({
        where: { direction: "in", createdAt: { in: answered.map((r) => r.repliedAt as Date) }, chat: { leadId: { in: answered.map((r) => r.leadId) } } },
        select: { text: true, kind: true, createdAt: true, chat: { select: { leadId: true } } },
      })
    : [];
  const answerOf = new Map(answers.map((m) => [`${m.chat.leadId}:${m.createdAt.getTime()}`, m]));

  const live = ["SCHEDULED", "SENDING"].includes(b.status);
  const open = inHours(rules, now);
  const full = used >= dailyLimit(phone);
  const buttons = b.template ? parseButtons(b.template.buttons) : [];
  const quick = [...buttons.filter((x) => x.kind === "reply"), ...buttons.filter((x) => x.kind === "optout")];
  const clickOf = new Map(clicks.map((x) => [x.text ?? "", Number(x.n)]));
  const clicked = quick.reduce((n, x) => n + (clickOf.get(x.text) ?? 0), 0);
  const most = Math.max(1, ...quick.map((x) => clickOf.get(x.text) ?? 0));
  const failedWhy = reasons.filter((r) => r.status === "FAILED").sort((x, y) => y._count._all - x._count._all);
  const skippedWhy = reasons.filter((r) => r.status === "SKIPPED").sort((x, y) => y._count._all - x._count._all);
  const segCount: Record<string, number> = { replied: c.replied, read: c.read, unread, failed: c.failed, optout: c.optedOut, skipped: c.skipped, queued: c.queued };
  const href = (extra: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries({ r: seg || undefined, q: q || undefined, ...extra }).filter(([, v]) => v) as [string, string][]);
    const s = p.toString();
    return `/whatsapp/broadcasts/${b.id}${s ? `?${s}` : ""}`;
  };
  const leadsHref = `/leads?${new URLSearchParams({ bc: b.id, ...(seg && SEGS[seg].bcr ? { bcr: SEGS[seg].bcr } : {}) })}`;

  let when = "";
  if (b.status === "SCHEDULED") when = b.sendAt && b.sendAt > now ? `יתחיל לצאת ${whenText(nextOpening(rules, b.sendAt), now)}` : "מתחיל לצאת";
  else if (b.startedAt && b.finishedAt && b.status === "DONE")
    when = sameDay(b.startedAt, b.finishedAt) ? `יצא ${whenText(b.startedAt, now).replace(/, \d\d:\d\d$/, "")}, בין ${fT(b.startedAt)} ל-${fT(b.finishedAt)}` : `יצא בין ${whenText(b.startedAt, now)} ל-${whenText(b.finishedAt, now)}`;
  else if (b.status === "SENDING" && b.startedAt) when = `התחיל לצאת ${whenText(b.startedAt, now)}${!open ? `. ימשיך ${whenText(nextOpening(rules, now), now)}` : full ? ". ממתין שהמכסה היומית תתפנה" : ""}`;
  else if (b.status === "CANCELED") when = `בוטל${b.finishedAt ? ` ${whenText(b.finishedAt, now)}` : ""}`;
  else if (b.status === "PAUSED") when = b.pausedWhy ?? "";

  return (
    <section className="wa-page">
      {live && <LiveRefresh />}
      <Link className="back" href="/whatsapp/broadcasts">
        <Icon name="back" />
        לכל הדיוורים
      </Link>
      <div className="page-head">
        <h1>{b.name}</h1>
        <div className="head-actions">
          <Link className="btn" href={leadsHref}>
            <Icon name="users" />
            פתיחה ברשימת הלקוחות
          </Link>
          {can(u, "leads.export") && (
            <a className="btn" href={`/api/export/broadcast/${b.id}`}>
              <Icon name="upload" />
              ייצוא לאקסל
            </a>
          )}
          <FollowUp id={b.id} unread={unread} failed={retry} />
        </div>
      </div>
      <p className="rep-meta">
        <BcStatus status={b.status} live={b.status === "SENDING" ? open && !full : undefined} />
        {when && <span>{when}</span>}
        {b.template && <span>תבנית: {b.template.title}</span>}
        {confirmer && <span>אישר: {confirmer.name}</span>}
      </p>
      {["SCHEDULED", "SENDING", "PAUSED"].includes(b.status) && (
        <div className="rep-ctl">
          <ReportControls id={b.id} status={b.status} />
        </div>
      )}
      <div className="kpis">
        <div className="kpi">
          <span>נשלחו</span>
          <b>{fmt(c.sent)}</b>
          {c.queued > 0 && <small>עוד {fmt(c.queued)} בתור</small>}
        </div>
        <div className="kpi">
          <span>נמסרו</span>
          <b>{fmt(c.delivered)}</b>
          {c.sent > 0 && <small>{pct(c.delivered, c.sent)}</small>}
        </div>
        <div className="kpi">
          <span>נקראו</span>
          <b>{fmt(c.read)}</b>
          {c.delivered > 0 && <small>{pct(c.read, c.delivered)} מאלה שקיבלו</small>}
        </div>
        <div className="kpi good">
          <span>השיבו</span>
          <b>{fmt(c.replied)}</b>
          {c.delivered > 0 && <small>{pct(c.replied, c.delivered)} מאלה שקיבלו</small>}
        </div>
        <div className="kpi">
          <span>ביקשו הסרה</span>
          <b>{fmt(c.optedOut)}</b>
        </div>
        <div className={"kpi" + (c.failed ? " bad" : "")}>
          <span>לא נמסרו</span>
          <b>{fmt(c.failed)}</b>
        </div>
        {c.skipped > 0 && (
          <div className="kpi">
            <span>לא נשלחו</span>
            <b>{fmt(c.skipped)}</b>
          </div>
        )}
      </div>
      {(quick.length > 0 || failedWhy.length > 0 || skippedWhy.length > 0) && (
        <div className={quick.length && (failedWhy.length || skippedWhy.length) ? "grid-2 rep-grid" : "rep-grid"}>
          {quick.length > 0 && (
            <div className="panel">
              <h2 className="h-sm">לחיצות על הכפתורים</h2>
              <div className="srows rep-bars">
                {quick.map((x) => {
                  const n = clickOf.get(x.text) ?? 0;
                  return (
                    <div className="srow" key={x.text}>
                      <span className="srow-name">{x.text}</span>
                      <div className="sbar">{n > 0 && <i style={{ width: `${Math.round((n / most) * 100)}%`, ["--c" as string]: x.kind === "optout" ? "var(--c2)" : "var(--c3)" }} />}</div>
                      <span className="srow-n">
                        <b>{fmt(n)}</b> {n === 1 ? "לקוח" : "לקוחות"}
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="muted bc-small">
                {c.replied > clicked ? `עוד ${c.replied - clicked === 1 ? "לקוח אחד כתב" : `${fmt(c.replied - clicked)} לקוחות כתבו`} תשובה משלהם. ` : ""}
                כל התשובות נמצאות במסך השיחות ובכרטיסי הלקוחות.
              </p>
            </div>
          )}
          {(failedWhy.length > 0 || skippedWhy.length > 0) && (
            <div className="panel">
              {failedWhy.length > 0 && (
                <>
                  <h2 className="h-sm">{c.failed === 1 ? "למה הודעה אחת לא נמסרה" : `למה ${fmt(c.failed)} הודעות לא נמסרו`}</h2>
                  <ul className="rep-why">
                    {failedWhy.map((r) => (
                      <li key={r.error ?? ""}>
                        <b>{fmt(r._count._all)}</b>
                        {r.error ?? "סיבה לא ידועה"}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {skippedWhy.length > 0 && (
                <>
                  <h3 className="h-sm">{c.skipped === 1 ? "הודעה אחת לא נשלחה" : `${fmt(c.skipped)} הודעות לא נשלחו`}</h3>
                  <ul className="rep-why">
                    {skippedWhy.map((r) => (
                      <li key={r.error ?? ""}>
                        <b>{fmt(r._count._all)}</b>
                        {r.error ?? "סיבה לא ידועה"}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <p className="muted bc-small">מי שלא קיבל את ההודעה לא נחשב ״קיבל דיוור״, ואפשר לכלול אותו בדיוור הבא.</p>
            </div>
          )}
        </div>
      )}
      <div className="panel flush rep-table">
        <div className="rep-tools">
          <nav className="seg" aria-label="סינון הנמענים">
            <Link className={seg ? "" : "on"} href={href({ r: undefined })}>
              הכול <span className="n">{fmt(c.total)}</span>
            </Link>
            {Object.entries(SEGS)
              .filter(([k]) => segCount[k] > 0 || k === seg || ["replied", "read", "unread", "failed"].includes(k))
              .map(([k, s]) => (
                <Link key={k} className={seg === k ? "on" : ""} href={href({ r: k })}>
                  {s.label} <span className="n">{fmt(segCount[k] ?? 0)}</span>
                </Link>
              ))}
          </nav>
          <form action={`/whatsapp/broadcasts/${b.id}`}>
            {seg && <input type="hidden" name="r" value={seg} />}
            <label className="vsearch">
              <Icon name="search" />
              <span className="sr">חיפוש</span>
              <input type="search" name="q" defaultValue={q} placeholder="חיפוש לפי שם או טלפון" />
            </label>
          </form>
        </div>
        {rows.length ? (
          <div className="rep-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>לקוח</th>
                  <th>טלפון</th>
                  <th>מה קרה</th>
                  <th>תשובה</th>
                  <th>מנהל לקוח</th>
                  <th>
                    <span className="sr">פעולות</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const a = r.repliedAt ? answerOf.get(`${r.leadId}:${r.repliedAt.getTime()}`) : null;
                  return (
                    <tr key={r.id}>
                      <td>
                        <Link className="bc-name" href={`/leads/${r.leadId}`}>
                          {r.lead.name}
                        </Link>
                      </td>
                      <td>
                        <span className="ltr">{formatPhone(r.phone)}</span>
                      </td>
                      <td>
                        <What r={r} />
                      </td>
                      <td className="reply-txt">
                        {r.repliedAt ? (
                          <>
                            {a?.text ? `״${a.text.length > 60 ? a.text.slice(0, 60) + "…" : a.text}״` : "תשובה"}
                            <small>{whenText(r.repliedAt, now)}</small>
                          </>
                        ) : (
                          <span className="wa-dim">—</span>
                        )}
                      </td>
                      <td>{r.lead.owner?.name ?? <span className="wa-dim">לא שויך</span>}</td>
                      <td>
                        {(r.repliedAt || r.optedOutAt) && can(u, "whatsapp.chat") && (
                          <Link className="btn sm" href={`/whatsapp?lead=${r.leadId}`}>
                            <Icon name="wa" />
                            לשיחה
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty rep-more">{q ? "אין נמענים שמתאימים לחיפוש" : "אין נמענים בקבוצה הזו"}</p>
        )}
        {shown > rows.length && (
          <div className="rep-more">
            <Link className="btn sm" href={href({ limit: String(limit + 100) })} scroll={false}>
              הצגת עוד {fmt(Math.min(100, shown - rows.length))} מתוך {fmt(shown - rows.length)}
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}
