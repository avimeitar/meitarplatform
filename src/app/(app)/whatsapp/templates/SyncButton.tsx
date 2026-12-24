"use client";

import { useState } from "react";
import { addReadyTemplatesAction, syncTemplatesAction } from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { useRunner } from "@/components/ui/useRunner";

/** Brings in what changed at Meta: answers that were missed, and templates made in Meta's own screens. */
export function SyncButton() {
  const runner = useRunner();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await runner(syncTemplatesAction());
        setBusy(false);
      }}
    >
      <Icon name="repeat" />
      {busy ? "בודקים ב-Meta…" : "עדכון מ-Meta"}
    </button>
  );
}

/** The ready-made templates of all the automations: added as drafts, and submitted to Meta when the number is connected. */
export function ReadyButton({ missing }: { missing: number }) {
  const runner = useRunner();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      disabled={busy}
      title="ההודעות האוטומטיות: ליד חדש, אישור פגישה, תזכורות, ולקוח שלא ענה"
      onClick={async () => {
        setBusy(true);
        await runner(addReadyTemplatesAction("all"));
        setBusy(false);
      }}
    >
      <Icon name="plus" />
      {busy ? "מוסיפים…" : `תבניות מוכנות (${missing})`}
    </button>
  );
}
