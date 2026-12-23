"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { addChatLeadAction, deleteChatAction } from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { useRunner } from "@/components/ui/useRunner";

/**
 * A conversation with a number that isn't a client becomes a client: a card with the name from WhatsApp, assigned by the
 * rules for new clients, with the conversation so far. A number that meanwhile became a client is linked to that card.
 */
export function AddLeadButton({ chatId, existing }: { chatId: string; existing: string | null }) {
  const runner = useRunner();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn sm primary keep-m"
      disabled={busy}
      title={existing ? `המספר כבר קיים כלקוח: ${existing}. השיחה תקושר לכרטיס שלו` : "כרטיס לקוח חדש, עם השם מוואטסאפ, משויך לפי כללי השיוך"}
      onClick={async () => {
        setBusy(true);
        await runner(addChatLeadAction(chatId));
        setBusy(false);
      }}
    >
      <Icon name={existing ? "users" : "plus"} />
      {busy ? "מוסיפים…" : existing ? `קישור לכרטיס של ${existing}` : "הוספה כליד"}
    </button>
  );
}

/** Deletes a conversation with a number that isn't a client (a private one) from the system. In WhatsApp on the phone it stays. */
export function DeleteChatButton({ chatId }: { chatId: string }) {
  const runner = useRunner();
  const router = useRouter();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!ask)
    return (
      <button type="button" className="btn sm danger-outline keep-m" onClick={() => setAsk(true)} title="מוחק את השיחה וההודעות מהמערכת. בוואטסאפ בטלפון היא נשארת">
        <Icon name="x" />
        מחיקת השיחה
      </button>
    );
  return (
    <span className="wa-del-ask" role="alertdialog" aria-label="אישור מחיקת השיחה">
      <span>למחוק את השיחה מהמערכת? בוואטסאפ בטלפון היא נשארת.</span>
      <button
        type="button"
        className="btn sm danger"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await runner(deleteChatAction(chatId));
          setBusy(false);
          if (r.ok) router.push("/whatsapp?f=none");
        }}
      >
        {busy ? "מוחקים…" : "כן, למחוק"}
      </button>
      <button type="button" className="btn sm" disabled={busy} onClick={() => setAsk(false)}>
        ביטול
      </button>
    </span>
  );
}
