"use client";

import { useState } from "react";
import { connectAdsTokenAction, disconnectAdsAction, refreshAccountsAction, saveCapiAction, sendTestEventAction, setDefaultAccountAction } from "@/app/actions/campaigns";
import { Icon } from "@/components/Icon";
import { useDrawer, useToast } from "@/components/ui/Overlays";
import { useRunner } from "@/components/ui/useRunner";

export type SettingsData = {
  configured: boolean;
  status: { kind: string; accounts: string; missing: string; why: string } | null;
  conn: { kind: "login" | "system"; name: string | null; by: string | null; at: string; expires: string | null; expiresSoon: boolean; missing: string[]; lastError: string | null } | null;
  accounts: { id: string; name: string; currency: string; business: string | null; status: string; usable: boolean; isDefault: boolean; synced: string | null; lastError: string | null }[];
  capi: { enabled: boolean; datasetId: string; datasetName: string | null; ownToken: boolean; lastSent: string | null; lastError: string | null; lastErrorAt: string | null };
  stats: {
    pending: number;
    sent: number;
    failed: number;
    expired: number;
    byStage: { stage: string; label: string; event: string; sent: number }[];
    failures: { at: string; stage: string; error: string; leadId: string }[];
  };
};

const STATUS: Record<string, [string, boolean]> = {
  connected: ["חשבון המודעות חובר.", false],
  denied: ["החיבור לא הושלם: לא אושרה הגישה בפייסבוק.", true],
  expired: ["החיבור לקח יותר מדי זמן. אפשר לנסות שוב.", true],
  setup: ["החיבור לפייסבוק עוד לא הוגדר ב-Railway.", true],
  failed: ["פייסבוק לא אישרו את החיבור.", true],
};

export function SettingsScreen({ d }: { d: SettingsData }) {
  const st = d.status ? STATUS[d.status.kind] : null;
  return (
    <div className="cp-set">
      {st && (
        <p className={"warn-line" + (st[1] ? "" : " cp-ok")} role="status">
          <Icon name={st[1] ? "alert" : "check"} />
          <span>
            {st[0]}
            {d.status?.kind === "connected" && d.status.accounts ? ` חשבונות מודעות: ${d.status.accounts}.` : ""}
            {d.status?.missing ? ` חסרות הרשאות: ${d.status.missing}.` : ""}
            {d.status?.why ? ` (${d.status.why})` : ""}
          </span>
        </p>
      )}
      <Connection d={d} />
      <Capi d={d} />
    </div>
  );
}

// ---------------------------------------------------------------- the ads connection

