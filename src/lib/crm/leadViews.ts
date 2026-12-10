// The views and filters of the leads list, shared by the screen and its Excel export, so the file matches what is on screen.
import type { Prisma } from "@/generated/prisma/client";
import { can, isManagement, type CurrentUser } from "@/lib/session";
import { isLeadStatus, OPEN_STATUSES } from "./constants";
import { addDays, monthStart, sod, weekStart } from "./dates";
import { leadScope } from "./views";
import { isScoreLevel } from "./score";

export type LeadView = { key: string; label: string; where: (u: CurrentUser) => Prisma.LeadWhereInput; byNext?: true };

const open = { status: { in: OPEN_STATUSES } };
const tomorrow = () => addDays(sod(new Date()), 1);

/**
 * The built-in views. An agent sees each of them on the clients they manage; a manager sees the whole team
 * (and can narrow it to one client manager with the filter). `byNext` views are ordered by when to call back.
 */
export const VIEWS: Record<string, LeadView> = {
  all: { key: "all", label: "כל הלקוחות", where: () => ({}) },
  unassigned: { key: "unassigned", label: "לא שויכו", where: () => ({ ownerId: null }) },
  // like the call queue: new clients, and open ones whose time has come or that have no date set
  today: {
    key: "today",
    label: "לטפל היום",
    byNext: true,
    where: () => ({ OR: [{ status: "new" }, { status: { in: OPEN_STATUSES.filter((s) => s !== "new" && s !== "meet") }, OR: [{ nextAt: { lt: tomorrow() } }, { nextAt: null }] }] }),
  },
  // the last calls went unanswered (an answered call starts the count again)
  missed: { key: "missed", label: "שיחות שלא נענו", byNext: true, where: () => ({ ...open, attempts: { gte: 1 } }) },
  untouched: { key: "untouched", label: "חדשים שעוד לא טופלו", where: () => ({ status: "new", attempts: 0, activities: { none: { kind: { in: ["call", "miss"] } } } }) },
  late: { key: "late", label: "באיחור", byNext: true, where: () => ({ ...open, nextAt: { lt: sod(new Date()) } }) },
  calltoday: { key: "calltoday", label: "לחזור היום", byNext: true, where: () => ({ ...open, nextAt: { gte: sod(new Date()), lt: tomorrow() } }) },
  calltomorrow: { key: "calltomorrow", label: "לחזור מחר", byNext: true, where: () => ({ ...open, nextAt: { gte: tomorrow(), lt: addDays(tomorrow(), 1) } }) },
  meet: { key: "meet", label: "פגישה קרובה", where: () => ({ meetings: { some: { status: "set", startAt: { gte: new Date() } } } }) },
  follow: { key: "follow", label: "המשך טיפול לאחר פגישה", byNext: true, where: () => ({ status: { in: ["held", "follow"] } }) },
  resched: { key: "resched", label: "לתאם מחדש", byNext: true, where: () => ({ status: "resched" }) },
  won: { key: "won", label: "נחתמה עסקה", where: () => ({ status: "won" }) },
  lost: { key: "lost", label: "לא רלוונטי", where: () => ({ status: "lost" }) },
  mine: { key: "mine", label: "הלקוחות שלי", where: (u) => ({ ownerId: u.id }) },
};
const SHARED_VIEWS = ["today", "missed", "untouched", "late", "calltoday", "calltomorrow", "meet", "follow", "resched", "won", "lost", "mine"];
const AGENT_VIEWS = SHARED_VIEWS;
const MANAGER_VIEWS = ["all", "unassigned", ...SHARED_VIEWS];
/** Old addresses (bookmarks, links) keep working. */
const RENAMED: Record<string, string> = { noans: "missed", new: "untouched" };

/** How the list is ordered. Each column of the list sorts both ways: "name" is א→ת, "name_desc" ת→א. */
export const SORTS: Record<string, string> = {
  new: "החדשים קודם",
  old: "הוותיקים קודם",
  next: "לפי מתי לחזור",
  next_desc: "מתי לחזור, המאוחרים קודם",
  level: "לפי רמה, החמים קודם",
  level_desc: "לפי רמה, הקרים קודם",
  name: "לפי שם, א׳–ת׳",
  name_desc: "לפי שם, ת׳–א׳",
  phone: "לפי טלפון",
  phone_desc: "לפי טלפון, מהסוף",
  email: "לפי אימייל",
  email_desc: "לפי אימייל, מהסוף",
  source: "לפי מקור הגעה, א׳–ת׳",
  source_desc: "לפי מקור הגעה, ת׳–א׳",
  project: "לפי פרויקט, א׳–ת׳",
  project_desc: "לפי פרויקט, ת׳–א׳",
  status: "לפי סטטוס",
  status_desc: "לפי סטטוס, הפוך",
  owner: "לפי מנהל לקוח, א׳–ת׳",
  owner_desc: "לפי מנהל לקוח, ת׳–א׳",
};

