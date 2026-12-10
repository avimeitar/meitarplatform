"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { cancelBroadcastAction, copyBroadcastAction, pauseBroadcastAction, resumeBroadcastAction, unconfirmBroadcastAction } from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { useRunner } from "@/components/ui/useRunner";

/** Stopping, going on, or calling off a broadcast that was confirmed. */
export function ReportControls({ id, status }: { id: string; status: string }) {
  const runner = useRunner();
  const [busy, setBusy] = useState(false);
  const act = async (p: () => Promise<unknown>) => {
    setBusy(true);
    await p();
    setBusy(false);
  };
  return (
    <>
      {status === "SCHEDULED" && (
        <button type="button" className="btn" disabled={busy} onClick={() => act(() => runner(unconfirmBroadcastAction(id)))}>
          חזרה לעריכה
        </button>
      )}
      {(status === "SENDING" || status === "SCHEDULED") && (
        <button type="button" className="btn" disabled={busy} onClick={() => act(() => runner(pauseBroadcastAction(id)))}>
          עצירה
        </button>
      )}
      {status === "PAUSED" && (
        <button type="button" className="btn wa" disabled={busy} onClick={() => act(() => runner(resumeBroadcastAction(id)))}>
          <Icon name="send" />
          המשך שליחה
        </button>
      )}
      {["SCHEDULED", "SENDING", "PAUSED"].includes(status) && (
        <button
          type="button"
          className="btn ghost bc-cancel"
          disabled={busy}
          onClick={() => {
            if (window.confirm("לבטל את הדיוור? מי שעוד לא קיבל אותו לא יקבל, ואי אפשר להחזיר את זה.")) void act(() => runner(cancelBroadcastAction(id)));
          }}
        >
          ביטול הדיוור
        </button>
      )}
    </>
  );
}

/** A new draft like this broadcast: to everyone again, to whoever did not read it, or again to whoever did not get it. */
export function FollowUp({ id, unread, failed }: { id: string; unread: number; failed: number }) {
  const router = useRouter();
  const runner = useRunner();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  async function copy(who: "all" | "unread" | "failed") {
    setBusy(true);
    const r = await runner(copyBroadcastAction(id, who), { quiet: true });
    if (r.ok && r.data) router.push(`/whatsapp/broadcasts/${r.data.id}`);
    else setBusy(false);
  }
  return (
    <div className="bc-menu" ref={box}>
      <button type="button" className="btn primary" aria-expanded={open} onClick={() => setOpen((o) => !o)} disabled={busy}>
        <Icon name="mega" />
        דיוור המשך
      </button>
      {open && (
        <div className="bc-menu-pop" role="menu">
          <button type="button" role="menuitem" onClick={() => copy("unread")} disabled={!unread || busy}>
            <b>למי שלא קרא</b>
            <small>{unread ? `${unread === 1 ? "לקוח אחד" : `${unread.toLocaleString("en-US")} לקוחות`}. אותה הודעה, או אחרת` : "כל מי שקיבל כבר קרא"}</small>
          </button>
          <button type="button" role="menuitem" onClick={() => copy("failed")} disabled={!failed || busy}>
            <b>שוב למי שלא קיבל</b>
            <small>{failed ? `${failed === 1 ? "לקוח אחד" : `${failed.toLocaleString("en-US")} לקוחות`} שההודעה לא נמסרה להם בגלל תקלה` : "אין הודעות שנכשלו ואפשר לשלוח שוב"}</small>
          </button>
          <button type="button" role="menuitem" onClick={() => copy("all")} disabled={busy}>
            <b>לאותם לקוחות</b>
            <small>טיוטה חדשה עם אותו סינון ואותה תבנית, לשנות לפני השליחה</small>
          </button>
        </div>
      )}
    </div>
  );
}
