"use client";

import { useState } from "react";
import { syncTemplatesAction } from "@/app/actions/whatsapp";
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
