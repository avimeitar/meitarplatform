"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";

// The list a client card was opened from (the clients in it, in their order, and its address with the filters),
// kept in this browser (also for a card opened in a new tab) so the card can move to the client before or after
// without going back to the list. A card opened from anywhere else moves within the person's own client list.
const KEY = "meitar.lead-list";
type Stored = { ids: string[]; back: string };

export function rememberLeadList(ids: string[], back: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ids: ids.slice(0, 500), back } satisfies Stored));
  } catch {
    // private browsing: the card simply shows no arrows
  }
}

function readList(): Stored | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null") as Stored | null;
    return v && Array.isArray(v.ids) && typeof v.back === "string" && v.back.startsWith("/") ? v : null;
  } catch {
    return null;
  }
}

/** "לכל הלקוחות" back to the same list and filters, and the previous and next client in it. */
export function LeadNav({ leadId, fallback }: { leadId: string; fallback: { ids: string[]; back: string } }) {
  const router = useRouter();
  const [stored, setStored] = useState<Stored | null>(null);
  useEffect(() => setStored(readList()), [leadId]);
  const list = stored?.ids.includes(leadId) ? stored : fallback.ids.includes(leadId) ? fallback : null;

  const at = list ? list.ids.indexOf(leadId) : -1;
  const prev = at > 0 ? list!.ids[at - 1] : null;
  const next = at >= 0 && at < list!.ids.length - 1 ? list!.ids[at + 1] : null;

  // the arrow keys move too, when the person is not typing
  useEffect(() => {
    if (at < 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (document.querySelector("[role=dialog][aria-modal=true]")) return;
      // right to left: the right arrow is the one before, the left arrow the next
      if (e.key === "ArrowRight" && prev) router.push(`/leads/${prev}`);
      if (e.key === "ArrowLeft" && next) router.push(`/leads/${next}`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, prev, next, router]);

  return (
    <div className="lead-nav">
      <Link className="back" href={at >= 0 ? list!.back : "/leads"}>
        <Icon name="back" />
        {at >= 0 ? "לרשימה" : "לכל הלקוחות"}
      </Link>
      {at >= 0 && list!.ids.length > 1 && (
        <div className="lead-steps" role="group" aria-label="מעבר בין הלקוחות ברשימה">
          {prev ? (
            <Link className="btn sm ghost" href={`/leads/${prev}`} prefetch title="הלקוח הקודם (חץ ימינה)">
              <Icon name="back" />
              הקודם
            </Link>
          ) : (
            <span className="btn sm ghost" aria-disabled="true">
              <Icon name="back" />
              הקודם
            </span>
          )}
          <span className="muted lead-pos">
            {at + 1} מתוך {list!.ids.length}
          </span>
          {next ? (
            <Link className="btn sm ghost" href={`/leads/${next}`} prefetch title="הלקוח הבא (חץ שמאלה)">
              הבא
              <Icon name="back" className="flip" />
            </Link>
          ) : (
            <span className="btn sm ghost" aria-disabled="true">
              הבא
              <Icon name="back" className="flip" />
            </span>
          )}
        </div>
      )}
    </div>
  );
}
