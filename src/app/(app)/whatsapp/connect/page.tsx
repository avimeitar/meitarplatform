import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { Icon } from "@/components/Icon";
import { relTime } from "@/lib/crm/dates";
import { prisma } from "@/lib/db";
import { rolePermissions, type Permission } from "@/lib/permissions";
import { can, requirePageUser } from "@/lib/session";
import { defaultLeadOwner } from "@/lib/settings";
import { dailyLimit, phoneState, refreshPhone } from "@/lib/whatsapp/broadcast";
import { sameHook, waConfig, waMissing, waVerifyToken, waWebhookUrl } from "@/lib/whatsapp/config";
import { ACCOUNT_KEY, BAD_SIG_KEY, HOOK_KEY, HOOK_LOG_KEY, type DeliveryNote } from "@/lib/whatsapp/inbound";
import { GAP_DAYS, getRules, OPT_OUT_WORDS } from "@/lib/whatsapp/rules";
import { WaHead } from "../WaHead";
import { fmt } from "../ui";
import { ConnButtons, FakeIncoming, RulesForm, SetupValues } from "./ConnTools";
import { AutoLeads } from "./AutoLeads";
import { DeleteAllUnassigned, UnknownMode } from "./Unknown";
import { autoMadeLeads, unknownMode } from "@/lib/whatsapp/unassigned";
import { formatPhone } from "@/lib/phone";
import { fD, fT } from "@/lib/crm/dates";

export const metadata = { title: "הגדרות וואטסאפ" };

/** Meta's names for the parts of a delivery, in words. */
const FIELD: Record<string, string> = {
  message_template_status_update: "תשובה על תבנית",
  template_category_update: "סיווג תבנית",
  message_template_quality_update: "איכות תבנית",
  phone_number_quality_update: "איכות המספר",
  phone_number_name_update: "שם התצוגה",
  account_update: "עדכון חשבון",
  account_alerts: "התראת חשבון",
  account_review_update: "בדיקת חשבון",
  history: "היסטוריית שיחות",
  smb_app_state_sync: "אנשי קשר מהאפליקציה",
  calls: "שיחות קוליות",
  security: "אבטחה",
};

/** One delivery from Meta, in a line: what it held and what became of it. */
function noteText(n: DeliveryNote): string {
  const parts = [
    n.messages ? (n.messages === 1 ? "הודעה מלקוח" : `${n.messages} הודעות מלקוחות`) : "",
    n.echoes ? (n.echoes === 1 ? "הודעה שנשלחה מהאפליקציה בטלפון" : `${n.echoes} הודעות שנשלחו מהאפליקציה בטלפון`) : "",
    n.statuses ? (n.statuses === 1 ? "עדכון מסירה" : `${n.statuses} עדכוני מסירה`) : "",
    ...n.fields.filter((f) => f !== "messages" && f !== "smb_message_echoes").map((f) => FIELD[f] ?? f),
  ].filter(Boolean);
  return parts.join(" · ");
}

const QUALITY: Record<string, [string, string]> = { GREEN: ["גבוהה", "ok"], YELLOW: ["בינונית", "wait"], RED: ["נמוכה", "bad"] };
const WHO: [Permission, string][] = [
  ["whatsapp.chat", "לקרוא ולענות בשיחות"],
  ["whatsapp.unassigned", "לראות שיחות ממספרים שאינם לקוחות"],
  ["whatsapp.add_lead", "להוסיף שיחה כזו כליד"],
  ["whatsapp.send", "לשלוח דיוורים לכמה לקוחות יחד"],
  ["whatsapp.templates", "לערוך תבניות"],
];

