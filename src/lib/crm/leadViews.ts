// The views and filters of the leads list, shared by the screen and its Excel export, so the file matches what is on screen.
import type { Prisma } from "@/generated/prisma/client";
import { can, type CurrentUser } from "@/lib/session";
import { isLeadStatus, OPEN_STATUSES } from "./constants";
import { addDays, monthStart, sod, weekStart } from "./dates";
import { leadScope } from "./views";

export type LeadView = { key: string; label: string; where: (u: CurrentUser) => Prisma.LeadWhereInput };

export const VIEWS: Record<string, LeadView> = {
  // like the call queue: new leads, and open leads whose time has come or that have no date set
  today: {
    key: "today",
    label: "לטפל היום",
    where: (u) => ({ ownerId: u.id, OR: [{ status: "new" }, { status: { in: OPEN_STATUSES.filter((s) => s !== "new" && s !== "meet") }, OR: [{ nextAt: { lt: addDays(sod(new Date()), 1) } }, { nextAt: null }] }] }),
  },
  mine: { key: "mine", label: "הלקוחות שלי", where: (u) => ({ ownerId: u.id }) },
  all: { key: "all", label: "כל הלקוחות", where: () => ({}) },
  new: { key: "new", label: "חדשים", where: () => ({ status: "new" }) },
  unassigned: { key: "unassigned", label: "לא שויכו", where: () => ({ ownerId: null }) },
  noans: { key: "noans", label: "אין מענה", where: () => ({ status: "noans" }) },
  meet: { key: "meet", label: "נקבעה פגישה", where: () => ({ status: "meet" }) },
  resched: { key: "resched", label: "לתאם מחדש", where: () => ({ status: "resched" }) },
  follow: { key: "follow", label: "אחרי פגישה", where: () => ({ status: { in: ["held", "follow"] } }) },
  won: { key: "won", label: "נחתמו", where: () => ({ status: "won" }) },
  lost: { key: "lost", label: "לא רלוונטי", where: () => ({ status: "lost" }) },
};
const AGENT_VIEWS = ["today", "mine", "new", "resched", "all"];
const MANAGER_VIEWS = ["all", "new", "unassigned", "noans", "meet", "resched", "follow", "won", "lost"];

type Params = Record<string, string | undefined>;

/** "2026-11-01" → that day at 00:00 (Israel time); anything else → null. */
function day(s: string | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? "");
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getDate() === +m[3] ? d : null;
}

// ---------------------------------------------------------------- the filters

/** Every filter the clients list knows, as it appears in the address. The screen and its Excel export share them. */
export const FILTER_KEYS = ["project", "source", "status", "owner", "when", "from", "to", "next", "reason", "campaign", "tries", "meeting", "consent", "email"] as const;

/** When the client came in: quick choices, or "טווח אחר" with two dates. */
export const WHEN: Record<string, string> = { today: "היום", yesterday: "אתמול", week: "השבוע", d7: "7 הימים האחרונים", month: "החודש", lmonth: "החודש שעבר", d30: "30 הימים האחרונים", d90: "90 הימים האחרונים", custom: "טווח אחר" };
/** When to call back (open clients only). */
export const NEXT: Record<string, string> = { late: "באיחור", today: "היום", tomorrow: "מחר", week: "השבוע", none: "בלי תאריך" };
export const TRIES: Record<string, string> = { "1": "שיחה אחת לפחות", "3": "3 ומעלה", "5": "5 ומעלה" };
export const MEETING: Record<string, string> = { upcoming: "יש פגישה קרובה", held: "הייתה פגישה", none: "בלי פגישות" };
export const YES_NO: Record<string, string> = { yes: "כן", no: "לא" };

