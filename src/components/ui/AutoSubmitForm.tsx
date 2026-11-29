"use client";

import type { ComponentProps } from "react";

/** A filter form that applies as soon as a choice changes. The "הצגה" button stays, for keyboards and for typed fields. */
export function AutoSubmitForm(props: ComponentProps<"form">) {
  return (
    <form
      {...props}
      onChange={(e) => {
        // a choice from a list, or a whole date, applies at once
        const t = e.target;
        if (t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && t.type === "date" && (t.value === "" || /^\d{4}-\d{2}-\d{2}$/.test(t.value)))) e.currentTarget.requestSubmit();
        props.onChange?.(e);
      }}
    />
  );
}