function Connection({ d }: { d: SettingsData }) {
  const runner = useRunner();
  const drawer = useDrawer();
  const [busy, setBusy] = useState(false);

  if (!d.configured)
    return (
      <div className="panel" id="ads">
        <h2 className="h-sm">חשבון המודעות</h2>
        <p className="muted">
          קודם צריך אפליקציה של Meta והמשתנים <code className="cp-code">META_APP_ID</code> ו-<code className="cp-code">META_APP_SECRET</code> ב-Railway (ההוראות בקובץ docs/META_SETUP.md).
        </p>
      </div>
    );

  if (!d.conn)
    return (
      <div className="panel" id="ads">
        <div className="panel-head">
          <h2 className="h-sm">חיבור חשבון המודעות</h2>
        </div>
        <p className="muted">פעם אחת. אחרי החיבור, הקמפיינים נבנים, מתפרסמים ונמדדים מכאן.</p>
        <div className="cp-connect">
          <div className="cp-way">
            <span className="chip">מומלץ</span>
            <h3>טוקן של משתמש מערכת</h3>
            <p className="muted">לא פג אחרי 60 יום, ולא תלוי באף עובד. מייצרים אותו פעם אחת ב-Business Manager:</p>
            <ol className="cp-steps">
              <li>
                בהגדרות העסק (business.facebook.com/settings): <b>משתמשים ← משתמשי מערכת</b>, ומוסיפים משתמש מערכת עם תפקיד <b>Admin</b>.
              </li>
              <li>
                <b>שיוך נכסים</b>: חשבון המודעות (שליטה מלאה), העמוד (שליטה מלאה) ומערך הנתונים, אם כבר יש.
              </li>
              <li>
                <b>יצירת טוקן</b>: בוחרים את האפליקציה של המערכת, תוקף <b>ללא תפוגה</b>, ומסמנים: ads_management, ads_read, business_management, pages_show_list, pages_read_engagement,
                pages_manage_ads, pages_manage_metadata, leads_retrieval.
              </li>
              <li>מעתיקים את הטוקן לכאן.</li>
            </ol>
            <TokenForm />
          </div>
          <div className="cp-way">
            <h3>או: התחברות עם פייסבוק</h3>
            <p className="muted">עם המשתמש שמנהל את חשבון המודעות. מהיר, אבל החיבור פג אחרי כ-60 יום, ואז צריך להתחבר שוב.</p>
            <a className="btn" href="/api/meta/ads/connect">
              <Icon name="link" />
              התחברות עם פייסבוק
            </a>
          </div>
        </div>
      </div>
    );

  const c = d.conn;
  return (
    <div className="panel" id="ads">
      <div className="panel-head">
        <h2 className="h-sm">חשבון המודעות</h2>
        <div className="cp-acts">
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await runner(refreshAccountsAction());
              setBusy(false);
            }}
          >
            {busy ? "בודקים…" : "רענון רשימת החשבונות"}
          </button>
          <button type="button" className="btn sm" onClick={() => drawer.open({ title: "החלפת הטוקן", content: <TokenForm drawer /> })}>
            החלפת טוקן
          </button>
          <a className="btn sm" href="/api/meta/ads/connect">
            התחברות מחדש
          </a>
          <button type="button" className="btn sm ghost" onClick={() => drawer.open({ title: "ניתוק חשבון המודעות", content: <Disconnect /> })}>
            ניתוק
          </button>
        </div>
      </div>
      {c.lastError && (
        <p className="warn-line">
          <Icon name="alert" />
          <span>{c.lastError}</span>
        </p>
      )}
      <dl className="cp-kv">
        <dt>מחובר דרך</dt>
        <dd>
          {c.kind === "system" ? "טוקן של משתמש מערכת" : "התחברות עם פייסבוק"}
          {c.name ? ` (${c.name})` : ""}
        </dd>
        <dt>חובר</dt>
        <dd>
          {c.at}
          {c.by ? `, על ידי ${c.by}` : ""}
        </dd>
        <dt>בתוקף</dt>
        <dd className={c.expiresSoon ? "warn-text" : undefined}>{c.expires ? `עד ${c.expires}${c.expiresSoon ? ". כדאי להתחבר מחדש, או לעבור לטוקן של משתמש מערכת" : ""}` : "ללא תפוגה"}</dd>
        {c.missing.length > 0 && (
          <>
            <dt>הרשאות חסרות</dt>
            <dd className="warn-text">
              {c.missing.join(", ")}. בלעדיהן חלק מהפעולות לא יעבדו. מוסיפים אותן בטוקן חדש, או בהתחברות מחדש.
            </dd>
          </>
        )}
      </dl>
      <h3 className="cp-h3">חשבונות המודעות</h3>
      {d.accounts.length ? (
        <div className="cp-scroll">
          <table className="data cp-accounts">
            <thead>
              <tr>
                <th>חשבון</th>
                <th>מטבע</th>
                <th>מצב</th>
                <th>עדכון אחרון</th>
                <th>
                  <span className="sr">ברירת מחדל</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {d.accounts.map((a) => (
                <tr key={a.id}>
                  <td>
                    <b>{a.name}</b>
                    <small>
                      <span className="ltr">{a.id}</span>
                    </small>
                    {a.business && <small>{a.business}</small>}
                  </td>
                  <td>{a.currency}</td>
                  <td>
                    <span className={"st-pill " + (a.usable ? "s-won" : "s-lost")}>{a.status}</span>
                  </td>
                  <td>
                    {a.synced ?? <span className="muted">עוד לא</span>}
                    {a.lastError && <small className="warn-text">{a.lastError}</small>}
                  </td>
                  <td>
                    {a.isDefault ? (
                      <span className="chip">קמפיינים חדשים נבנים כאן</span>
                    ) : (
                      <button type="button" className="btn sm ghost" onClick={() => runner(setDefaultAccountAction(a.id))}>
                        לבנות כאן קמפיינים חדשים
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">החיבור לא מגיע לאף חשבון מודעות. משייכים את חשבון המודעות למשתמש המערכת ב-Business Manager, ולוחצים ״רענון רשימת החשבונות״.</p>
      )}
    </div>
  );
}

function TokenForm({ drawer: inDrawer = false }: { drawer?: boolean }) {
  const runner = useRunner();
  const drawer = useDrawer();
  const [token, setToken] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="sheet-body cp-token"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (token.trim().length < 20) return setErr("צריך להדביק את הטוקן");
        setErr("");
        setBusy(true);
        const r = await runner(connectAdsTokenAction(token.trim()));
        setBusy(false);
        if (r.ok) {
          setToken("");
          if (inDrawer) drawer.close();
        } else setErr(r.error);
      }}
    >
      <label className="fld">
        <span className="req">הטוקן</span>
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} dir="ltr" placeholder="EAAB…" />
        <small>נשמר מוצפן, ולא מוצג שוב.</small>
      </label>
      {err && (
        <p className="form-error" role="alert">
          {err}
        </p>
      )}
      <button type="submit" className={"btn primary" + (inDrawer ? " full" : "")} disabled={busy}>
        {busy ? "בודקים מול פייסבוק…" : "חיבור"}
      </button>
    </form>
  );
}

