"use client";

import { useState } from "react";
import { deleteAllUnassignedAction, setUnknownModeAction } from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { useRunner } from "@/components/ui/useRunner";

const OPTIONS = [
  { value: "drop", title: "לא לשמור במערכת", note: "ההודעות נשארות רק בוואטסאפ בטלפון. מתאים כשהמספר משמש גם לשיחות פרטיות." },
  { value: "keep", title: "לשמור תחת ״לא משויכים״", note: "כדי להוסיף מהן לידים במערכת. רק בעלי ההרשאה רואים אותן." },
] as const;

/** Whether a message from a number that isn't a client is saved in the system at all. */
export function UnknownMode({ mode }: { mode: "drop" | "keep" }) {
  const runner = useRunner();
  const [value, setValue] = useState<"drop" | "keep">(mode);
  const [busy, setBusy] = useState(false);
  return (
    <div className="unknown-mode">
      {OPTIONS.map((o) => (
        <label key={o.value} className={"unknown-opt" + (value === o.value ? " on" : "")}>
          <input type="radio" name="unknown" value={o.value} checked={value === o.value} onChange={() => setValue(o.value)} />
          <span>
            <b>{o.title}</b>
            <small>{o.note}</small>
          </span>
        </label>
      ))}
      <div className="row-end">
        <button
          type="button"
          className="btn primary"
          disabled={busy || value === mode}
          onClick={async () => {
            setBusy(true);
            await runner(setUnknownModeAction(value));
            setBusy(false);
          }}
        >
          {busy ? "שומרים…" : "שמירה"}
        </button>
      </div>
    </div>
  );
}

/** Deletes every saved conversation with a number that isn't a client, after asking once more. */
export function DeleteAllUnassigned({ count }: { count: number }) {
  const runner = useRunner();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <div className="row-end bc-small">
        <button type="button" className="btn danger-outline" disabled={busy} onClick={() => setAsk(true)}>
          <Icon name="x" />
          {count === 1 ? "מחיקת השיחה הזו מהמערכת" : `מחיקת כל ${count} השיחות מהמערכת`}
        </button>
      </div>
      {ask && (
        <div className="confirm-box" role="alertdialog" aria-label="אישור מחיקה">
          <p>
            {count === 1 ? "השיחה וכל ההודעות שלה יימחקו מהמערכת." : `${count} השיחות וכל ההודעות שלהן יימחקו מהמערכת.`} בוואטסאפ בטלפון הן נשארות. שיחות של לקוחות לא נמחקות. אי אפשר לבטל.
          </p>
          <div className="row-end">
            <button type="button" className="btn" disabled={busy} onClick={() => setAsk(false)}>
              ביטול
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const r = await runner(deleteAllUnassignedAction());
                setBusy(false);
                if (r.ok) setAsk(false);
              }}
            >
              {busy ? "מוחקים…" : "כן, למחוק"}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
