"use client";

import { useState } from "react";
import { setArchiveAccessAction } from "@/app/actions/archive";
import { useRunner } from "@/components/ui/useRunner";

const dayText = (d: string) => d.split("-").reverse().join(".");

/** Who else sees the archive's clients, and from which day: read only, nothing else in the archive. */
export function ArchiveAccess({ people, access }: { people: { id: string; name: string }[]; access: { userId: string; name: string; from: string }[] }) {
  const runner = useRunner();
  const [who, setWho] = useState("");
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState(false);
  async function go(userId: string, day: string | null) {
    setBusy(true);
    const r = await runner(setArchiveAccessAction(userId, day));
    setBusy(false);
    if (r.ok && day) {
      setWho("");
      setFrom("");
    }
  }
  return (
    <div className="panel ar-access">
      <div className="panel-head">
        <h2>גישה לנציגים</h2>
      </div>
      <p className="muted">מי שמקבל גישה רואה בארכיון רק לקוחות שנוצרו מהתאריך שבוחרים והלאה, ויכול להחזיר לקוח למערכת ולשייך אותו אליו (מקור ההגעה יהיה ״ארכיון״). בלי פגישות, משימות, ייצוא או העברה לארכיון.</p>
      {access.length > 0 && (
        <ul className="ar-access-list">
          {access.map((a) => (
            <li key={a.userId}>
              <b>{a.name}</b>
              <span>לקוחות שנוצרו מ-{dayText(a.from)}</span>
              <button type="button" className="btn sm ghost" disabled={busy} onClick={() => go(a.userId, null)}>
                סגירת הגישה
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="ar-access-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (who && from) go(who, from);
        }}
      >
        <label className="fld">
          <span>מי</span>
          <select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">בחירת משתמש</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="fld">
          <span>לקוחות שנוצרו מתאריך</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <button type="submit" className="btn primary" disabled={busy || !who || !from}>
          פתיחת גישה
        </button>
      </form>
    </div>
  );
}
