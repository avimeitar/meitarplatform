"use client";

import Link from "next/link";
import { useState } from "react";
import { checkConnectionAction, fakeIncomingAction, saveRulesAction, testMessageAction } from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { useToast } from "@/components/ui/Overlays";
import { useRunner } from "@/components/ui/useRunner";
import type { WaRules } from "@/lib/whatsapp/rules";

/** Asks Meta about the number again, and sends Meta's own sample template to a phone, to prove messages go out. */
export function ConnButtons({ canCheck, canTest, phone, fake }: { canCheck: boolean; canTest: boolean; phone: string; fake: boolean }) {
  const runner = useRunner();
  const [busy, setBusy] = useState("");
  const [testing, setTesting] = useState(false);
  const [to, setTo] = useState(phone);
  if (!canCheck && !canTest) return null;
  async function go(what: string, p: () => Promise<unknown>) {
    setBusy(what);
    await p();
    setBusy("");
  }
  return (
    <>
      <div className="row-end bc-small">
        {canCheck && (
          <button type="button" className="btn" disabled={!!busy} onClick={() => go("check", () => runner(checkConnectionAction()))}>
            <Icon name="repeat" />
            {busy === "check" ? "בודקים…" : "בדיקת החיבור"}
          </button>
        )}
        {canTest && (
          <button type="button" className="btn" aria-expanded={testing} onClick={() => setTesting(!testing)}>
            <Icon name="send" />
            הודעת בדיקה
          </button>
        )}
      </div>
      {testing && (
        <form
          className="wa-test"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) go("test", () => runner(testMessageAction(to), { quiet: false }));
          }}
        >
          <label className="fld">
            <span>לאיזה מספר לשלוח</span>
            <input type="tel" dir="ltr" value={to} onChange={(e) => setTo(e.target.value)} placeholder="050-0000000" required />
            <small>{fake ? "במצב בדיקה ההודעה לא יוצאת באמת." : "תצא התבנית לדוגמה של Meta (hello_world, באנגלית). היא לא נרשמת בשיחות."}</small>
          </label>
          <button type="submit" className="btn primary" disabled={!!busy || !to.trim()}>
            {busy === "test" ? "שולחים…" : "שליחה"}
          </button>
        </form>
      )}
    </>
  );
}

