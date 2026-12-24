"use client";

import Link from "next/link";
import { useState } from "react";
import { removeAutoLeadsAction } from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { useRunner } from "@/components/ui/useRunner";

export type AutoLeadRow = { id: string; name: string; phone: string; created: string; ownerName: string | null; work: string[] };

/**
 * Cards WhatsApp opened by itself, before messages from unknown numbers stayed unassigned. Nothing is removed until
 * someone picks cards and confirms. A removed card's conversation goes back to "לא משויכים".
 */
export function AutoLeads({ rows }: { rows: AutoLeadRow[] }) {
  const runner = useRunner();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  // a card opened by a private conversation goes with its conversation
  const [chats, setChats] = useState(true);
  const untouched = rows.filter((r) => !r.work.length).map((r) => r.id);
  const pickedWork = rows.filter((r) => picked.has(r.id) && r.work.length).length;
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function remove() {
    setBusy(true);
    const r = await runner(removeAutoLeadsAction([...picked], chats));
    setBusy(false);
    if (r.ok) {
      setPicked(new Set());
      setAsking(false);
    }
  }

  return (
    <>
      <div className="auto-leads-wrap">
        <table className="mini auto-leads">
          <thead>
            <tr>
              <th>
                <span className="sr">בחירה</span>
              </th>
              <th>שם</th>
              <th>טלפון</th>
              <th>נפתח</th>
              <th>מנהל לקוח</th>
              <th>מה נעשה בכרטיס מאז</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={`בחירת ${r.name}`} />
                </td>
                <td>
                  <Link className="link" href={`/leads/${r.id}`}>
                    {r.name}
                  </Link>
                </td>
                <td className="ltr">{r.phone}</td>
                <td>{r.created}</td>
                <td>{r.ownerName ?? "לא שויך"}</td>
                <td className={r.work.length ? "warn-txt" : "muted"}>{r.work.length ? r.work.join(" · ") : "לא נעשה כלום"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row-end bc-small">
        {untouched.length > 0 && (
          <button type="button" className="btn" disabled={busy} onClick={() => setPicked(new Set(untouched))}>
            בחירת הכרטיסים שלא נעשה בהם כלום ({untouched.length})
          </button>
        )}
        <button type="button" className="btn danger" disabled={busy || !picked.size} onClick={() => setAsking(true)}>
          <Icon name="x" />
          {picked.size ? `הסרת ${picked.size === 1 ? "הכרטיס שנבחר" : `${picked.size} הכרטיסים שנבחרו`}` : "הסרת הכרטיסים שנבחרו"}
        </button>
      </div>
      {asking && picked.size > 0 && (
        <div className="confirm-box" role="alertdialog" aria-label="אישור הסרה">
          <p>
            {picked.size === 1 ? "הכרטיס שנבחר יוסר, כולל מה שנרשם בו." : `${picked.size} הכרטיסים שנבחרו יוסרו, כולל מה שנרשם בהם.`}
            {pickedWork > 0 && <b> {picked.size === 1 ? "בכרטיס הזה" : pickedWork === 1 ? "באחד מהם" : `ב-${pickedWork} מהם`} כבר נעשתה עבודה, והיא תימחק.</b>} אי אפשר לבטל את ההסרה.
          </p>
          <label className="confirm-check">
            <input type="checkbox" checked={chats} onChange={(e) => setChats(e.target.checked)} />
            <span>
              למחוק גם את השיחות בוואטסאפ מהמערכת (בטלפון הן נשארות).{" "}
              {chats ? "" : picked.size === 1 ? "אחרת השיחה תישאר תחת ״לא משויכים״." : "אחרת השיחות יישארו תחת ״לא משויכים״."}
            </span>
          </label>
          <div className="row-end">
            <button type="button" className="btn" disabled={busy} onClick={() => setAsking(false)}>
              ביטול
            </button>
            <button type="button" className="btn danger" disabled={busy} onClick={remove}>
              {busy ? "מסירים…" : "כן, להסיר"}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
