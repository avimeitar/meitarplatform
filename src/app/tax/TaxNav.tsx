"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "/tax", label: "לוח בקרה" },
  { href: "/tax/leads", label: "לידים" },
  { href: "/tax/costs", label: "עלויות" },
  { href: "/tax/connect", label: "חיבור ויבוא" },
];

export function TaxNav() {
  const path = usePathname();
  return (
    <nav className="tx-nav" aria-label="החזרי מס">
      {ITEMS.map((it) => {
        const on = it.href === "/tax" ? path === "/tax" : path.startsWith(it.href);
        return (
          <Link key={it.href} href={it.href} className={on ? "on" : ""} aria-current={on ? "page" : undefined}>
            {it.label}
          </Link>
        );
      })}
    </nav>
  );
}
