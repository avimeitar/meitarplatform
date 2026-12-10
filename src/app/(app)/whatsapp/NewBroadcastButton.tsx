"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { newBroadcastAction } from "@/app/actions/whatsapp";
import { Icon } from "@/components/Icon";
import { useToast } from "@/components/ui/Overlays";

/** Opens a new broadcast draft. Without anything chosen it starts from all the clients, to narrow down there. */
export function NewBroadcastButton({ primary, audience, label = "דיוור חדש", name }: { primary?: boolean; audience?: unknown; label?: string; name?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={"btn" + (primary ? " primary" : "")}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const r = await newBroadcastAction(audience ?? { mode: "filter", filter: {} }, name);
        if (r.ok && r.data) router.push(`/whatsapp/broadcasts/${r.data.id}`);
        else {
          if (!r.ok) toast(r.error, { error: true });
          setBusy(false);
        }
      }}
    >
      <Icon name={primary ? "plus" : "mega"} />
      {label}
    </button>
  );
}
