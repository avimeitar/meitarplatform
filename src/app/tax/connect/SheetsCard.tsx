"use client";

import { useState } from "react";
import { addTaxSheetAction, removeTaxSheetAction, syncTaxSheetsAction } from "@/app/actions/tax";
import { useRunner } from "@/components/ui/useRunner";

export type SheetCardItem = { id: string; label: string; platform: string; rows: number; taken: number; syncedAt: string | null; error: string | null; url: string };

const when = (iso: string) => new Date(iso).toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });

/** Google Sheets the system reads by itself: paste the link, and every new row comes in within minutes. */
export function SheetsCard({ sheets }: { sheets: SheetCardItem[] }) {
  const runner = useRunner();
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [platform, setPlatform] = useState("פייסבוק");
  const [busy, setBusy] = useState("");
  const [adding, setAdding] = useState(sheets.length === 0);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy("add");
    const r = await runner(addTaxSheetAction(url, label, platform));
    setBusy("");
    if (r.ok) {
      setUrl("");
      setLabel("");
      setAdding(false);
    }
  }
  async function go(key: string, p: Promise<unknown>) {
    setBusy(key);
    await p;
    setBusy("");
  }

  return (
    <div className="tx-card" style={{ borderColor: "#2A5A43" }}>
      <h2>גיליונות לידים מחוברים</h2>
      <p className="tx-muted">המערכת קוראת את הגיליון בעצמה, כל 5 דקות וכל פעם שנכנסים לכאן. כל שורה חדשה נכנסת כליד. משכורת, מחירים ועמודות של פלנדו לא נשמרים, ולידי בדיקה של פייסבוק מדולגים.</p>
      {sheets.map((s) => (
        <div key={s.id} className="tx-sheet">
          <div>
            <b>{s.label}</b> <span className="tx-muted">· מקור: {s.platform || "לא צוין"}</span>
            <div className="tx-muted">
              {s.rows} שורות בגיליון · נכנסו ממנו {s.taken} לידים{s.syncedAt ? ` · נקרא לאחרונה ${when(s.syncedAt)}` : ""}
            </div>
            {s.error && <p className="tx-warn">הקריאה האחרונה נכשלה: {s.error}</p>}
          </div>
          <div className="tx-row">
            <a className="tx-btn ghost sm" href={s.url} target="_blank" rel="noopener noreferrer">
              לפתוח
            </a>
            <button
              type="button"
              className="tx-btn ghost sm"
              disabled={!!busy}
              onClick={() => confirm(`לנתק את "${s.label}"? הלידים שכבר נכנסו נשארים.`) && go("rm" + s.id, runner(removeTaxSheetAction(s.id)))}
            >
              לנתק
            </button>
          </div>
        </div>
      ))}
      {sheets.length > 0 && (
        <div className="tx-row" style={{ marginTop: 10 }}>
          <button type="button" className="tx-btn em" disabled={!!busy} onClick={() => go("sync", runner(syncTaxSheetsAction()))}>
            {busy === "sync" ? "קורא…" : "לקרוא עכשיו"}
          </button>
          {!adding && (
            <button type="button" className="tx-btn ghost" onClick={() => setAdding(true)}>
              לחבר עוד גיליון
            </button>
          )}
        </div>
      )}
      {adding && (
        <form onSubmit={add} style={{ marginTop: 12 }}>
          <label className="tx-f">
            הקישור לגיליון
            <input dir="ltr" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" required />
          </label>
          <div className="tx-row" style={{ marginTop: 8 }}>
            <label className="tx-f" style={{ flex: 1 }}>
              שם (לזיהוי)
              <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="למשל: לידים מפייסבוק" />
            </label>
            <label className="tx-f" style={{ flex: 1 }}>
              מקור ההגעה
              <input value={platform} onChange={(e) => setPlatform(e.target.value)} placeholder="פייסבוק, גוגל, טיקטוק…" />
            </label>
          </div>
          <p className="tx-muted" style={{ marginTop: 8 }}>
            בגיליון עצמו לא משנים כלום: המערכת רק קוראת ממנו, ולא כותבת בו ולא מוחקת. בחיבור נכנסים כל הלידים שכבר בגיליון, ומי שכבר נמצא כאן לא נכנס פעמיים. (רק אם תופיע הודעה שאין גישה: בגוגל, שיתוף ← כל מי שיש לו את הקישור ← צופה.)
          </p>
          <div className="tx-row" style={{ marginTop: 8 }}>
            <button type="submit" className="tx-btn em" disabled={!!busy || !url.trim()}>
              {busy === "add" ? "מחבר וקורא…" : "לחבר את הגיליון"}
            </button>
            {sheets.length > 0 && (
              <button type="button" className="tx-btn ghost" onClick={() => setAdding(false)}>
                ביטול
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
