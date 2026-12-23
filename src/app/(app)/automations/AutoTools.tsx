"use client";

import { useState } from "react";
import { checkCapiAction, saveAutomationAction, saveCapiAction } from "@/app/actions/automations";
import { addReadyTemplatesAction } from "@/app/actions/whatsapp";
import { useRunner } from "@/components/ui/useRunner";

type Tpl = { id: string; title: string; category: string; body: string };

/** One automation: on or off, and the template it sends. */
export function AutoCard(p: {
  k: string;
  title: string;
  when: string;
  hint: string | null;
  wa: boolean;
  state: { on: boolean; templateId: string | null };
  templates: Tpl[];
  week: { sent: number; failed: number; skipped: number };
}) {
  const runner = useRunner();
  const [tpl, setTpl] = useState(p.state.templateId ?? "");
  const [busy, setBusy] = useState(false);
  const chosen = p.templates.find((t) => t.id === tpl);
  const missingTpl = p.wa && !!p.state.templateId && !p.templates.some((t) => t.id === p.state.templateId);

  async function save(on: boolean, templateId = tpl) {
    setBusy(true);
    await runner(saveAutomationAction({ key: p.k, on, templateId: templateId || null }));
    setBusy(false);
  }

  return (
    <div className={"auto-card" + (p.state.on ? " on" : "")}>
      <div className="auto-top">
        <div>
          <b>{p.title}</b>
          <small>{p.when}</small>
        </div>
        <label className="auto-switch">
          <input type="checkbox" role="switch" checked={p.state.on} disabled={busy} onChange={(e) => save(e.target.checked)} aria-label={`הפעלה: ${p.title}`} />
          <span>{p.state.on ? "פועלת" : "כבויה"}</span>
        </label>
      </div>
      {p.wa && (
        <label className="fld">
          <span>תבנית</span>
          <select
            value={tpl}
            disabled={busy}
            onChange={(e) => {
              setTpl(e.target.value);
              if (p.state.on && e.target.value) save(true, e.target.value);
            }}
          >
            <option value="">בחירת תבנית מאושרת…</option>
            {p.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} ({t.category === "MARKETING" ? "שיווק" : "שירות"})
              </option>
            ))}
          </select>
          {missingTpl && <small className="auto-bad">התבנית שנבחרה כבר לא מאושרת. צריך לבחור אחרת.</small>}
          {chosen ? <small className="auto-body">{chosen.body}</small> : p.hint ? <small>{p.hint}</small> : null}
          {!p.templates.length && <small>אין עדיין תבניות מאושרות. יוצרים אותן במסך התבניות בוואטסאפ.</small>}
        </label>
      )}
      {!p.wa && p.hint && <small className="muted">{p.hint}</small>}
      <div className="auto-week muted">
        השבוע: {p.week.sent} נשלחו
        {p.week.skipped ? ` · ${p.week.skipped} דולגו` : ""}
        {p.week.failed ? <span className="auto-bad"> · {p.week.failed} נכשלו</span> : null}
      </div>
    </div>
  );
}

type Step = { id: string; title: string; status: string } | null;

/**
 * The messages to a client who didn't answer: on or off, the template of each of the three messages, and what
 * happened this week. The ready-made templates fill the steps that are empty.
 */
