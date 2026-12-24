"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/components/Icon";

/**
 * A filter that takes several values: the chosen ones show as chips, and a list with check boxes picks them. In a
 * filter form (with a name) it keeps them in a hidden field as "a,b" and applies them when the list closes or a chip
 * is removed; with onChange it tells that instead.
 */
export function MultiPick({
  label,
  name,
  options,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  name?: string;
  options: [string, string][];
  value: string[];
  placeholder: string;
  onChange?: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<string[]>(value);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const hidden = useRef<HTMLInputElement>(null);
  const popId = useId();
  const labelOf = new Map(options);
  const shown = open ? sel : value;
  // the order of the list; a value that is no longer on it still shows, as it is
  const chips = [...options.filter(([v]) => shown.includes(v)).map(([v]) => v), ...shown.filter((v) => !labelOf.has(v))];
  const term = q.trim();
  const list = term ? options.filter(([, l]) => l.includes(term)) : options;

  function commit(next: string[]) {
    if (next.join(",") === value.join(",")) return;
    if (onChange) onChange(next);
    else if (hidden.current) {
      hidden.current.value = next.join(",");
      hidden.current.form?.requestSubmit();
    }
  }
  function close() {
    setOpen(false);
    setQ("");
    commit(sel);
  }

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  });

  return (
    <div className="fmulti" ref={box}>
      <span>{label}</span>
      {name && <input ref={hidden} type="hidden" name={name} defaultValue={value.join(",")} />}
      <div
        className="fmulti-box"
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest(".fchip button")) {
            if (open) close();
            else {
              setSel(value);
              setOpen(true);
            }
          }
        }}
      >
        {chips.map((v) => (
          <span key={v} className="fchip">
            {labelOf.get(v) ?? v}
            <button
              type="button"
              aria-label={`הסרת ${labelOf.get(v) ?? v}`}
              onClick={() => {
                const next = shown.filter((x) => x !== v);
                if (open) setSel(next);
                else commit(next);
              }}
            >
              <Icon name="x" />
            </button>
          </span>
        ))}
        <button type="button" className="fmulti-btn" aria-expanded={open} aria-controls={open ? popId : undefined} aria-label={chips.length ? `${label}: שינוי הבחירה` : `${label}: ${placeholder}`}>
          {!chips.length && <span className="fph">{placeholder}</span>}
        </button>
      </div>
      {open && (
        <div className="fmulti-pop" id={popId} role="group" aria-label={label}>
          {options.length > 10 && (
            <input
              className="fmulti-q"
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                // Enter applies the choice, rather than sending the form with the one from before
                if (e.key === "Enter") {
                  e.preventDefault();
                  close();
                }
              }}
              placeholder="חיפוש ברשימה"
              aria-label={`חיפוש ב${label}`}
              autoFocus
            />
          )}
          <div className="fmulti-list">
            {list.map(([v, l]) => (
              <label key={v}>
                <input type="checkbox" value={v} checked={sel.includes(v)} onChange={(e) => setSel((s) => (e.target.checked ? [...s, v] : s.filter((x) => x !== v)))} />
                {l}
              </label>
            ))}
            {!list.length && <p className="muted fmulti-none">אין התאמות</p>}
          </div>
          <footer>
            <button type="button" className="link" onClick={() => setSel([])} disabled={!sel.length}>
              ניקוי
            </button>
            <button type="button" className="btn sm" onClick={close}>
              {sel.join(",") === value.join(",") ? "סגירה" : onChange ? "אישור" : "הצגה"}
            </button>
          </footer>
        </div>
      )}
    </div>
  );
}
