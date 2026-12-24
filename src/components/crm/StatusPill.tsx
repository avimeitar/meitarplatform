"use client";

import { useLists } from "@/components/ShellData";
import { ST, type LeadStatus } from "@/lib/crm/constants";
import { confDay, CONF_LABEL } from "@/lib/crm/confirm";
import { extraOf } from "@/lib/crm/extraStatus";

/** A client's status: an added one (רשימות והגדרות) shows by its name, in the colour of the built-in one it stands on. */
export function StatusPill({ status, sub, conf }: { status: string; sub?: string | null; conf?: string | null }) {
  const extra = extraOf(status, sub, useLists().leadExtra);
  const s = ST[status as LeadStatus];
  // a meeting today or tomorrow whose arrival was confirmed
  const c = status === "meet" ? confDay(conf) : null;
  if (c) return <span className="st-pill m-ok">{CONF_LABEL[c]}</span>;
  return <span className={"st-pill " + (s?.c ?? "")}>{extra?.name ?? s?.l ?? status}</span>;
}
