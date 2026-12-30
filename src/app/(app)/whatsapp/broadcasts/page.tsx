import Link from "next/link";
import { redirect } from "next/navigation";
import { Icon } from "@/components/Icon";
import { fD } from "@/lib/crm/dates";
import { prisma } from "@/lib/db";
import { can, requirePageUser } from "@/lib/session";
import { countsOf, dailyLimit, emptyCounts, phoneState, usedToday } from "@/lib/whatsapp/broadcast";
import { BRAKE, guardState } from "@/lib/whatsapp/guard";
import { getRules, hoursText, inHours, nextOpening } from "@/lib/whatsapp/rules";
import { NewBroadcastButton } from "../NewBroadcastButton";
import { WaHead } from "../WaHead";
import { BcStatus, CatChip, fmt, pct, whenText } from "../ui";

export const metadata = { title: "דיוורים בוואטסאפ" };

const QUALITY: Record<string, [string, string]> = { GREEN: ["גבוהה", "ok"], YELLOW: ["בינונית", "wait"], RED: ["נמוכה", "bad"] };

export default async function BroadcastsPage() {
  const u = await requirePageUser();
  if (!can(u, "whatsapp.send")) redirect(can(u, "whatsapp.chat") ? "/whatsapp" : "/denied");
  const now = new Date();
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  const [guard, list, phone, used, rules, monthRows, optOuts] = await Promise.all([
    guardState(),
    prisma.broadcast.findMany({ orderBy: { createdAt: "desc" }, take: 100, include: { template: { select: { title: true, category: true, status: true } } } }),
    phoneState(),
    usedToday(now),
    getRules(),
    prisma.$queryRaw<{ sent: bigint; delivered: bigint; read: bigint; replied: bigint }[]>`
      SELECT COUNT(*)::bigint AS sent,
        COUNT(*) FILTER (WHERE status IN ('DELIVERED','READ') OR "repliedAt" IS NOT NULL)::bigint AS delivered,
        COUNT(*) FILTER (WHERE status = 'READ' OR "repliedAt" IS NOT NULL)::bigint AS read,
        COUNT(*) FILTER (WHERE "repliedAt" IS NOT NULL)::bigint AS replied
      FROM "BroadcastRecipient" WHERE "sentAt" >= ${month}`,
    prisma.lead.count({ where: { optOutAt: { gte: month } } }),
  ]);
  const counts = await countsOf(list.filter((b) => b.status !== "DRAFT").map((b) => b.id));
  const people = new Map(
    (await prisma.user.findMany({ where: { id: { in: [...new Set(list.map((b) => b.createdById))] } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]),
  );
  const limit = dailyLimit(phone);
  const m = { sent: Number(monthRows[0]?.sent ?? 0), delivered: Number(monthRows[0]?.delivered ?? 0), read: Number(monthRows[0]?.read ?? 0), replied: Number(monthRows[0]?.replied ?? 0) };
  const quality = QUALITY[phone.quality_rating ?? ""];
  const open = inHours(rules, now);
  const full = used >= limit;

  return (
    <section className="wa-page">
      <WaHead u={u} tab="bc" actions={<NewBroadcastButton primary />} />
      <div className="wa-limit">
        <div className="meter">
          <p>
            <span>נשלחו ב-24 השעות האחרונות</span>
            <span>
              <b>{fmt(used)}</b> מתוך <b>{fmt(limit)}</b> לקוחות
            </span>
          </p>
          <div className="prog" role="img" aria-label={`נוצלו ${pct(used, limit) || "0%"} מהמכסה היומית`}>
            <i style={{ width: `${Math.min(100, Math.round((used / limit) * 100))}%` }} />
          </div>
        </div>
        {quality && (
          <span className="wa-q">
            איכות המספר העסקי <span className={`wa-st ${quality[1]}`}>{quality[0]}</span>
          </span>
        )}
        <span className="wa-q">
          <Icon name="clock" />
          דיוורים יוצאים {hoursText(rules)}
        </span>
      </div>
      <details className={"panel wa-guard" + (phone.quality_rating === "RED" ? " red" : phone.quality_rating === "YELLOW" ? " yellow" : "")} open={phone.quality_rating === "RED" || phone.quality_rating === "YELLOW" || undefined}>
        <summary>
          <Icon name="lock" />
          <b>שומר המספר פעיל</b>
          <span className="muted">
            {phone.quality_rating === "RED"
              ? "האיכות נמוכה: הדיוורים עצורים עד שהיא תשתפר"
              : phone.quality_rating === "YELLOW"
                ? "האיכות בינונית: כדאי לשלוח פחות דיוורים כמה ימים"
                : "שומר על המספר מחסימה, בלי שצריך לעשות כלום"}
          </span>
        </summary>
        {guard.lastWhy && guard.lastAt && (
          <p className="wa-guard-last">
            <Icon name="alert" />
            <span>
              <b>{fD(new Date(guard.lastAt))}:</b> {guard.lastWhy}
            </span>
          </p>
        )}
        <ul>
          <li>אם Meta מורידה את איכות המספר (לצהוב או לאדום) או מסמנת אותו באזהרה, כל הדיוורים נעצרים מיד. באדום אי אפשר להמשיך עד שהאיכות משתפרת.</li>
          <li>
            דיוור שבו יותר מ-{Math.round(BRAKE.optOut * 100)}% ביקשו הסרה, או ש-Meta לא העבירה יותר מ-{Math.round(BRAKE.pushback * 100)}% ממנו כי הלקוחות לא מעוניינים, נעצר אחרי {BRAKE.minSent} הודעות. אפשר להמשיך אותו ביד אחרי שבודקים.
          </li>
          <li>דיוור שיווקי נשלח רק ללקוחות שלא ביקשו הסרה, ובדרך כלל לא יותר מפעם בשבוע לאותו לקוח.</li>
          <li>השליחה רק בשעות השליחה, ולא יותר מהמכסה היומית ש-Meta נותנת.</li>
        </ul>
        <p className="muted">טיפים: לשלוח רק ללקוחות שהתעניינו אצלנו, לכתוב קצר ואישי, לשים כפתור הסרה, ולא לשלוח לאותו לקוח יותר מדי.</p>
      </details>
      {list.length > 0 && (
        <div className="kpis">
          <div className="kpi">
            <span>נשלחו החודש</span>
            <b>{fmt(m.sent)}</b>
          </div>
          <div className="kpi">
            <span>נקראו</span>
            <b>{pct(m.read, m.delivered) || "—"}</b>
          </div>
          <div className="kpi">
            <span>השיבו</span>
            <b>{pct(m.replied, m.delivered) || "—"}</b>
          </div>
          <div className="kpi">
            <span>ביקשו הסרה החודש</span>
            <b>{fmt(optOuts)}</b>
          </div>
        </div>
      )}
      {!list.length ? (
        <div className="panel wa-none">
          <Icon name="mega" />
          <h2>עוד לא נשלחו דיוורים</h2>
          <p className="muted">דיוור שולח תבנית מאושרת להרבה לקוחות יחד: לפי סינון (פרויקט, מקור הגעה, סטטוס, תאריך) או לקוחות שבוחרים בעצמך. אפשר לתזמן אותו, ואחר כך לראות מי קיבל, מי קרא ומי השיב.</p>
          <NewBroadcastButton primary label="יצירת הדיוור הראשון" />
        </div>
      ) : (
        <div className="panel flush">
          <table className="data bc-table">
            <thead>
              <tr>
                <th>דיוור</th>
                <th>תבנית</th>
                <th className="num">נמענים</th>
                <th className="num">נמסרו</th>
                <th className="num">נקראו</th>
                <th className="num">השיבו</th>
                <th className="num">לא נמסרו</th>
                <th>מצב</th>
              </tr>
            </thead>
            <tbody>
              {list.map((b) => {
                const c = counts.get(b.id) ?? emptyCounts();
                const draft = b.status === "DRAFT";
                const sending = b.status === "SENDING";
                const by = people.get(b.createdById) ?? "";
                const at = b.startedAt ?? b.confirmedAt;
                const when = at ? whenText(at, now) : `נוצר ${fD(b.createdAt)}`;
                let note = "";
                if (draft) note = !b.template ? "עוד לא נבחרה תבנית" : b.template.status !== "APPROVED" ? "התבנית לא מאושרת כרגע ב-Meta" : "";
                else if (b.status === "SCHEDULED" && b.sendAt) note = whenText(b.sendAt > now ? b.sendAt : now, now);
                else if (sending && !open) note = `ימשיך ${whenText(nextOpening(rules, now), now)}`;
                else if (sending && full) note = "ממתין שהמכסה היומית תתפנה";
                else if (b.status === "PAUSED") note = [b.pausedWhy, c.queued ? `${fmt(c.queued)} עוד לא נשלחו` : ""].filter(Boolean).join(". ");
                const dash = <span className="wa-dim">—</span>;
                return (
                  <tr key={b.id}>
                    <td>
                      <Link className="bc-name" href={`/whatsapp/broadcasts/${b.id}`}>
                        {b.name}
                      </Link>
                      <small>
                        {by}
                        {by ? " · " : ""}
                        {when}
                      </small>
                      {sending && c.total > 0 && (
                        <div className="bc-prog">
                          <div className="prog">
                            <i style={{ width: `${Math.round(((c.total - c.queued) / c.total) * 100)}%` }} />
                          </div>
                          נשלחו {fmt(c.total - c.queued)} מתוך {fmt(c.total)}
                        </div>
                      )}
                    </td>
                    <td>
                      {b.template?.title ?? dash}
                      {b.template && (
                        <small>
                          <CatChip category={b.template.category} />
                        </small>
                      )}
                    </td>
                    <td className="num">{draft ? dash : fmt(c.total)}</td>
                    <td className="num">
                      {c.sent ? (
                        <>
                          {fmt(c.delivered)}
                          <span className="wa-pct">{pct(c.delivered, c.sent)}</span>
                        </>
                      ) : (
                        dash
                      )}
                    </td>
                    <td className="num">
                      {c.delivered ? (
                        <>
                          {fmt(c.read)}
                          <span className="wa-pct">{pct(c.read, c.delivered)}</span>
                        </>
                      ) : (
                        dash
                      )}
                    </td>
                    <td className="num">
                      {c.delivered ? (
                        <>
                          {fmt(c.replied)}
                          <span className="wa-pct">{pct(c.replied, c.delivered)}</span>
                        </>
                      ) : (
                        dash
                      )}
                    </td>
                    <td className="num">{c.sent || c.failed ? fmt(c.failed) : dash}</td>
                    <td>
                      <BcStatus status={b.status} live={sending ? open && !full : undefined} />
                      {note && <small>{note}</small>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
