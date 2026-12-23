"use client";

import { useState } from "react";
import { importTaxCsvAction, newTaxKeyAction, setTaxOwnersAction } from "@/app/actions/tax";
import { useToast } from "@/components/ui/Overlays";
import { useRunner } from "@/components/ui/useRunner";

export function ConnectScreen({ url, admins, me }: { url: string | null; base: string; admins: { id: string; name: string; on: boolean }[]; me: string }) {
  const runner = useRunner();
  const toast = useToast();
  const [link, setLink] = useState(url);
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<{ created: number; again: number; failed: number; reasons: string[] } | null>(null);
  const [owners, setOwners] = useState(admins.filter((a) => a.on).map((a) => a.id));

  async function make() {
    if (link && !confirm("ליצור כתובת חדשה? הכתובת הנוכחית תפסיק לעבוד, וצריך יהיה לעדכן אותה ב-Make.")) return;
    setBusy("key");
    const r = await runner(newTaxKeyAction());
    setBusy("");
    if (r.ok && r.data) setLink(`${location.origin}/api/tax/leads?key=${r.data.key}`);
  }
  async function file(f: File | undefined) {
    if (!f) return;
    setBusy("csv");
    setResult(null);
    const text = await f.text();
    const r = await runner(importTaxCsvAction(text));
    setBusy("");
    if (r.ok && r.data) setResult(r.data);
  }

  return (
    <>
      <div className="tx-head">
        <div>
          <h1>חיבור ויבוא</h1>
          <p>איך הלידים מגיעים לכאן, ומי רואה את האזור הזה.</p>
        </div>
      </div>
      <div className="tx-grid tx-2">
        <div>
          <div className="tx-card">
            <h2>1. כתובת הקליטה ל-Make</h2>
            {link ? (
              <>
                <code className="tx-code">{link}</code>
                <div className="tx-row" style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className="tx-btn em"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(link);
                        toast("הכתובת הועתקה");
                      } catch {
                        toast("לא הצלחנו להעתיק. מסמנים את הכתובת ומעתיקים ידנית (Ctrl+C)", { error: true });
                      }
                    }}
                  >
                    להעתיק את הכתובת
                  </button>
                  <a className="tx-btn ghost" href={link} target="_blank" rel="noopener noreferrer">
                    לבדוק שהיא עובדת
                  </a>
                  <button type="button" className="tx-btn ghost" disabled={!!busy} onClick={make}>
                    כתובת חדשה
                  </button>
                </div>
                <p className="tx-muted" style={{ marginTop: 10 }}>
                  הכתובת היא הסיסמה: מי שיש לו אותה יכול להכניס לידים. לא לשלוח אותה לאף אחד.
                </p>
              </>
            ) : (
              <button type="button" className="tx-btn em" disabled={!!busy} onClick={make}>
                ליצור כתובת קליטה
              </button>
            )}
          </div>

          <div className="tx-card">
            <h2>2. להוסיף אותה בתרחיש של Make</h2>
            <ol className="tx-steps">
              <li>
                פותחים ב-Make את התרחיש שמעביר את הלידים מפייסבוק ל-Google Sheets.
              </li>
              <li>
                אחרי השלב של פייסבוק (Watch Leads), מוסיפים עוד מודול: <b>HTTP ← Make a request</b>. אפשר לשים אותו לפני או אחרי השלב של Google Sheets, שימשיך לעבוד כרגיל.
              </li>
              <li>
                <b>URL</b>: הכתובת שלמעלה. <b>Method</b>: POST. <b>Body type</b>: Application/x-www-form-urlencoded (או JSON).
              </li>
              <li>
                בשדות (Fields) מוסיפים: <code dir="ltr">full_name</code>, <code dir="ltr">phone_number</code>, <code dir="ltr">email</code>, <code dir="ltr">campaign_name</code>, <code dir="ltr">adset_name</code>, <code dir="ltr">ad_name</code>, <code dir="ltr">form_name</code>, וכל שאלה נוספת מהטופס, וממפים לכל אחד את הערך מפייסבוק.
              </li>
              <li>שומרים, מריצים פעם אחת (Run once) ושולחים ליד בדיקה. הוא אמור להופיע מיד במסך הלידים כאן.</li>
            </ol>
            <p className="tx-muted">אותו אדם שנכנס שוב (אותו טלפון) לא נפתח פעמיים: נרשם אצלו שנכנס שוב.</p>
          </div>
        </div>

        <div>
          <div className="tx-card">
            <h2>3. להביא את מה שכבר בגיליון</h2>
            <p className="tx-muted">
              ב-Google Sheets: קובץ ← הורדה ← CSV. ואז בוחרים את הקובץ כאן. השורה הראשונה צריכה להיות שמות העמודות (שם, טלפון, קמפיין…). מי שכבר נמצא כאן לא נכנס פעמיים.
            </p>
            <label className="tx-btn em" style={{ marginTop: 8 }}>
              {busy === "csv" ? "מייבאים…" : "לבחור קובץ CSV"}
              <input type="file" accept=".csv,text/csv" hidden disabled={!!busy} onChange={(e) => file(e.target.files?.[0])} />
            </label>
            {result && (
              <p style={{ marginTop: 10 }}>
                נכנסו <b>{result.created}</b> חדשים{result.again ? `, ${result.again} כבר היו` : ""}
                {result.failed ? `, ${result.failed} דולגו (${result.reasons.join("; ")})` : ""}.
              </p>
            )}
          </div>

          <div className="tx-card">
            <h2>מי רואה את החזרי המס</h2>
            <p className="tx-muted">רק מנהלי מערכת שמסומנים כאן. נציגים לא רואים את האזור הזה, ואף ליד מכאן לא מגיע למערכת הנדל״ן.</p>
            <div className="tx-grid" style={{ gap: 6, marginTop: 8 }}>
              {admins.map((a) => (
                <label key={a.id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input type="checkbox" style={{ minHeight: 0 }} checked={owners.includes(a.id)} disabled={a.id === me} onChange={(e) => setOwners(e.target.checked ? [...owners, a.id] : owners.filter((x) => x !== a.id))} />
                  {a.name}
                  {a.id === me ? " (אני)" : ""}
                </label>
              ))}
            </div>
            <button type="button" className="tx-btn" style={{ marginTop: 10 }} onClick={() => runner(setTaxOwnersAction(owners))}>
              שמירה
            </button>
          </div>

          <div className="tx-card">
            <h2>בקרוב: להעלות קמפיינים מכאן</h2>
            <p className="tx-muted">
              השלב הבא: למשוך את העלויות ישר מפייסבוק, ולעצור, להפעיל או לשנות תקציב לקמפיינים מכאן. לזה צריך לחבר את חשבון המודעות של פייסבוק עם הרשאה לניהול מודעות.
            </p>
          </div>
        </div>
      </div>
    </>
  );
}
