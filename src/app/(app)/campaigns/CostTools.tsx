"use client";

import { useState } from "react";
import { saveCostAction, saveLeadPriceAction } from "@/app/actions/automations";
import { useRunner } from "@/components/ui/useRunner";

const toAmount = (s: string): number | null => {
  const n = Number(s.replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};

/** The month's cost of one campaign or source, saved when the field is left. With price: the price for each lead, from this month on. */
export function CostCell({ kind, name, month, amount, price, placeholder }: { kind: string; name: string; month: string; amount: number | null; price?: boolean; placeholder?: string }) {
  const runner = useRunner();
  const [v, setV] = useState(amount ? String(amount) : "");
  const [busy, setBusy] = useState(false);
  async function save() {
    const next = toAmount(v);
    if (next === amount) return;
    setBusy(true);
    await runner(price ? saveLeadPriceAction({ name, month, amount: next }) : saveCostAction({ kind, name, month, amount: next }));
    setBusy(false);
  }
  return (
    <span className="cc-cost">
      <span aria-hidden="true">₪</span>
      <input
        dir="ltr"
        inputMode="numeric"
        aria-label={price ? `מחיר לליד: ${name}` : `עלות: ${name}`}
        value={v}
        disabled={busy}
        placeholder={placeholder ?? "0"}
        onChange={(e) => setV(e.target.value.replace(/[^\d]/g, ""))}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </span>
  );
}

/** A cost for a campaign or source that brought no leads this month (or is spelled differently in the leads). */
export function AddCost({ kind, month, sources = [] }: { kind: string; month: string; sources?: string[] }) {
  const runner = useRunner();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  // by source: a price for each lead, or a cost for the month
  const [mode, setMode] = useState<"price" | "month">(kind === "source" ? "price" : "month");
  if (!open)
    return (
      <button type="button" className="btn sm cc-add" onClick={() => setOpen(true)}>
        {kind === "campaign" ? "הוספת עלות לקמפיין אחר" : "הוספת מחיר או עלות למקור אחר"}
      </button>
    );
  return (
    <form
      className="cc-add-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        const r = await runner(mode === "price" ? saveLeadPriceAction({ name, month, amount: toAmount(amount) }) : saveCostAction({ kind, name, month, amount: toAmount(amount) }));
        setBusy(false);
        if (r.ok) {
          setName("");
          setAmount("");
          setOpen(false);
        }
      }}
    >
      <label className="fld">
        <span>{kind === "campaign" ? "שם הקמפיין, כמו שהוא מופיע ב-Meta" : "שם המקור"}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} required list={kind === "source" ? "cc-sources" : undefined} />
        {kind === "source" && (
          <datalist id="cc-sources">
            {sources.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        )}
      </label>
      {kind === "source" && (
        <label className="fld">
          <span>מה מזינים</span>
          <select value={mode} onChange={(e) => setMode(e.target.value as "price" | "month")}>
            <option value="price">מחיר לכל ליד</option>
            <option value="month">עלות לכל החודש</option>
          </select>
        </label>
      )}
      <label className="fld">
        <span>{mode === "price" ? "מחיר לליד (₪)" : "עלות בחודש (₪)"}</span>
        <input dir="ltr" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))} required />
      </label>
      <button type="submit" className="btn primary" disabled={busy || !name.trim() || !toAmount(amount)}>
        שמירה
      </button>
      <button type="button" className="btn ghost" onClick={() => setOpen(false)}>
        ביטול
      </button>
    </form>
  );
}
