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
import { waConfig, waMissing, waVerifyToken, waWebhookUrl } from "@/lib/whatsapp/config";
import { HOOK_KEY } from "@/lib/whatsapp/inbound";
import { GAP_DAYS, getRules, OPT_OUT_WORDS } from "@/lib/whatsapp/rules";
import { WaHead } from "../WaHead";
import { fmt } from "../ui";
import { ConnButtons, FakeIncoming, RulesForm, SetupValues } from "./ConnTools";

export const metadata = { title: "הגדרות וואטסאפ" };

const QUALITY: Record<string, [string, string]> = { GREEN: ["גבוהה", "ok"], YELLOW: ["בינונית", "wait"], RED: ["נמוכה", "bad"] };
const WHO: [Permission, string][] = [
  ["whatsapp.chat", "לקרוא ולענות בשיחות"],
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
  const [hook, rules, roles, tpl, ownerId] = await Promise.all([
    prisma.setting.findUnique({ where: { key: HOOK_KEY } }),
    getRules(),
    prisma.role.findMany({ orderBy: { name: "asc" }, select: { name: true, locked: true, permissions: true, key: true } }),
    prisma.waTemplate.groupBy({ by: ["status"], _count: { _all: true } }),
    defaultLeadOwner(),
  ]);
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
    { done: live && connected, title: "מספר טלפון עסקי שאומת ב-Meta", note: "מספר שלא משמש כבר באפליקציית וואטסאפ רגילה" },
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
          <code>{waWebhookUrl()}</code>, עם הנושאים messages, message_template_status_update, template_category_update ו-phone_number_quality_update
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
          <h2>לקוח חדש שכותב לוואטסאפ</h2>
          <p className="conn-p">
            נפתח לו כרטיס לקוח עם מקור ״וואטסאפ״ והשם שמופיע אצלו בוואטסאפ, והוא משויך למי שמקבל לקוחות חדשים (כרגע: {owner?.name ?? "חלוקה אוטומטית בין הסוכנים"}
            {settings && (
              <>
                , אפשר לשנות ב
                <Link className="link" href="/settings">
                  רשימות והגדרות
                </Link>
              </>
            )}
            ). מנהל הלקוח מקבל התראה על כל הודעה חדשה, והשיחה נשמרת בכרטיס הלקוח.
          </p>
        </div>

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

        {cfg?.fake && can(u, "whatsapp.chat") && (
          <div className="panel conn-wide">
            <h2>מצב בדיקה: הודעה נכנסת</h2>
            <p className="muted bc-small">הודעה כאילו לקוח שלח אותה למספר העסקי, כדי לנסות את מסך השיחות. מספר שאינו במערכת נפתח כלקוח חדש.</p>
            <FakeIncoming />
          </div>
        )}
      </div>
    </section>
  );
}