/** The list's columns that sort, and the order of the first click: names from א, dates from the newest. */
export const COLUMN_SORTS: Record<string, { first: string; second: string }> = {
  name: { first: "name", second: "name_desc" },
  phone: { first: "phone", second: "phone_desc" },
  created: { first: "new", second: "old" },
  source: { first: "source", second: "source_desc" },
  project: { first: "project", second: "project_desc" },
  status: { first: "status", second: "status_desc" },
  owner: { first: "owner", second: "owner_desc" },
  next: { first: "next", second: "next_desc" },
  level: { first: "level", second: "level_desc" },
};

/** The sort in use: the one chosen, or the view's own. */
export function sortKey(sort: string | undefined, view: LeadView, searching: boolean): string {
  return sort && SORTS[sort] ? sort : view.byNext && !searching ? "next" : "new";
}

export function leadOrder(sort: string | undefined, view: LeadView, searching: boolean): Prisma.LeadOrderByWithRelationInput[] {
  const key = sortKey(sort, view, searching);
  const desc = key.endsWith("_desc");
  const dir = desc ? "desc" : "asc";
  // the same order every time for equal values: the newest first
  const then: Prisma.LeadOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];
  switch (key.replace(/_desc$/, "")) {
    case "new":
      return then;
    case "old":
      return [{ createdAt: "asc" }, { id: "asc" }];
    case "next":
      return [{ nextAt: { sort: dir, nulls: "last" } }, ...then];
    case "name":
      return [{ name: dir }, ...then];
    case "phone":
      return [{ phone: dir }, ...then];
    case "email":
      return [{ email: { sort: dir, nulls: "last" } }, ...then];
    case "source":
      return [{ source: dir }, ...then];
    case "project":
      return [{ project: { name: dir } }, ...then];
    case "status":
      return [{ status: dir }, ...then];
    case "owner":
      return [{ owner: { name: dir } }, ...then];
    // the hottest first, then the closed and the ones with no level yet
    case "level":
      return [{ score: { points: desc ? "asc" : "desc" } }, ...then];
  }
  return then;
}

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
export const FILTER_KEYS = ["project", "source", "status", "owner", "when", "from", "to", "next", "reason", "campaign", "tries", "meeting", "consent", "email", "level"] as const;
/** What a saved view keeps: the built-in view it starts from, the filters, and the order. */
export const VIEW_KEYS = ["view", ...FILTER_KEYS, "sort"] as const;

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
  // the client's level; "not enough yet" also takes the ones not scored yet
  if (sp.level && isScoreLevel(sp.level)) filters.push(sp.level === "unknown" ? { status: { in: OPEN_STATUSES }, OR: [{ score: null }, { score: { level: "unknown" } }] } : { score: { level: sp.level } });
  if (sp.email === "yes") filters.push({ email: { not: null } });
  else if (sp.email === "no") filters.push({ email: null });
  return filters;
}

/** The client's level is for system administrators only: for anyone else its filter and its order are dropped. */
export function withoutLevel(sp: Params): Params {
  return { ...sp, level: undefined, sort: sp.sort?.startsWith("level") ? undefined : sp.sort };
}

/** Which view is shown, the search, the filters, and the query for the rows. */
export function leadsQuery(u: CurrentUser, given: Params) {
  const sp = isManagement(u) ? given : withoutLevel(given);
  const manager = can(u, "leads.assign");
  const viewKeys = (manager ? MANAGER_VIEWS : AGENT_VIEWS).filter((k) => k !== "all" || can(u, "leads.view_all"));
  const asked = RENAMED[sp.view ?? ""] ?? sp.view ?? "";
  const view = VIEWS[asked] && viewKeys.includes(asked) ? VIEWS[asked] : VIEWS[manager ? "all" : "mine"];
  const q = (sp.q ?? "").trim().slice(0, 60);
  const filters = leadFilters(sp, manager);
  // an agent's views and filters are on the clients they manage
  if (!manager) filters.push({ ownerId: u.id });
  const scope = leadScope(u);
  let where: Prisma.LeadWhereInput;
  if (q) {
    // a search looks through every lead this person may see
    const digits = q.replace(/\D/g, "").replace(/^0/, "");
    where = { AND: [scope, { OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }, ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : [])] }] };
  } else where = { AND: [scope, view.where(u), ...filters] };
  return { manager, viewKeys, view, q, filters, scope, where, orderBy: leadOrder(sp.sort, view, !!q) };
}
