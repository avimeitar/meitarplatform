"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import type { ActionResult } from "@/lib/action";
import { newVersionUp, VERSION_CHECK } from "@/components/VersionWatch";
import { useToast } from "./Overlays";

/** what is said when an action could not reach the server at all */
export const STALE = "לא הצלחנו לשמור: אין חיבור, או שהמערכת התעדכנה מאז שהמסך נפתח. מה שכתבתם נשמר במסך. רעננו את הדף (F5) ונסו שוב.";

export const UPDATED = "לא נשמר: המערכת עודכנה בזמן שהמסך היה פתוח. צריך לרענן את הדף (F5) ולנסות שוב.";

/** Runs a server action, shows what happened (with undo when possible) and refreshes the screen. */
export function useRunner() {
  const router = useRouter();
  const toast = useToast();
  return useCallback(
    async <T,>(p: Promise<ActionResult<T>>, opts: { quiet?: boolean } = {}): Promise<ActionResult<T>> => {
      // the request itself failed: no connection, or the system was updated since the page opened
      const r: ActionResult<T> = await p.catch(async () => {
        // a new version went up since the screen opened: say so, and let VersionWatch refresh or offer to
        if (await newVersionUp()) {
          window.dispatchEvent(new Event(VERSION_CHECK));
          return { ok: false as const, error: UPDATED };
        }
        return { ok: false as const, error: STALE };
      });
      if (r.ok) {
        if (!opts.quiet) toast(r.message ?? "נשמר", { undoId: r.undoId });
        router.refresh();
      } else toast(r.error, { error: true });
      return r;
    },
    [router, toast],
  );
}