export function FlowCard(p: {
  title: string;
  when: string;
  hint: string;
  on: boolean;
  steps: Step[];
  templates: Tpl[];
  canAddReady: boolean;
  week: { sent: number; started: number; running: number; reached: number; done: number; failed: number };
}) {
  const runner = useRunner();
  const [ids, setIds] = useState<string[]>(p.steps.map((s) => s?.id ?? ""));
  const [busy, setBusy] = useState(false);
  const known = new Map(p.templates.map((t) => [t.id, t]));
  const words = ["הודעה ראשונה, כמה דקות אחרי השיחה", "הודעה שנייה, ביום העבודה הבא", "הודעה שלישית, שלושה ימי עבודה אחריה"];

  async function save(on: boolean, next = ids) {
    setBusy(true);
    await runner(saveAutomationAction({ key: "noAnswer", on, templateId: next[0] || null, steps: next.map((x) => x || null) }));
    setBusy(false);
  }
  async function ready() {
    setBusy(true);
    await runner(addReadyTemplatesAction());
    setBusy(false);
  }

  return (
    <div className={"auto-card auto-flow" + (p.on ? " on" : "")}>
      <div className="auto-top">
        <div>
          <b>{p.title}</b>
          <small>{p.when}</small>
        </div>
        <label className="auto-switch">
          <input type="checkbox" role="switch" checked={p.on} disabled={busy} onChange={(e) => save(e.target.checked)} aria-label={`הפעלה: ${p.title}`} />
          <span>{p.on ? "פועלת" : "כבויה"}</span>
        </label>
      </div>
      <ol className="auto-steps">
        {words.map((w, i) => {
          const chosen = p.steps[i];
          const waiting = chosen && chosen.status !== "APPROVED" && !known.has(chosen.id) ? chosen : null;
          return (
            <li key={i}>
              <label className="fld">
                <span>{w}</span>
                <select
                  value={ids[i]}
                  disabled={busy}
                  onChange={(e) => {
                    const next = ids.map((x, j) => (j === i ? e.target.value : x));
                    setIds(next);
                    save(p.on && !!next[0], next);
                  }}
                >
                  <option value="">{i === 0 ? "בחירת תבנית מאושרת…" : "בלי הודעה בשלב הזה"}</option>
                  {waiting && <option value={waiting.id}>{waiting.title} (ממתינה לאישור Meta)</option>}
                  {p.templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
                {waiting && <small className="auto-bad">״{waiting.title}״ עוד לא אושרה ב-Meta. עד שתאושר, ההודעה הזו מחכה.</small>}
                {ids[i] && known.get(ids[i]) && <small className="auto-body">{known.get(ids[i])!.body}</small>}
              </label>
            </li>
          );
        })}
      </ol>
      <small className="muted">{p.hint}</small>
      {p.canAddReady && (
        <div className="row-end">
          <span className="muted">אפשר להתחיל משלוש תבניות מוכנות, עם כפתורים שפועלים: ״אפשר להתקשר עכשיו״, ״מתי נוח לכם?״ ו״כבר לא רלוונטי״.</span>
          <button type="button" className="btn" disabled={busy} onClick={ready}>
            {busy ? "מוסיפים…" : "הוספת התבניות המוכנות"}
          </button>
        </div>
      )}
      <div className="auto-week muted">
        השבוע: {p.week.started} התחילו · {p.week.sent} הודעות נשלחו · {p.week.reached} הגיבו או נענו · {p.week.done} בלי מענה עד הסוף
        {p.week.failed ? <span className="auto-bad"> · {p.week.failed} נכשלו</span> : null}
        {p.week.running ? ` · עכשיו פעילות אצל ${p.week.running === 1 ? "לקוח אחד" : `${p.week.running} לקוחות`}` : ""}
      </div>
    </div>
  );
}

/** The dataset and token for Meta's Conversions API. The token is never shown again once saved. */
export function CapiForm({ s, week }: { s: { on: boolean; datasetId: string; hasToken: boolean; testCode: string }; week: { sent: number; failed: number } }) {
  const runner = useRunner();
  const [on, setOn] = useState(s.on);
  const [dataset, setDataset] = useState(s.datasetId);
  const [token, setToken] = useState("");
  const [test, setTest] = useState(s.testCode);
  const [busy, setBusy] = useState("");
  async function go(what: string, p: () => Promise<unknown>) {
    setBusy(what);
    await p();
    setBusy("");
  }
  return (
    <form
      className="auto-capi-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) go("save", () => runner(saveCapiAction({ on, datasetId: dataset, token: token || undefined, testCode: test })).then((r) => r.ok && setToken("")));
      }}
    >
      <label className="fld">
        <span>מזהה Dataset</span>
        <input dir="ltr" inputMode="numeric" value={dataset} onChange={(e) => setDataset(e.target.value.replace(/\D/g, ""))} placeholder="123456789012345" />
      </label>
      <label className="fld">
        <span>מפתח גישה (Access token)</span>
        <input dir="ltr" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={s.hasToken ? "שמור. כותבים כאן רק כדי להחליף" : "EAAB…"} />
      </label>
      <label className="fld">
        <span>קוד בדיקה (לא חובה)</span>
        <input dir="ltr" value={test} onChange={(e) => setTest(e.target.value)} placeholder="TEST12345" />
        <small>בזמן שיש קוד, האירועים מופיעים ב-Meta תחת Test events. מוחקים אותו כשהכל עובד.</small>
      </label>
      <label className="auto-switch">
        <input type="checkbox" role="switch" checked={on} onChange={(e) => setOn(e.target.checked)} />
        <span>לשלוח ל-Meta</span>
      </label>
      <div className="row-end">
        <span className="muted">
          השבוע: {week.sent} דווחו{week.failed ? ` · ${week.failed} נכשלו` : ""}
        </span>
        <button type="button" className="btn" disabled={!!busy || !s.hasToken || !s.datasetId} onClick={() => go("check", () => runner(checkCapiAction()))}>
          {busy === "check" ? "בודקים…" : "אירוע בדיקה"}
        </button>
        <button type="submit" className="btn primary" disabled={!!busy}>
          {busy === "save" ? "שומרים…" : "שמירה"}
        </button>
      </div>
    </form>
  );
}
