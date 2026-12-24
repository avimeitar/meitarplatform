"use client";

import { useState } from "react";
import { disconnectTaxMetaAction, setTaxMetaAccountAction, setTaxMetaTokenAction, syncTaxMetaAction, taxMetaAccountsAction } from "@/app/actions/tax";
import { useRunner } from "@/components/ui/useRunner";
import type { AdAccount } from "@/lib/taxMeta";

export type MetaCardState = { pushedAt?: string | null; connected: boolean; hasToken: boolean; accountName: string | null; account: string | null; currency: string | null; syncedAt: string | null; error: string | null };

const when = (iso: string) => new Date(iso).toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });

/** Connecting the tax refunds' ad account, so the costs come by themselves. */
export function MetaCard({ state }: { state: MetaCardState }) {
  const runner = useRunner();
  const [token, setToken] = useState("");
  const [accounts, setAccounts] = useState<AdAccount[] | null>(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(false);

  const busyRun = async <T,>(p: Promise<T>) => {
    setBusy(true);
    try {
      return await p;
    } finally {
      setBusy(false);
    }
  };

  if (state.connected && !edit) {
    return (
      <div className="tx-card" style={{ borderColor: "#2A5A43" }}>
        <h2>העלויות מפייסבוק</h2>
        <p>
          מחובר לחשבון המודעות <b>{state.accountName}</b> <span className="tx-muted">({state.account})</span>.
        </p>
        <p className="tx-muted">
          העלות של כל קמפיין נמשכת לבד, כל פעם שנכנסים להחזרי המס (לכל היותר פעם בחצי שעה).
          {state.syncedAt ? ` נמשך לאחרונה: ${when(state.syncedAt)}.` : ""}
          {state.currency && state.currency !== "ILS" ? ` שימו לב: החשבון ב-${state.currency}, והסכומים מוצגים כמו שהם.` : ""}
        </p>
        {state.error && <p className="tx-warn">הניסיון האחרון נכשל: {state.error}</p>}
        <div className="tx-row" style={{ marginTop: 10 }}>
          <button type="button" className="tx-btn em" disabled={busy} onClick={() => busyRun(runner(syncTaxMetaAction()))}>
            {busy ? "מושך…" : "למשוך עכשיו"}
          </button>
          <button
            type="button"
            className="tx-btn ghost"
            disabled={busy}
            onClick={async () => {
              const r = await busyRun(runner(taxMetaAccountsAction(), { quiet: true }));
              if (r.ok && r.data) {
                setAccounts(r.data.accounts);
                setPick(state.account ?? "");
                setEdit(true);
              }
            }}
          >
            להחליף חשבון
          </button>
          <button type="button" className="tx-btn ghost" disabled={busy} onClick={() => confirm("לנתק את חשבון המודעות? העלויות שכבר נמשכו נשארות.") && runner(disconnectTaxMetaAction())}>
            לנתק
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="tx-card" style={{ borderColor: "#2A5A43" }}>
      <h2>לחבר את חשבון המודעות בפייסבוק</h2>
      {state.pushedAt && (
        <p className="tx-ok">
          העלויות מגיעות עכשיו פעם ביום דרך Claude, מהחשבון בפייסבוק. התקבלו לאחרונה: {when(state.pushedAt)}. מפתח משלה לחשבון, למטה, יעדכן אותן כל חצי שעה, אבל הוא לא חובה.
        </p>
      )}
      <p className="tx-muted">כך העלויות של כל קמפיין נמשכות לבד, ולא צריך להקליד אותן. מספיקה הרשאת קריאה בלבד: אי אפשר לשנות דבר בקמפיינים עם המפתח הזה.</p>
      {!accounts ? (
        <>
          <ol className="tx-steps">
            <li>
              נכנסים ל-<b>business.facebook.com</b> ← <b>הגדרות</b> (גלגל השיניים) ← <b>משתמשים ← משתמשי מערכת</b> ← <b>הוספה</b>. שם: למשל &quot;מערכת מיתר&quot;, תפקיד: <b>Employee</b>.
            </li>
            <li>
              על משתמש המערכת: <b>הקצאת נכסים</b> (Assign assets) ← <b>חשבונות מודעות</b> ← מסמנים את חשבון <b>החזרי המס</b> ← הרשאה <b>צפייה בביצועים</b> (View performance).
            </li>
            <li>
              <b>יצירת אסימון</b> (Generate token) ← בוחרים אפליקציה ← תוקף: <b>אף פעם</b> (Never) ← מסמנים את ההרשאה <b>ads_read</b> ← יצירה. מעתיקים את המפתח הארוך.
            </li>
            <li>מדביקים אותו כאן, ובוחרים את החשבון.</li>
          </ol>
          <form
            className="tx-row"
            style={{ marginTop: 10, alignItems: "flex-end" }}
            onSubmit={async (e) => {
              e.preventDefault();
              const r = await busyRun(runner(setTaxMetaTokenAction(token)));
              if (r.ok && r.data) {
                setToken("");
                setAccounts(r.data.accounts);
                setPick(r.data.accounts.length === 1 ? r.data.accounts[0].id : "");
              }
            }}
          >
            <label className="tx-f" style={{ flex: 1 }}>
              מפתח הגישה (Access token)
              <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="EAA…" required dir="ltr" />
            </label>
            <button className="tx-btn em" type="submit" disabled={busy || !token.trim()}>
              {busy ? "בודק…" : "לבדוק את המפתח"}
            </button>
          </form>
          {state.connected && (
            <button type="button" className="tx-btn ghost sm" style={{ marginTop: 8 }} onClick={() => setEdit(false)}>
              ביטול
            </button>
          )}
        </>
      ) : (
        <>
          <p>איזה חשבון מודעות הוא של החזרי המס?</p>
          <div className="tx-states" style={{ flexDirection: "column", alignItems: "stretch" }}>
            {accounts.map((a) => (
              <label key={a.id} className="tx-row" style={{ gap: 8, cursor: "pointer" }}>
                <input type="radio" name="acc" checked={pick === a.id} onChange={() => setPick(a.id)} />
                <span>
                  <b>{a.name}</b> <span className="tx-muted">· {a.id} · {a.currency}{a.active ? "" : " · לא פעיל"}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="tx-row" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="tx-btn em"
              disabled={busy || !pick}
              onClick={async () => {
                const r = await busyRun(runner(setTaxMetaAccountAction(pick)));
                if (r.ok) {
                  setAccounts(null);
                  setEdit(false);
                }
              }}
            >
              {busy ? "מושך עלויות…" : "לחבר ולמשוך עלויות"}
            </button>
            <button type="button" className="tx-btn ghost" disabled={busy} onClick={() => (state.connected ? (setAccounts(null), setEdit(false)) : setAccounts(null))}>
              חזרה
            </button>
          </div>
        </>
      )}
    </div>
  );
}
