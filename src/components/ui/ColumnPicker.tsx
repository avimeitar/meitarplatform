"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { columnsCookie } from "@/lib/columns-shared";

/** A column a person can show or hide. A fixed one (the name) always shows. */
export type PickColumn = { key: string; label: string; fixed?: boolean };

/**
 * "עמודות": which columns the list shows. The table carries data-cols={table}, and each of its cells data-col={key};
 * a hidden column's cells are hidden with a rule written here, so a server-rendered table needs no change of its own.
 */
export function ColumnPicker({ table, columns, hidden: initial, defaults = [] }: { table: string; columns: PickColumn[]; hidden: string[]; defaults?: string[] }) {
  const [hidden, setHidden] = useState(initial);
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => setHidden(initial), [initial.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  // a click outside closes it
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (box.current?.open && !box.current.contains(e.target as Node)) box.current.open = false;
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);

  const save = (next: string[]) => {
    setHidden(next);
    document.cookie = `${columnsCookie(table)}=${encodeURIComponent(next.join(","))}; path=/; max-age=31536000; samesite=lax`;
  };
  const toggle = (key: string) => save(hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key]);
  const off = columns.filter((c) => !c.fixed && hidden.includes(c.key));
  const css = off.map((c) => `[data-cols="${table}"] [data-col="${c.key}"]{display:none}`).join("\n");

  return (
    <>
      {css && <style>{css}</style>}
      <details className="colpick" ref={box}>
        <summary className={"filter" + (off.length ? " on" : "")}>
          <Icon name="layout" />
          עמודות{off.length ? ` (${columns.length - off.length}/${columns.length})` : ""}
        </summary>
        <div className="colpick-pop" role="group" aria-label="אילו עמודות להציג">
          <p>מה יוצג ברשימה</p>
          {columns.map((c) => (
            <label key={c.key} className={"colpick-row" + (c.fixed ? " fixed" : "")}>
              <input type="checkbox" checked={c.fixed || !hidden.includes(c.key)} disabled={c.fixed} onChange={() => toggle(c.key)} />
              {c.label}
            </label>
          ))}
          <div className="colpick-foot">
            <button type="button" className="btn sm ghost" onClick={() => save(columns.filter((c) => !c.fixed).map((c) => c.key))}>
              רק השם
            </button>
            <button type="button" className="btn sm ghost" onClick={() => save([])}>
              הכול
            </button>
            <button type="button" className="btn sm ghost" onClick={() => save(defaults)}>
              ברירת מחדל
            </button>
          </div>
        </div>
      </details>
    </>
  );
}