/** Leads that came in between two days, both included: a quick choice (?when=week) or two dates (?from=2026-11-01&to=2026-11-08). */
export function createdRange(sp: Params, now = new Date()): { from: Date | null; to: Date | null } {
  const today = sod(now);
  switch (sp.when) {
    case "today":
      return { from: today, to: today };
    case "yesterday":
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case "week":
      return { from: weekStart(now), to: today };
    case "d7":
      return { from: addDays(today, -6), to: today };
    case "month":
      return { from: monthStart(now), to: today };
    case "lmonth": {
      const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      return { from: first, to: addDays(monthStart(now), -1) };
    }
    case "d30":
      return { from: addDays(today, -29), to: today };
    case "d90":
      return { from: addDays(today, -89), to: today };
  }
  return { from: day(sp.from), to: day(sp.to) };
}

/** The filters in the address, as conditions on the clients. Unknown values are left out. */
export function leadFilters(sp: Params, manager: boolean, now = new Date()): Prisma.LeadWhereInput[] {
  const filters: Prisma.LeadWhereInput[] = [];
  if (sp.project) filters.push(sp.project === "none" ? { projectId: null } : { projectId: sp.project });
  if (sp.source) filters.push({ source: sp.source });
  if (sp.status && isLeadStatus(sp.status)) filters.push({ status: sp.status });
  // by client manager: managers only
  if (sp.owner && manager) filters.push(sp.owner === "none" ? { ownerId: null } : { ownerId: sp.owner });
  const range = createdRange(sp, now);
  if (range.from || range.to) filters.push({ createdAt: { ...(range.from ? { gte: range.from } : {}), ...(range.to ? { lt: addDays(range.to, 1) } : {}) } });
  const today = sod(now);
  const open = { status: { in: OPEN_STATUSES } };
  if (sp.next === "late") filters.push({ ...open, nextAt: { lt: today } });
  else if (sp.next === "today") filters.push({ ...open, nextAt: { gte: today, lt: addDays(today, 1) } });
  else if (sp.next === "tomorrow") filters.push({ ...open, nextAt: { gte: addDays(today, 1), lt: addDays(today, 2) } });
  else if (sp.next === "week") filters.push({ ...open, nextAt: { gte: today, lt: addDays(weekStart(now), 7) } });
  else if (sp.next === "none") filters.push({ ...open, nextAt: null });
  if (sp.reason) filters.push({ status: "lost", lostReason: sp.reason });
  if (sp.campaign) filters.push({ inquiries: { some: { campaign: sp.campaign } } });
  if (sp.tries && TRIES[sp.tries]) filters.push({ attempts: { gte: Number(sp.tries) } });
  if (sp.meeting === "upcoming") filters.push({ meetings: { some: { status: "set", startAt: { gte: now } } } });
  else if (sp.meeting === "held") filters.push({ meetings: { some: { status: "held" } } });
  else if (sp.meeting === "none") filters.push({ meetings: { none: {} } });
  if (sp.consent === "yes") filters.push({ consent: true });
  else if (sp.consent === "no") filters.push({ consent: false });
  if (sp.email === "yes") filters.push({ email: { not: null } });
  else if (sp.email === "no") filters.push({ email: null });
  return filters;
}

/** Which view is shown, the search, the filters, and the query for the rows. */
export function leadsQuery(u: CurrentUser, sp: Params) {
  const manager = can(u, "leads.assign");
  const viewKeys = (manager ? MANAGER_VIEWS : AGENT_VIEWS).filter((k) => k !== "all" || can(u, "leads.view_all"));
  const view = VIEWS[sp.view ?? ""] && viewKeys.includes(sp.view ?? "") ? VIEWS[sp.view as string] : VIEWS[manager ? "all" : "mine"];
  const q = (sp.q ?? "").trim().slice(0, 60);
  const filters = leadFilters(sp, manager);
  // an agent filters the clients they manage
  if (!manager && filters.length) filters.push({ ownerId: u.id });
  const scope = leadScope(u);
  let where: Prisma.LeadWhereInput;
  if (q) {
    // a search looks through every lead this person may see
    const digits = q.replace(/\D/g, "").replace(/^0/, "");
    where = { AND: [scope, { OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }, ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : [])] }] };
  } else where = { AND: [scope, view.where(u), ...filters] };
  return { manager, viewKeys, view, q, filters, scope, where };
}
