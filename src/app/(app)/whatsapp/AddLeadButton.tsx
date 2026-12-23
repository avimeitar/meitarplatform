"use client";

import { useState } from "react";
import { addChatLeadAction } from "@/app/actions/whatsapp";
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
      className="btn sm primary"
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
