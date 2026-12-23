"use client";

import { useLists } from "@/components/ShellData";
import { ST, type LeadStatus } from "@/lib/crm/constants";
import { extraOf } from "@/lib/crm/extraStatus";

/** A client's status: an added one (רשימות והגדרות) shows by its name, in the colour of the built-in one it stands on. */
export function StatusPill({ status, sub }: { status: string; sub?: string | null }) {
  const extra = extraOf(status, sub, useLists().leadExtra);
  const s = ST[status as LeadStatus];
  return <span className={"st-pill " + (s?.c ?? "")}>{extra?.name ?? s?.l ?? status}</span>;
}
