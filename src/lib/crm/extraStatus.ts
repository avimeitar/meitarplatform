// Statuses a manager adds (רשימות והגדרות), for clients and for meetings. Each one stands on a built-in status, which
// it behaves like everywhere else: reports, the call queue, automations and "open or closed". A lead keeps the built-in
// status in `status` and the added one in `subStatus`; it shows only while the built-in one is still the same.
// Safe for the browser: nothing here touches the database.
import { MEETING_STATES, ST, type LeadStatus, type MeetingStatus } from "./constants";

export type ExtraStatus = { id: string; name: string; base: string };

/** What an added client status can behave like. "נקבעה פגישה" and "אין מענה" follow the meetings and the calls, so not those. */
export const LEAD_BASES: LeadStatus[] = ["new", "process", "resched", "held", "follow", "won", "lost"];
export const LEAD_BASE_HINT: Partial<Record<LeadStatus, string>> = {
  new: "חדש, עוד לא טופל",
  process: "בטיפול (פתוח)",
  resched: "צריך לתאם מחדש (פתוח)",
  held: "אחרי פגישה (פתוח)",
  follow: "המשך טיפול אחרי פגישה (פתוח)",
  won: "נחתמה עסקה (סגור)",
  lost: "לא רלוונטי (סגור)",
};
/** What an added meeting status can behave like. */
export const MEETING_BASES: MeetingStatus[] = ["set", "held", "noshow", "cancel", "resched"];
export const MEETING_BASE_HINT: Record<MeetingStatus, string> = {
  set: "נקבעה, עוד לא התקיימה",
  held: "התקיימה",
  noshow: "לא הגיעו",
  cancel: "בוטלה",
  resched: "לתאם מחדש",
};

/** How an added status travels in forms and filters. */
export const EXTRA = "x:";
export const extraValue = (id: string) => EXTRA + id;
export const extraId = (v: string): string | null => (v.startsWith(EXTRA) ? v.slice(EXTRA.length) : null);

/** The added status in effect: only while the built-in status is still the one it stands on. */
export function extraOf(status: string, sub: string | null | undefined, list: ExtraStatus[]): ExtraStatus | null {
  if (!sub) return null;
  const x = list.find((e) => e.id === sub);
  return x && x.base === status ? x : null;
}

export function leadStatusName(status: string, sub: string | null | undefined, list: ExtraStatus[]): string {
  return extraOf(status, sub, list)?.name ?? ST[status as LeadStatus]?.l ?? status;
}

export const MAX_EXTRA = 30;

/** A list from the settings, cleaned: names up to 30 letters, no two alike, each on a base it may have. */
export function cleanExtras(raw: unknown, bases: readonly string[]): ExtraStatus[] {
  const seen = new Set<string>();
  const out: ExtraStatus[] = [];
  for (const x of Array.isArray(raw) ? raw : []) {
    const r = (x ?? {}) as Partial<ExtraStatus>;
    const name = typeof r.name === "string" ? r.name.replace(/\s+/g, " ").trim().slice(0, 30) : "";
    const id = typeof r.id === "string" && /^[a-z0-9]{4,20}$/.test(r.id) ? r.id : "";
    const base = typeof r.base === "string" && bases.includes(r.base) ? r.base : "";
    if (!name || !id || !base || seen.has(name) || seen.has(id)) continue;
    seen.add(name).add(id);
    out.push({ id, name, base });
    if (out.length >= MAX_EXTRA) break;
  }
  return out;
}

export const meetingBaseName = (s: string) => MEETING_STATES[s as keyof typeof MEETING_STATES]?.l ?? s;