/** Every half hour from 06:00 to 23:30: a list, so the hours show the same on every phone (no AM and PM). */
const TIMES = Array.from({ length: 36 }, (_, i) => {
  const m = 6 * 60 + i * 30;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${m % 60 ? "30" : "00"}`;
});
const gapText = (n: number) => (n === 0 ? "אין הגבלה" : n === 1 ? "יום אחד" : `${n} ימים`);
const later = (a: string, b: string) => !!a && !!b && b > a;

/** When broadcasts may go out, the wait between two broadcasts to the same client, and the answer to a removal. */
export function RulesForm({ rules, words, gaps, canEdit }: { rules: WaRules; words: string[]; gaps: number[]; canEdit: boolean }) {
  const runner = useRunner();
  const [weekFrom, setWeekFrom] = useState(rules.week.from);
  const [weekTo, setWeekTo] = useState(rules.week.to);
  const [friOn, setFriOn] = useState(!!rules.fri);
  const [friFrom, setFriFrom] = useState(rules.fri?.from ?? "09:00");
  const [friTo, setFriTo] = useState(rules.fri?.to ?? "13:00");
  const [gap, setGap] = useState(rules.gapDays);
  const [reply, setReply] = useState(rules.optOutReply);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const next: WaRules = { week: { from: weekFrom, to: weekTo }, fri: friOn ? { from: friFrom, to: friTo } : null, gapDays: gap, optOutReply: reply.trim() };
  const dirty = JSON.stringify(next) !== JSON.stringify({ ...rules, optOutReply: rules.optOutReply.trim() });

  async function save() {
    setErr("");
    if (!later(weekFrom, weekTo) || (friOn && !later(friFrom, friTo))) return setErr("שעת הסיום צריכה להיות אחרי שעת ההתחלה");
    if (!next.optOutReply) return setErr("צריך לכתוב את הודעת אישור ההסרה");
    setBusy(true);
    await runner(saveRulesAction(next));
    setBusy(false);
  }
  const time = (label: string, value: string, set: (v: string) => void) => (
    <select aria-label={label} value={value} disabled={!canEdit} onChange={(e) => set(e.target.value)}>
      {(TIMES.includes(value) ? TIMES : [value, ...TIMES].sort()).map((t) => (
        <option key={t} value={t}>
          {t}
        </option>
      ))}
    </select>
  );

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) save();
      }}
    >
      <div className="fld">
        <span>מתי מותר לשלוח</span>
        <div className="wa-hours">
          <span>א׳–ה׳</span>
          {time("א׳–ה׳ משעה", weekFrom, setWeekFrom)}
          {time("א׳–ה׳ עד שעה", weekTo, setWeekTo)}
          <label className="wa-fri">
            <input type="checkbox" checked={friOn} disabled={!canEdit} onChange={(e) => setFriOn(e.target.checked)} />
            ו׳
          </label>
          {friOn ? (
            <>
              {time("שישי משעה", friFrom, setFriFrom)}
              {time("שישי עד שעה", friTo, setFriTo)}
            </>
          ) : (
            <>
              <span className="muted">לא שולחים</span>
              <span />
            </>
          )}
          <span>שבת</span>
          <span className="muted">לא שולחים</span>
          <span />
        </div>
      </div>
      <label className="fld">
        <span>לא לשלוח לאותו לקוח שני דיוורים בתוך</span>
        <select value={gap} disabled={!canEdit} onChange={(e) => setGap(Number(e.target.value))}>
          {gaps.map((n) => (
            <option key={n} value={n}>
              {gapText(n)}
            </option>
          ))}
        </select>
        <small>בבניית דיוור אפשר לבטל את זה לדיוור מסוים.</small>
      </label>
      <div className="fld">
        <span>מילים שמסירות לקוח מדיוורים</span>
        <div className="wa-words">
          {words.map((w) => (
            <span key={w} className="chip">
              {w}
            </span>
          ))}
        </div>
        <small>לקוח ששולח אחת מהן (לבד, בלי מילים נוספות), או לוחץ על כפתור ההסרה, מסומן מיד ומקבל הודעת אישור.</small>
      </div>
      <label className="fld">
        <span>הודעת אישור ההסרה</span>
        <textarea rows={2} maxLength={300} value={reply} disabled={!canEdit} onChange={(e) => setReply(e.target.value)} />
      </label>
      {err && (
        <p className="form-error" role="alert">
          {err}
        </p>
      )}
      {canEdit ? (
        <div className="row-end bc-small">
          <button type="submit" className="btn primary" disabled={!dirty || busy}>
            {busy ? "שומרים…" : dirty ? "שמירת הכללים" : "נשמר"}
          </button>
        </div>
      ) : (
        <p className="muted bc-small">רק מי שרשאי לשלוח דיוורים יכול לשנות את הכללים.</p>
      )}
    </form>
  );
}

/** What is typed into the Meta app for the webhook, with copy buttons. */
export function SetupValues({ webhook, verifyToken }: { webhook: string; verifyToken: string }) {
  const toast = useToast();
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast("הועתק");
    } catch {
      toast("לא הצלחנו להעתיק. אפשר לסמן ולהעתיק ידנית", { error: true });
    }
  }
  const rows: [string, string][] = [
    ["Webhook: Callback URL", webhook],
    ["Webhook: Verify token", verifyToken],
  ];
  return (
    <details className="wa-vals">
      <summary>הערכים שמגדירים באפליקציה של Meta</summary>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>
              <code>{v}</code>
              <button type="button" className="btn sm" onClick={() => copy(v)}>
                להעתיק
              </button>
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** The pretend number only: a message as if a client had sent it. */
export function FakeIncoming() {
  const runner = useRunner();
  const [phone, setPhone] = useState("050-1234567");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="wa-test"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !text.trim()) return;
        setBusy(true);
        const r = await runner(fakeIncomingAction(phone, text));
        setBusy(false);
        if (r.ok) setText("");
      }}
    >
      <label className="fld">
        <span>מאיזה מספר</span>
        <input type="tel" dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} required />
      </label>
      <label className="fld wa-test-text">
        <span>מה הלקוח כותב</span>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="שלום, אפשר פרטים על הפרויקט?" maxLength={1000} />
      </label>
      <button type="submit" className="btn primary" disabled={busy || !text.trim()}>
        {busy ? "שולחים…" : "קבלת ההודעה"}
      </button>
      <Link className="link" href="/whatsapp">
        למסך השיחות
      </Link>
    </form>
  );
}