function Disconnect() {
  const runner = useRunner();
  const drawer = useDrawer();
  const [busy, setBusy] = useState(false);
  return (
    <div className="sheet-body">
      <p>המערכת תשכח את הטוקן. הקמפיינים בפייסבוק ממשיכים לרוץ כמו שהם, והנתונים שכבר נאספו נשארים כאן.</p>
      <p className="muted">אחרי הניתוק אי אפשר לבנות, לפרסם או לעצור קמפיינים מכאן, והמספרים מפסיקים להתעדכן, עד שמחברים שוב.</p>
      <button
        type="button"
        className="btn full"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await runner(disconnectAdsAction());
          setBusy(false);
          if (r.ok) drawer.close();
        }}
      >
        {busy ? "מנתקים…" : "לנתק"}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- results back to Meta

function Capi({ d }: { d: SettingsData }) {
  const runner = useRunner();
  const toast = useToast();
  const [enabled, setEnabled] = useState(d.capi.enabled);
  const [datasetId, setDatasetId] = useState(d.capi.datasetId);
  const [token, setToken] = useState("");
  const [clearToken, setClearToken] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [testing, setTesting] = useState(false);
  const s = d.stats;
  const canSend = !!d.conn || d.capi.ownToken || !!token.trim();

  return (
    <div className="panel cp-capi" id="capi">
      <div className="panel-head">
        <h2 className="h-sm">שליחת תוצאות הטיפול לפייסבוק</h2>
        <span className={"st-pill " + (d.capi.enabled ? "s-won" : "s-lost")}>{d.capi.enabled ? "פעילה" : "כבויה"}</span>
      </div>
      <p>
        כל ליד מטופס של פייסבוק או אינסטגרם מקבל עדכון בפייסבוק כשהוא מתקדם אצלנו: נוצר קשר, נקבעה פגישה, הפגישה התקיימה, נחתמה עסקה (וגם ״לא רלוונטי״). כך פייסבוק לומדים אילו לידים
        באמת מתקדמים, וקמפיין שמכוון ל״לידים שמגיעים לפגישות״ מחפש עוד אנשים כמוהם.
      </p>
      <details className="cp-more">
        <summary>מה בדיוק נשלח</summary>
        <div className="cp-scroll">
          <table className="data cp-stages">
            <thead>
              <tr>
                <th>כשהלקוח מגיע ל…</th>
                <th>פייסבוק מקבלים</th>
                <th className="num">נשלחו ב-30 יום</th>
              </tr>
            </thead>
            <tbody>
              {s.byStage.map((x) => (
                <tr key={x.stage}>
                  <td>{x.label}</td>
                  <td>
                    <span className="ltr">{x.event}</span>
                  </td>
                  <td className="num">{x.sent}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">
          נשלחים רק לידים מטפסי לידים של פייסבוק ואינסטגרם, עם המספר של הליד בפייסבוק, והטלפון והמייל בצורה מוצפנת (hash). כל שלב נשלח פעם אחת, כמה דקות אחרי השינוי, כך ש״ביטול הפעולה״
          מספיק לבטל אותו. שלב שדולגו עליו נשלח גם הוא (פגישה שהתקיימה אומרת שנקבעה פגישה). ״לא רלוונטי״ עם סיבה שמסומנת ב״רשימות והגדרות״ כליד לא אמיתי נשלח כ-Junk Lead.
        </p>
      </details>

      <form
        className="cp-capi-form"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (!/^\d{5,30}$/.test(datasetId.trim())) return setErr("צריך את המספר של מערך הנתונים (Dataset ID): רק ספרות");
          if (!canSend) return setErr("צריך לחבר קודם את חשבון המודעות, או להדביק טוקן של מערך הנתונים");
          setErr("");
          setBusy(true);
          const r = await runner(saveCapiAction({ enabled, datasetId: datasetId.trim(), token: token.trim() || null, clearToken }));
          setBusy(false);
          if (r.ok) {
            setToken("");
            setClearToken(false);
            if (r.data?.warning) toast(r.data.warning, { error: true });
          } else setErr(r.error);
        }}
      >
        <ol className="cp-steps">
          <li>
            במנהל האירועים של פייסבוק (Events Manager): <b>חיבור מקורות נתונים ← CRM</b>, ונותנים שם (למשל ״מיתר CRM״). נוצר מערך נתונים (Dataset).
          </li>
          <li>מעתיקים לכאן את המספר שלו (Dataset ID), ומשייכים אותו בהגדרות העסק לחשבון המודעות ולמשתמש המערכת של החיבור.</li>
          <li>מפעילים, שומרים, ושולחים אירוע בדיקה (למטה).</li>
          <li>
            אחרי שנשלחו אירועים: במנהל האירועים בוחרים את השלב שאליו מכוונים (למשל <span className="ltr">Meeting Scheduled</span>), ובקמפיין חדש בוחרים ״לידים שמגיעים לפגישות״.
          </li>
        </ol>
        <label className="fld">
          <span className="req">המספר של מערך הנתונים (Dataset ID)</span>
          <input value={datasetId} onChange={(e) => setDatasetId(e.target.value.replace(/\D/g, ""))} inputMode="numeric" autoComplete="off" dir="ltr" placeholder="1234567890123456" />
          {d.capi.datasetName && <small>מערך הנתונים: {d.capi.datasetName}</small>}
        </label>
        <label className="fld">
          <span>טוקן של מערך הנתונים (לא חובה)</span>
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} dir="ltr" placeholder={d.capi.ownToken ? "נשמר טוקן. להחלפה מדביקים חדש" : "ריק: נשלח עם החיבור לחשבון המודעות"} />
          <small>אפשר לייצר טוקן בהגדרות מערך הנתונים במנהל האירועים (Conversions API ← יצירת טוקן גישה). בלי טוקן, האירועים נשלחים עם החיבור לחשבון המודעות.</small>
        </label>
        {d.capi.ownToken && (
          <label className="check">
            <input type="checkbox" checked={clearToken} onChange={(e) => setClearToken(e.target.checked)} />
            להסיר את הטוקן השמור ולשלוח עם החיבור לחשבון המודעות
          </label>
        )}
        <label className="sw">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span className="knob" />
          <span>לשלוח את תוצאות הטיפול לפייסבוק</span>
        </label>
        {err && (
          <p className="form-error" role="alert">
            {err}
          </p>
        )}
        <div>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? "שומרים…" : "שמירה"}
          </button>
        </div>
      </form>

      {d.capi.datasetId && (
        <div className="cp-test">
          <h3 className="cp-h3">אירוע בדיקה</h3>
          <p className="muted">במנהל האירועים, בלשונית Test events של מערך הנתונים, מעתיקים את קוד הבדיקה (למשל TEST12345). האירוע מופיע שם, ולא משפיע על הקמפיינים.</p>
          <div className="cp-test-row">
            <label className="fld">
              <span className="sr">קוד הבדיקה</span>
              <input value={code} onChange={(e) => setCode(e.target.value.trim())} placeholder="TEST12345" dir="ltr" autoComplete="off" />
            </label>
            <button
              type="button"
              className="btn"
              disabled={testing || code.length < 3}
              onClick={async () => {
                setTesting(true);
                await runner(sendTestEventAction(code));
                setTesting(false);
              }}
            >
              {testing ? "שולחים…" : "שליחת אירוע בדיקה"}
            </button>
          </div>
        </div>
      )}

      <h3 className="cp-h3">30 הימים האחרונים</h3>
      <ul className="cp-counts">
        <li>
          <b className="num">{s.sent}</b> נשלחו
        </li>
        <li>
          <b className="num">{s.pending}</b> ממתינים
        </li>
        <li>
          <b className="num">{s.failed}</b> נכשלו
        </li>
        <li>
          <b className="num">{s.expired}</b> פגו (יותר מ-7 ימים בלי שליחה)
        </li>
      </ul>
      {d.capi.lastSent && <p className="muted">שליחה אחרונה: {d.capi.lastSent}</p>}
      {d.capi.lastError && (
        <p className="warn-line">
          <Icon name="alert" />
          <span>
            {d.capi.lastError}
            {d.capi.lastErrorAt ? ` (${d.capi.lastErrorAt})` : ""}
          </span>
        </p>
      )}
      {s.failures.length > 0 && (
        <details className="cp-more">
          <summary>אירועים שנכשלו</summary>
          <ul className="cp-fails">
            {s.failures.map((f, i) => (
              <li key={i}>
                <span>
                  {f.at} · {f.stage} ·{" "}
                  <a className="link" href={`/leads/${f.leadId}`}>
                    הלקוח
                  </a>
                </span>
                <small>{f.error}</small>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
