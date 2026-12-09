"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { deleteTemplateAction, saveTemplateAction } from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { useToast } from "@/components/ui/Overlays";
import { BUTTON_LABEL, checkTemplate, fieldsOf, leadField, LIMITS, metaBody, orderButtons, type ButtonKind, type TplButton, type TplContent } from "@/lib/whatsapp/templates";
import { TplStatus } from "../ui";

export type EditorTemplate = TplContent & { id: string | null; status: string; reason: string | null };

const FIELD_BUTTONS = ["לקוח", "מנהל הלקוח", "פרויקט", "נציג"];
const AD = "פרסומת: ";

/** The phone's view of the message: fields show their example, marked. */
function Preview({ t }: { t: TplContent }) {
  const parts: ReactNode[] = [];
  let last = 0;
  const re = /\{([^{}\n]{1,30})\}/g;
  for (const m of t.body.matchAll(re)) {
    parts.push(t.body.slice(last, m.index));
    const k = m[1].trim();
    parts.push(<mark key={`${m.index}`}>{t.examples[k] || leadField(k)?.example || k}</mark>);
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(t.body.slice(last));
  return (
    <div className="wa-phone">
      <div className="scr">
        <div className="bar">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/mark-blue.webp" alt="" />
          <div>
            <b>מיתר נדל״ן והשקעות</b>
            <small>חשבון עסקי</small>
          </div>
        </div>
        <div className="pmsgs">
          <div className="pbub">
            {t.headerKind === "text" && t.header && <span className="ph-h">{t.header}</span>}
            {parts}
            {t.footer && <span className="ph-f">{t.footer}</span>}
            <time>10:00</time>
          </div>
          {orderButtons(t.buttons).map((b, i) => (
            <span key={i} className="pbtn">
              {b.kind === "url" && <Icon name="link" />}
              {b.kind === "phone" && <Icon name="phone" />}
              {b.text || BUTTON_LABEL[b.kind]}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function TemplateEditor({ initial, canEdit }: { initial: EditorTemplate; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [t, setT] = useState<TplContent>(initial);
  const [busy, setBusy] = useState(false);
  const [newField, setNewField] = useState<string | null>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const editable = canEdit && ["DRAFT", "REJECTED", "PAUSED", "APPROVED"].includes(initial.status);
  const draft = initial.status === "DRAFT";
  const { problems, checks } = useMemo(() => checkTemplate(t), [t]);
  const fields = fieldsOf(t.body);
  const set = (patch: Partial<TplContent>) => setT((x) => ({ ...x, ...patch }));

  const insert = (name: string) => {
    const el = body.current;
    const at = el ? el.selectionStart : t.body.length;
    const end = el ? el.selectionEnd : t.body.length;
    const token = `{${name}}`;
    const next = t.body.slice(0, at) + token + t.body.slice(end);
    set({ body: next, examples: { ...t.examples, [name]: t.examples[name] ?? leadField(name)?.example ?? "" } });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };

  const setCategory = (category: "MARKETING" | "UTILITY") => {
    let b = t.body;
    if (category === "MARKETING" && !b.trimStart().startsWith("פרסומת")) b = AD + b.trimStart();
    if (category === "UTILITY" && b.startsWith(AD)) b = b.slice(AD.length);
    set({ category, body: b, buttons: category === "UTILITY" ? t.buttons.filter((x) => x.kind !== "optout") : t.buttons });
  };

  const setButton = (i: number, patch: Partial<TplButton>) => set({ buttons: t.buttons.map((b, j) => (j === i ? { ...b, ...patch } : b)) });

  const save = async (submit: boolean) => {
    if (busy) return;
    setBusy(true);
    const r = await saveTemplateAction(initial.id, t, submit);
    setBusy(false);
    if (!r.ok) return toast(r.error, { error: true });
    toast(r.message ?? "נשמר");
    if (submit) router.push("/whatsapp/templates");
    else if (!initial.id && r.data) router.replace(`/whatsapp/templates/${r.data.id}`);
    else router.refresh();
  };

  const remove = async () => {
    if (!initial.id || busy) return;
    if (!window.confirm(initial.status === "DRAFT" ? "למחוק את הטיוטה?" : "למחוק את התבנית? היא תימחק גם ב-Meta, ואי אפשר יהיה לשלוח אותה יותר.")) return;
    setBusy(true);
    const r = await deleteTemplateAction(initial.id);
    setBusy(false);
    if (!r.ok) return toast(r.error, { error: true });
    toast(r.message ?? "נמחקה");
    router.push("/whatsapp/templates");
  };

  const length = metaBody(t.body).length;
  return (
    <section className="wa-page">
      <Link className="back" href="/whatsapp/templates">
        <Icon name="back" />
        לכל התבניות
      </Link>
      <div className="page-head">
        <h1>{initial.id ? t.title || "תבנית" : "תבנית חדשה"}</h1>
        <div className="head-actions">
          <TplStatus status={initial.status} />
        </div>
      </div>
      {initial.reason && <p className="tpl-why wa-banner">{initial.reason}</p>}
      {!editable && (
        <p className="note-line">
          {initial.status === "PENDING" ? "Meta בודקת את התבנית עכשיו, ולכן אי אפשר לערוך אותה. בדרך כלל התשובה מגיעה תוך כמה דקות." : canEdit ? "אי אפשר לערוך את התבנית הזו." : "רק מי שרשאי לערוך תבניות יכול לשנות אותה."}
        </p>
      )}
      <div className="tpl-layout">
        <fieldset className="panel tpl-form" disabled={!editable || busy}>
          <label className="fld">
            <span>שם התבנית</span>
            <input value={t.title} maxLength={LIMITS.title + 10} onChange={(e) => set({ title: e.target.value })} />
            <small>לשימוש פנימי בלבד. הלקוחות לא רואים אותו.</small>
          </label>
          <div className="fld">
            <span>סוג ההודעה</span>
            <div className="tpl-cats" role="radiogroup" aria-label="סוג ההודעה">
              <button type="button" role="radio" aria-checked={t.category === "MARKETING"} className={"opt" + (t.category === "MARKETING" ? " on" : "")} onClick={() => setCategory("MARKETING")} disabled={!draft && initial.status === "APPROVED"}>
                <span className="rad"></span>
                <span>
                  <b>שיווק</b>
                  <small>השקות, מבצעים, הזמנות לאירועים. נשלחת רק ללקוחות שאישרו דיוור, ומתחילה במילה ״פרסומת״.</small>
                </span>
              </button>
              <button type="button" role="radio" aria-checked={t.category === "UTILITY"} className={"opt" + (t.category === "UTILITY" ? " on" : "")} onClick={() => setCategory("UTILITY")} disabled={!draft && initial.status === "APPROVED"}>
                <span className="rad"></span>
                <span>
                  <b>שירות</b>
                  <small>המשך טיפול בפנייה, תזכורת לפגישה, עדכון על עסקה. בלי תוכן שיווקי, אחרת Meta תסווג אותה כשיווק.</small>
                </span>
              </button>
            </div>
          </div>
          <div className="fld">
            <span>כותרת (לא חובה)</span>
            <div className="mseg tpl-head-kind">
              <button type="button" className={t.headerKind === "none" ? "on" : ""} onClick={() => set({ headerKind: "none" })}>
                בלי
              </button>
              <button type="button" className={t.headerKind === "text" ? "on" : ""} onClick={() => set({ headerKind: "text" })}>
                טקסט
              </button>
            </div>
            {t.headerKind === "text" && <input value={t.header} maxLength={LIMITS.header + 10} onChange={(e) => set({ header: e.target.value })} aria-label="כותרת" placeholder="למשל: הדירה לדוגמה מוכנה" />}
          </div>
          <div className="fld">
            <span>תוכן ההודעה</span>
            <textarea ref={body} rows={7} value={t.body} onChange={(e) => set({ body: e.target.value })} aria-label="תוכן ההודעה" />
            <div className="tpl-under">
              <div className="tpl-fields">
                הוספת שדה:
                {FIELD_BUTTONS.map((f) => (
                  <button key={f} type="button" onClick={() => insert(f)} title={leadField(f)?.label}>
                    {f}
                  </button>
                ))}
                {newField === null ? (
                  <button type="button" onClick={() => setNewField("")}>
                    <Icon name="plus" />
                    שדה שימולא בכל דיוור
                  </button>
                ) : (
                  <span className="tpl-newfield">
                    <input autoFocus value={newField} maxLength={LIMITS.field} placeholder="שם השדה, למשל: מועד האירוע" onChange={(e) => setNewField(e.target.value.replace(/[{}]/g, ""))} onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (newField.trim()) insert(newField.trim());
                        setNewField(null);
                      }
                    }} />
                    <button type="button" onClick={() => {
                      if (newField.trim()) insert(newField.trim());
                      setNewField(null);
                    }}>
                      הוספה
                    </button>
                  </span>
                )}
              </div>
              <span className={"tpl-count" + (length > LIMITS.body ? " bad" : "")}>
                {length.toLocaleString("en-US")} / {LIMITS.body.toLocaleString("en-US")}
              </span>
            </div>
            {fields.some((f) => !leadField(f)) && <small>שדה שאינו מכרטיס הלקוח, כמו {`{${fields.find((f) => !leadField(f))}}`}, נכתב פעם אחת בכל דיוור או שליחה, אותו דבר לכולם.</small>}
          </div>
          <label className="fld">
            <span>שורה תחתונה (לא חובה)</span>
            <input value={t.footer} maxLength={LIMITS.footer + 10} onChange={(e) => set({ footer: e.target.value })} placeholder="להסרה מרשימת התפוצה השיבו ״הסר״" />
            <small>עד 60 תווים, בלי שדות.</small>
          </label>
          <div className="fld">
            <span>כפתורים (לא חובה)</span>
            <div className="tpl-btns">
              {t.buttons.map((b, i) => (
                <div key={i} className="tpl-btn">
                  <select aria-label="סוג הכפתור" value={b.kind} onChange={(e) => {
                    const kind = e.target.value as ButtonKind;
                    setButton(i, { kind, text: kind === "optout" && !b.text ? "הסרה מהרשימה" : b.text, url: kind === "url" ? (b.url ?? "https://") : undefined, phone: kind === "phone" ? (b.phone ?? "") : undefined });
                  }}>
                    {(Object.keys(BUTTON_LABEL) as ButtonKind[])
                      .filter((k) => k !== "optout" || t.category === "MARKETING" || b.kind === "optout")
                      .map((k) => (
                        <option key={k} value={k}>
                          {BUTTON_LABEL[k]}
                        </option>
                      ))}
                  </select>
                  <input value={b.text} maxLength={LIMITS.button + 5} aria-label="הטקסט על הכפתור" placeholder="הטקסט על הכפתור" onChange={(e) => setButton(i, { text: e.target.value })} />
                  <button type="button" className="ib" aria-label="הסרת הכפתור" onClick={() => set({ buttons: t.buttons.filter((_, j) => j !== i) })}>
                    <Icon name="x" />
                  </button>
                  {b.kind === "url" && <input className="ltr tpl-btn-x" value={b.url ?? ""} aria-label="הקישור" placeholder="https://" onChange={(e) => setButton(i, { url: e.target.value })} />}
                  {b.kind === "phone" && <input className="ltr tpl-btn-x" value={b.phone ?? ""} aria-label="מספר הטלפון" placeholder="03-000-0000" onChange={(e) => setButton(i, { phone: e.target.value })} />}
                </div>
              ))}
              {t.buttons.length < LIMITS.buttons && (
                <div>
                  <button type="button" className="btn sm" onClick={() => set({ buttons: [...t.buttons, { kind: "reply", text: "" }] })}>
                    <Icon name="plus" />
                    כפתור
                  </button>
                </div>
              )}
            </div>
            <small>אפשר גם כפתור שפותח קישור או מחייג. לחיצה על ״הסרה מהרשימה״ מסמנת את הלקוח כמי שביקש הסרה, והוא לא יקבל יותר דיוורים.</small>
          </div>
          {fields.length > 0 && (
            <div className="fld">
              <span>דוגמאות לשדות</span>
              <small>Meta מבקשת דוגמה לכל שדה כדי לאשר את התבנית.</small>
              <div className="wa-ex">
                {fields.map((f) => (
                  <label key={f} className="fld">
                    <span>{f}</span>
                    <input value={t.examples[f] ?? ""} maxLength={LIMITS.param} onChange={(e) => set({ examples: { ...t.examples, [f]: e.target.value } })} />
                  </label>
                ))}
              </div>
            </div>
          )}
          <ul className="wa-checks">
            {checks.map((c) => (
              <li key={c.text} className={c.ok ? "" : "bad"}>
                <Icon name={c.ok ? "cc" : "alert"} />
                <span>{c.text}</span>
              </li>
            ))}
            {problems
              .filter((p) => !checks.some((c) => !c.ok && p.text.includes(c.text.slice(0, 12))))
              .map((p) => (
                <li key={p.text} className="bad">
                  <Icon name="alert" />
                  <span>{p.text}</span>
                </li>
              ))}
          </ul>
          {editable && (
            <div className="row-end tpl-actions">
              <span className="muted">{draft ? "אחרי ההגשה Meta בודקת את התבנית, ועד שתענה אי אפשר לערוך אותה." : "שינוי בתבנית שהוגשה נשלח שוב לבדיקה של Meta. עד שתאשר, אי אפשר לשלוח אותה."}</span>
              {initial.id && (
                <button type="button" className="btn ghost" onClick={remove}>
                  מחיקה
                </button>
              )}
              {draft && (
                <button type="button" className="btn" onClick={() => save(false)}>
                  שמירה כטיוטה
                </button>
              )}
              <button type="button" className="btn primary" disabled={problems.length > 0} onClick={() => save(true)}>
                <Icon name="send" />
                {draft ? "הגשה לאישור Meta" : "הגשה מחדש ל-Meta"}
              </button>
            </div>
          )}
        </fieldset>
        <div>
          <Preview t={t} />
          <p className="wa-phone-cap">כך הלקוח יראה את ההודעה</p>
        </div>
      </div>
    </section>
  );
}

