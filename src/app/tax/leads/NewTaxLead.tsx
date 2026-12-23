"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { addTaxLeadAction } from "@/app/actions/tax";
import { useRunner } from "@/components/ui/useRunner";

/** Adding a lead by hand: a call that came in, someone who was referred. */
export function NewTaxLead() {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: "", phone: "", campaign: "", note: "" });
  const [busy, setBusy] = useState(false);
  const runner = useRunner();
  const router = useRouter();
  if (!open)
    return (
      <button type="button" className="tx-btn em" onClick={() => setOpen(true)}>
        + ליד חדש
      </button>
    );
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="tx-card tx-row"
      style={{ width: "100%" }}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await runner(addTaxLeadAction(f));
        setBusy(false);
        if (r.ok && r.data) router.push(`/tax/leads/${r.data.id}`);
      }}
    >
      <label className="tx-f">
        שם
        <input required minLength={2} value={f.name} onChange={set("name")} />
      </label>
      <label className="tx-f">
        טלפון
        <input required dir="ltr" inputMode="tel" value={f.phone} onChange={set("phone")} />
      </label>
      <label className="tx-f">
        קמפיין / מקור
        <input value={f.campaign} onChange={set("campaign")} placeholder="למשל: הפניה" />
      </label>
      <label className="tx-f" style={{ flex: 1, minWidth: 200 }}>
        הערה
        <input value={f.note} onChange={set("note")} />
      </label>
      <button className="tx-btn em" disabled={busy} type="submit">
        {busy ? "שומרים…" : "להוסיף"}
      </button>
      <button className="tx-btn ghost" type="button" onClick={() => setOpen(false)}>
        ביטול
      </button>
    </form>
  );
}
