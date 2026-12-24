"use client";

import { useState } from "react";
import { syncTaxMetaAction } from "@/app/actions/tax";
import { useRunner } from "@/components/ui/useRunner";

export function SyncButton() {
  const runner = useRunner();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="tx-btn em sm"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await runner(syncTaxMetaAction());
        setBusy(false);
      }}
    >
      {busy ? "מושך…" : "למשוך מפייסבוק עכשיו"}
    </button>
  );
}
