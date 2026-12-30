"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { TAX_SCOPE_COOKIE, TAX_TOPICS, type TaxScope } from "@/lib/taxStatus";

const CHOICES: [TaxScope, string][] = [
  ["all", "הכול"],
  ["refund", TAX_TOPICS.refund],
  ["shevach", TAX_TOPICS.shevach],
];

/** Income tax refunds, capital gains tax, or both: every screen of the tax refunds follows the choice. */
export function ScopeSwitch({ value }: { value: TaxScope }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <div className="tx-scope" role="radiogroup" aria-label="איזה קמפיין" aria-busy={busy}>
      {CHOICES.map(([k, label]) => (
        <button
          key={k}
          type="button"
          role="radio"
          aria-checked={value === k}
          className={value === k ? "on" : ""}
          onClick={() => {
            if (k === value) return;
            document.cookie = `${TAX_SCOPE_COOKIE}=${k}; path=/; max-age=${365 * 86_400}; samesite=lax`;
            start(() => router.refresh());
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