/** The business number: is it connected and healthy, the rules for broadcasts, who may do what, and the setup with Meta. */
export default async function WhatsAppConnectPage() {
  const u = await requirePageUser();
  const settings = can(u, "settings.manage");
  if (!can(u, "whatsapp.chat") && !can(u, "whatsapp.send") && !can(u, "whatsapp.templates") && !settings) redirect("/denied");
  const cfg = waConfig();
  const stored = await phoneState();
  // the first time the number is connected, ask Meta about it at once; after that, "בדיקת החיבור" asks again
  const phone = cfg && !stored.at ? await refreshPhone(cfg) : stored;
  const [hook, rules, roles, tpl, ownerId, logRow, accountRow, lastIn, badRow, autoLeads, mode, savedUnknown] = await Promise.all([
    prisma.setting.findUnique({ where: { key: HOOK_KEY } }),
    getRules(),
    prisma.role.findMany({ orderBy: { name: "asc" }, select: { name: true, locked: true, permissions: true, key: true } }),
    prisma.waTemplate.groupBy({ by: ["status"], _count: { _all: true } }),
    defaultLeadOwner(),
    prisma.setting.findUnique({ where: { key: HOOK_LOG_KEY } }),
    prisma.setting.findUnique({ where: { key: ACCOUNT_KEY } }),
    prisma.waMessage.findFirst({ where: { direction: "in" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    prisma.setting.findUnique({ where: { key: BAD_SIG_KEY } }),
    can(u, "leads.delete") ? autoMadeLeads() : [],
    unknownMode(),
    prisma.waChat.count({ where: { leadId: null, messages: { some: {} } } }),
  ]);
  // deliveries turned away for a signature that didn't match, in the last week
  const bad = badRow?.value as { count?: number; at?: string } | undefined;
  const badSig = bad?.at && Date.now() - new Date(bad.at).getTime() < 7 * 86400_000 ? { count: bad.count ?? 0, at: new Date(bad.at) } : null;
  const log = (Array.isArray(logRow?.value) ? (logRow.value as DeliveryNote[]) : []).slice(0, 15);
  const account = (accountRow?.value ?? null) as { event?: string | null; reason?: string | null; at?: string } | null;
  // Meta took the number out of the system (the app on the phone was closed for about two weeks, say)
  const removed = account?.event === "PARTNER_REMOVED";
  const owner = ownerId ? await prisma.user.findUnique({ where: { id: ownerId }, select: { name: true } }) : null;
  const lastHook = typeof hook?.value === "string" ? new Date(hook.value) : null;
  const tplCount = (s: string) => tpl.find((t) => t.status === s)?._count._all ?? 0;
  const missing = waMissing();
  const quality = QUALITY[phone.quality_rating ?? ""];
  const live = !!cfg && !cfg.fake;
  const connected = !!cfg && !phone.error && !!phone.display_phone_number;
  const state: [string, string] = !cfg ? ["לא מחובר", "wait"] : cfg.fake ? ["מצב בדיקה", "wait"] : phone.error ? ["תקלה בחיבור", "bad"] : connected ? ["מחובר", "ok"] : ["עוד לא נבדק", "wait"];
  const holders = (p: Permission) => roles.filter((r) => rolePermissions(r).has(p)).map((r) => r.name);

  const steps: { done: boolean; title: string; note?: ReactNode }[] = [
    { done: live && connected, title: "חשבון WhatsApp Business בתוך ה-Business Manager של Meta" },
    { done: live && connected, title: "מספר טלפון עסקי שאומת ב-Meta", note: "מספר חדש, או מספר שממשיך לעבוד גם באפליקציית WhatsApp Business בטלפון (Coexistence)" },
    {
      done: live && !missing.length,
      title: "מפתח גישה קבוע ופרטי המספר, בשרת",
      note: missing.length && !cfg?.fake ? `חסרים ב-Railway: ${missing.join(", ")}` : "WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_BUSINESS_ACCOUNT_ID",
    },
    { done: live && !!cfg?.appSecret, title: "הסוד של האפליקציה ב-Meta, לאימות העדכונים", note: "WHATSAPP_APP_SECRET, או META_APP_SECRET של אפליקציית הלידים אם זו אותה אפליקציה" },
    {
      done: live && !!lastHook,
      title: "כתובת לקבלת הודעות ועדכונים מ-Meta",
      note: (
        <>
          <code>{waWebhookUrl()}</code>, עם הנושאים messages, message_template_status_update, template_category_update ו-phone_number_quality_update. במספר שעובד גם באפליקציה בטלפון, גם smb_message_echoes, כדי שהודעות שנשלחות מהטלפון יופיעו כאן
        </>
      ),
    },
  ];

  return (
    <section className="wa-page">
      <WaHead u={u} tab="conn" />
      <div className="wa-conn">
        <div className="panel">
          <div className="panel-head">
            <h2>המספר העסקי</h2>
            {state[1] === "ok" ? (
              <span className="wa-ok">
                <i />
                מחובר
              </span>
            ) : (
              <span className={`wa-st ${state[1]}`}>{state[0]}</span>
            )}
          </div>
          {cfg ? (
            <dl className="kv">
              <dt>מספר</dt>
              <dd>{phone.display_phone_number ? <span className="ltr">{phone.display_phone_number}</span> : <span className="muted">עוד לא ידוע</span>}</dd>
              <dt>השם שהלקוחות רואים</dt>
              <dd>
                {phone.verified_name ?? <span className="muted">עוד לא ידוע</span>}
                {phone.name_status && phone.name_status !== "APPROVED" && <small className="muted"> (השם עוד לא אושר ב-Meta)</small>}
              </dd>
              <dt>איכות המספר</dt>
              <dd>
                {quality ? <span className={`wa-st ${quality[1]}`}>{quality[0]}</span> : <span className="muted">עוד לא ידוע</span>}{" "}
                <small className="muted">לפי Meta, על סמך חסימות ודיווחים של לקוחות</small>
                {phone.qualityEvent === "FLAGGED" && <small className="err"> Meta סימנה ירידה באיכות. כדאי לשלוח פחות דיוורים עד שהיא תשתפר</small>}
              </dd>
              <dt>מכסה</dt>
              <dd>
                {fmt(dailyLimit(phone))} לקוחות שונים ב-24 שעות <small className="muted">גדלה מעצמה כשהאיכות טובה</small>
              </dd>
              <dt>תבניות</dt>
              <dd>
                <Link className="link" href="/whatsapp/templates">
                  {tplCount("APPROVED") === 1 ? "תבנית אחת מאושרת" : `${tplCount("APPROVED")} מאושרות`}
                  {tplCount("PENDING") > 0 && (tplCount("PENDING") === 1 ? " · אחת ממתינה לאישור" : ` · ${tplCount("PENDING")} ממתינות לאישור`)}
                </Link>
              </dd>
              <dt>עדכונים מ-Meta</dt>
              <dd>{lastHook ? `מגיעים · האחרון ${relTime(lastHook)}` : cfg.fake ? <span className="muted">במצב בדיקה אין עדכונים מ-Meta</span> : <span className="err">עוד לא הגיע אף עדכון</span>}</dd>
              {phone.route && (phone.route.url || phone.route.apps) && (
                <>
                  <dt>לאן Meta שולחת את ההודעות</dt>
                  <dd>
                    {phone.route.url ? (
                      sameHook(phone.route.url, waWebhookUrl()) ? (
                        "למערכת"
                      ) : (
                        <span className="err">
                          לכתובת אחרת{phone.route.level === "phone" ? " שהוגדרה למספר" : phone.route.level === "account" ? " שהוגדרה לחשבון" : ""}: <span className="ltr">{phone.route.url}</span>
                        </span>
                      )
                    ) : (
                      <span className="muted">Meta לא אמרה</span>
                    )}
                    {phone.route.apps && (
                      <small className="muted"> · {phone.route.apps.length ? `אפליקציות שמקבלות את העדכונים של החשבון: ${phone.route.apps.join(", ")}` : "אף אפליקציה לא רשומה לעדכונים של החשבון"}</small>
                    )}
                  </dd>
                </>
              )}
              <dt>הודעות מלקוחות</dt>
              <dd>{lastIn ? `מגיעות · האחרונה ${relTime(lastIn.createdAt)}` : <span className={lastHook ? "err" : "muted"}>עוד לא הגיעה אף הודעה מלקוח</span>}</dd>
              {phone.at && (
                <>
                  <dt>נבדק</dt>
                  <dd>{relTime(new Date(phone.at))}</dd>
                </>
              )}
            </dl>
          ) : (
            <p className="conn-p">
              המספר העסקי עוד לא מחובר. כדי לחבר אותו צריך להגדיר בשרת את הפרטים מ-Meta (השלבים בהמשך המסך). עד אז הסוכנים ממשיכים לשלוח מהוואטסאפ שלהם, כמו היום.
            </p>
          )}
          {removed && (
            <p className="warn-line bc-small">
              <Icon name="alert" />
              <span>
                Meta ניתקה את המספר מהמערכת{account?.reason === "PRIMARY_INACTIVITY" ? ", כי אפליקציית WhatsApp Business בטלפון לא נפתחה כשבועיים" : account?.reason ? ` (${account.reason})` : ""}. צריך לפתוח את האפליקציה בטלפון ולחבר את המספר מחדש ב-Meta.
              </span>
            </p>
          )}
          {cfg && !cfg.fake && lastHook && !lastIn && (
            <p className="warn-line bc-small">
              <Icon name="alert" />
              <span>
                עדכונים מ-Meta מגיעים, אבל עוד לא הגיעה אף הודעה מלקוח. אם כבר שלחתם הודעה למספר ולא ראיתם אותה כאן: בדרך כלל זה כי האפליקציה ב-Meta עדיין במצב פיתוח (Development), וצריך לפרסם אותה (Live), או כי הנושא messages לא מסומן ב-Webhook של האפליקציה. ״מה הגיע לאחרונה מ-Meta״ בתחתית המסך מראה מה הגיע.
              </span>
            </p>
          )}
          {settings && badSig && cfg && !cfg.fake && (
            <p className="warn-line bc-small">
              <Icon name="alert" />
              <span>
                {badSig.count === 1 ? "עדכון אחד נדחה" : `${fmt(badSig.count)} עדכונים נדחו`} כי החתימה לא תאמה (האחרון {relTime(badSig.at)}). אם הם מ-Meta, הסוד של האפליקציה ב-Railway (WHATSAPP_APP_SECRET) לא תואם לאפליקציה ב-Meta, והודעות לא נקלטות.
              </span>
            </p>
          )}
          {phone.error && cfg && !cfg.fake && (
            <p className="warn-line bc-small">
              <Icon name="alert" />
              <span>Meta לא ענתה כמו שצריך: {phone.error}</span>
            </p>
          )}
          {cfg && (
            <ConnButtons
              canCheck={can(u, "whatsapp.send") || can(u, "whatsapp.templates") || settings}
              canTest={can(u, "whatsapp.send") || settings}
              phone={u.phone ?? ""}
              fake={cfg.fake}
            />
          )}
        </div>

        <div className="panel">
          <h2>כללי דיוורים</h2>
          <p className="muted bc-small">חלים רק על דיוורים. תשובות בשיחות יוצאות בכל שעה.</p>
          <RulesForm rules={rules} words={OPT_OUT_WORDS} gaps={GAP_DAYS} canEdit={can(u, "whatsapp.send")} />
        </div>

        <div className="panel">
          <h2>הודעה ממספר שאינו לקוח</h2>
          {settings && <UnknownMode mode={mode} />}
          {savedUnknown > 0 && (
            <>
              <p className="warn-line bc-small">
                <Icon name="alert" />
                <span>
                  {savedUnknown === 1 ? "שמורה במערכת שיחה אחת" : `שמורות במערכת ${savedUnknown} שיחות`} ממספרים שאינם לקוחות, תחת ״לא משויכים״. אם הן פרטיות, אפשר למחוק אותן מהמערכת. בוואטסאפ בטלפון הן נשארות.
                </span>
              </p>
              {settings && <DeleteAllUnassigned count={savedUnknown} />}
            </>
          )}
          <p className="conn-p">
            {mode === "drop" ? "כרגע הודעות כאלה לא נשמרות במערכת, ונשארות רק בוואטסאפ בטלפון. " : "כרגע הודעות כאלה נשמרות כשיחה תחת ״לא משויכים״, בלי כרטיס לקוח, בלי שיוך ובלי התראה. "}
            בשיחה שמורה, ״הוספה כליד״ פותח כרטיס לקוח עם השם מוואטסאפ ומקור ״וואטסאפ״, השיחה עוברת אליו, והוא משויך למי שמקבל לקוחות חדשים (כרגע: {owner?.name ?? "חלוקה אוטומטית בין הסוכנים"}
            {settings && (
              <>
                , אפשר לשנות ב
                <Link className="link" href="/settings">
                  רשימות והגדרות
                </Link>
              </>
            )}
            ). הודעה מלקוח קיים נכנסת לכרטיס שלו, ומנהל הלקוח מקבל התראה עליה.
          </p>
        </div>

        {autoLeads.length > 0 && (
          <div className="panel conn-wide">
            <h2>כרטיסים שנפתחו אוטומטית מהודעות בוואטסאפ</h2>
            <p className="muted bc-small">
              עד עכשיו כל הודעה ממספר לא מוכר פתחה כרטיס לקוח. אלה הכרטיסים שנפתחו כך. כרטיס שמסירים חוזר להיות שיחה תחת ״לא משויכים״. שום דבר לא מוסר בלי בחירה ואישור.
            </p>
            <AutoLeads
              rows={autoLeads.map((l) => ({ id: l.id, name: l.name, phone: formatPhone(l.phone), created: `${fD(l.createdAt)} ${fT(l.createdAt)}`, ownerName: l.ownerName, work: l.work }))}
            />
          </div>
        )}

        <div className="panel">
          <h2>מי רשאי</h2>
          <dl className="kv">
            {WHO.map(([p, label]) => (
              <div key={p} style={{ display: "contents" }}>
                <dt>{label}</dt>
                <dd>{holders(p).join(", ") || <span className="muted">אף תפקיד</span>}</dd>
              </div>
            ))}
          </dl>
          <p className="muted bc-small">
            {can(u, "roles.manage") ? (
              <>
                אפשר לשנות במסך{" "}
                <Link className="link" href="/roles">
                  הרשאות
                </Link>
                .{" "}
              </>
            ) : null}
            דיוורים שמורים למנהלי מערכת. שאר הצוות כותבים ללקוח אחד בכל פעם, במסך השיחות או מהוואטסאפ האישי, ורואים רק שיחות של לקוחות שמותר להם לראות.
          </p>
        </div>

        <div className="panel conn-wide">
          <h2>הגדרה ראשונית מול Meta</h2>
          <p className="muted bc-small">נעשית פעם אחת, בשרת. המפתחות לא נשמרים ולא מוצגים במסכי המערכת.</p>
          <ol className="wa-setup">
            {steps.map((s) => (
              <li key={s.title} className={s.done ? "" : "todo"}>
                <Icon name={s.done ? "cc" : "clock"} />
                <span>
                  {s.title}
                  {s.note && <small>{s.note}</small>}
                </span>
                <span className={`wa-st ${s.done ? "ok" : "wait"}`}>{s.done ? "בוצע" : "עוד לא"}</span>
              </li>
            ))}
          </ol>
          {settings && <SetupValues webhook={waWebhookUrl()} verifyToken={waVerifyToken()} />}
        </div>

        {settings && cfg && !cfg.fake && (
          <div className="panel conn-wide">
            <h2>מה הגיע לאחרונה מ-Meta</h2>
            <p className="muted bc-small">כל עדכון מ-Meta, בקצרה: מה הוא הכיל ומה המערכת עשתה איתו. בלי תוכן ההודעות.</p>
            {log.length ? (
              <ul className="wa-hooklog">
                {log.map((n, i) => {
                  const what = noteText(n);
                  const left = [...new Set(n.skipped)].join(" · ");
                  return (
                  <li key={`${n.at}-${i}`}>
                    <span className="muted">{relTime(new Date(n.at))}</span>
                    <span>{what || (left ? `לא נקלט: ${left}` : "עדכון ריק")}</span>
                    {what && left && <small className="muted">לא נקלט: {left}</small>}
                    {n.errors.length > 0 && <small className="err">תקלה: {n.errors[0]}</small>}
                  </li>
                  );
                })}
              </ul>
            ) : (
              <p className="muted">עוד לא נרשם עדכון. העדכון הבא מ-Meta יופיע כאן.</p>
            )}
          </div>
        )}

        {cfg?.fake && can(u, "whatsapp.chat") && (
          <div className="panel conn-wide">
            <h2>מצב בדיקה: הודעה נכנסת</h2>
            <p className="muted bc-small">הודעה כאילו לקוח שלח אותה למספר העסקי, כדי לנסות את מסך השיחות. מספר שאינו לקוח נשמר רק כשההגדרה ״הודעה ממספר שאינו לקוח״ שומרת הודעות כאלה.</p>
            <FakeIncoming />
          </div>
        )}
      </div>
    </section>
  );
}
