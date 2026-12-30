"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { restoreArchivedAction } from "@/app/actions/archive";
import { useRunner } from "@/components/ui/useRunner";
import { Icon } from "@/components/Icon";

/** Makes an archived client a regular client again, assigned to whoever pressed, and opens the card. */
export function RestoreButton({ id, small }: { id: string; small?: boolean }) {
  const runner = useRunner();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={"btn " + (small ? "sm ghost" : "primary")}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const r = await runner(restoreArchivedAction(id));
        if (r.ok && r.data) router.push(`/leads/${r.data.leadId}`);
        else setBusy(false);
      }}
    >
      {!small && <Icon name="users" />}
      {small ? "לקוח שלי" : "להחזיר ללקוח רגיל, אצלי"}
    </button>
  );
}
