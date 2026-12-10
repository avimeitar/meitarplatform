import Link from "next/link";

/** For each column that sorts: where a click on its name leads, and the order it shows now (if any). */
export type ColumnSorts = Record<string, { href: string; on: "asc" | "desc" | null; next: string }>;

/** A column name that sorts the list when clicked, with an arrow on the column the list is sorted by. */
export function SortTh({ col, sorts, children, className }: { col: string; sorts: ColumnSorts; children: string; className?: string }) {
  const s = sorts[col];
  if (!s)
    return (
      <th data-col={col} className={className}>
        {children}
      </th>
    );
  return (
    <th data-col={col} className={className} aria-sort={s.on === "asc" ? "ascending" : s.on === "desc" ? "descending" : undefined}>
      <Link className={"th-sort" + (s.on ? " on" : "")} href={s.href} scroll={false} title={s.next} aria-label={`${children}: ${s.next}`}>
        {children}
        <span className="arr" aria-hidden="true">
          {s.on === "asc" ? "▲" : s.on === "desc" ? "▼" : "↕"}
        </span>
      </Link>
    </th>
  );
}
