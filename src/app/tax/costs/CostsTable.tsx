"use client";

import { useState } from "react";
import { setTaxCampaignTypeAction, setTaxCostAction } from "@/app/actions/tax";
import { TAX_TYPE_KEYS, TAX_TYPES, type TaxType } from "@/lib/taxTypeNames";
import { useRunner } from "@/components/ui/useRunner";

type Row = { name: string; leads: number; cost: number | null; meta?: boolean; type: TaxType };

function CostRow({ month, r }: { month: string; r: Row }) {
  const runner = useRunner();
  const [v, setV] = useState(r.cost?.toString() ?? "");
  const changed = v !== (r.cost?.toString() ?? "");
  const n = Number(v.replace(/[,₪\s]/g, ""));
  return (
    <tr>
      <td>
        {r.name}
        {r.meta && (
          <span className="tx-src" title="נמשך מפייסבוק. אפשר לשנות, אבל המשיכה הבאה תחליף את הסכום">
            מפייסבוק
          </span>
        )}
      </td>
      <td>
        <select className="tx-type" value={r.type} aria-label={`סוג ${r.name}`} onChange={(e) => runner(setTaxCampaignTypeAction(r.name, e.target.value))}>
          {TAX_TYPE_KEYS.map((k) => (
            <option key={k} value={k}>
              {TAX_TYPES[k]}
            </option>
          ))}
        </select>
      </td>
      <td className="n">{r.leads}</td>
      <td className="n">
        <input inputMode="numeric" value={v} onChange={(e) => setV(e.target.value)} aria-label={`עלות ${r.name}`} style={{ width: 120, textAlign: "end" }} placeholder="₪" />
      </td>
      <td className="n">{v && n > 0 && r.leads ? "₪" + Math.round(n / r.leads).toLocaleString("he-IL") : "—"}</td>
      <td>
        <button type="button" className="tx-btn sm em" disabled={!changed} onClick={() => runner(setTaxCostAction(r.name, month, v || null))}>
          שמירה
        </button>
      </td>
    </tr>
  );
}

export function CostsTable({ month, rows }: { month: string; rows: Row[] }) {
  const runner = useRunner();
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  return (
    <div className="tx-card">
      {rows.length ? (
        <div className="tx-scroll">
          <table className="tx-table">
            <thead>
              <tr>
                <th>קמפיין</th>
                <th>סוג</th>
                <th className="n">לידים</th>
                <th className="n">עלות החודש</th>
                <th className="n">עלות לליד</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <CostRow key={r.name + month} month={month} r={r} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="tx-empty">עוד אין קמפיינים בחודש הזה.</p>
      )}
      <form
        className="tx-row"
        style={{ marginTop: 16 }}
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await runner(setTaxCostAction(name, month, amount));
          if (r.ok) {
            setName("");
            setAmount("");
          }
        }}
      >
        <label className="tx-f">
          קמפיין שעוד אין לו לידים
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label className="tx-f">
          עלות (₪)
          <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </label>
        <button className="tx-btn" type="submit">
          הוספה
        </button>
      </form>
    </div>
  );
}
