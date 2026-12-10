// The team screen: every agent with today's numbers, and one agent's page with everything about them.
import { prisma } from "@/lib/db";
import { isMissingExit } from "@/lib/hours";
import { mergeSpans, spanMinutes, spansIn, summarize, type DaySummary } from "@/lib/presence";
import { isSystemAdminRole } from "@/lib/settings";
import type { CurrentUser } from "@/lib/session";
import { OPEN_STATUSES, ST_ORDER, type LeadStatus } from "./constants";
import { addDays, sod } from "./dates";
import { VIEWS } from "./leadViews";
import { performance, type Period, type RepRow, type Tiles } from "./performance";
import { agendaFor, openTaskWhere, queueRows, taskRow, type AgendaItem, type TaskRow } from "./views";

export type TeamRow = {
  id: string;
  name: string;
  roleName: string;
  /** in a shift right now (an open shift that is not a forgotten exit) */
  inShift: boolean;
  shiftStart: string | null;
  open: number;
  untouched: number;
  late: number;
  calls: number;
  answered: number;
  set: number;
  meetingsToday: number;
  lateTasks: number;
  lastActionAt: string | null;
  /** minutes of real work in the system today, and when it was last touched */
  activeMin: number;
  lastTouchAt: string | null;
  /** open clients by level: hot, warm, cold, unknown */
  levels: Record<string, number>;
};

/** The people the team screen is about: agents and sales managers, not system administrators. */
async function teamPeople() {
  const users = await prisma.user.findMany({
    where: { active: true, deletedAt: null },
    orderBy: { name: "asc" },
    select: { id: true, name: true, phoneNumber: true, lastLoginAt: true, autoAssign: true, role: { select: { name: true, locked: true, permissions: true } } },
  });
  return users.filter((u) => !isSystemAdminRole(u.role));
}

// the views' own conditions, so the numbers here are exactly what the leads list shows behind them
const UNTOUCHED = VIEWS.untouched.where;
const LATE = VIEWS.late.where;

export async function teamToday(now = new Date()): Promise<TeamRow[]> {
  const people = await teamPeople();
  if (!people.length) return [];
  const ids = people.map((p) => p.id);
  const today = sod(now);
  const tomorrow = addDays(today, 1);
  const by = <T extends { _count: { _all: number } }>(rows: T[], key: (r: T) => string | null) => {
    const m = new Map<string, number>();
    for (const r of rows) {
      const k = key(r);
      if (k) m.set(k, (m.get(k) ?? 0) + r._count._all);
    }
    return m;
  };
  // the views take a user only for "mine"; these two don't use it
  const self = {} as CurrentUser;
  const [open, untouched, late, calls, set, hosting, setting, lateTasks, shifts, last] = await Promise.all([
    prisma.lead.groupBy({ by: ["ownerId"], where: { ownerId: { in: ids }, status: { in: OPEN_STATUSES } }, _count: { _all: true } }),
    prisma.lead.groupBy({ by: ["ownerId"], where: { AND: [{ ownerId: { in: ids } }, UNTOUCHED(self)] }, _count: { _all: true } }),
    prisma.lead.groupBy({ by: ["ownerId"], where: { AND: [{ ownerId: { in: ids } }, LATE(self)] }, _count: { _all: true } }),
    prisma.activity.groupBy({ by: ["userId", "kind"], where: { userId: { in: ids }, kind: { in: ["call", "miss"] }, createdAt: { gte: today } }, _count: { _all: true } }),
    prisma.meeting.groupBy({ by: ["setById"], where: { setById: { in: ids }, createdAt: { gte: today } }, _count: { _all: true } }),
    // today's meetings: the ones they host or booked, each meeting counted once per person
    prisma.meeting.findMany({ where: { hostId: { in: ids }, startAt: { gte: today, lt: tomorrow }, status: { notIn: ["cancel", "resched"] } }, select: { id: true, hostId: true, setById: true } }),
    prisma.meeting.findMany({ where: { setById: { in: ids }, startAt: { gte: today, lt: tomorrow }, status: { notIn: ["cancel", "resched"] } }, select: { id: true, hostId: true, setById: true } }),
    prisma.task.groupBy({ by: ["userId"], where: { userId: { in: ids }, done: false, dueAt: { lt: today } }, _count: { _all: true } }),
    prisma.workShift.findMany({ where: { userId: { in: ids }, endAt: null }, orderBy: { startAt: "desc" }, select: { userId: true, startAt: true } }),
    prisma.activity.groupBy({ by: ["userId"], where: { userId: { in: ids } }, _max: { createdAt: true } }),
  ]);
  const [touched, levelRows] = await Promise.all([
    spansIn(ids, today, tomorrow),
    prisma.$queryRaw<{ ownerId: string; level: string; n: number }[]>`
      SELECT l."ownerId", COALESCE(s.level, 'unknown') AS level, COUNT(*)::int AS n
      FROM "Lead" l LEFT JOIN "LeadScore" s ON s."leadId" = l.id
      WHERE l."ownerId" = ANY(${ids}) AND l.status = ANY(${OPEN_STATUSES as string[]})
      GROUP BY 1, 2`,
  ]);
  const levelsOf = new Map<string, Record<string, number>>();
  for (const r of levelRows) levelsOf.set(r.ownerId, { ...(levelsOf.get(r.ownerId) ?? {}), [r.level]: r.n });
  const openBy = by(open, (r) => r.ownerId);
  const untouchedBy = by(untouched, (r) => r.ownerId);
  const lateBy = by(late, (r) => r.ownerId);
  const callsBy = by(calls, (r) => r.userId);
  const answeredBy = by(
    calls.filter((c) => c.kind === "call"),
    (r) => r.userId,
  );
  const setBy = by(set, (r) => r.setById);
  const lateTasksBy = by(lateTasks, (r) => r.userId);
  const meetingsToday = new Map<string, Set<string>>();
  for (const m of [...hosting, ...setting]) {
    for (const who of [m.hostId, m.setById]) {
      if (!who || !ids.includes(who)) continue;
      meetingsToday.set(who, (meetingsToday.get(who) ?? new Set()).add(m.id));
    }
  }
  const shiftOf = new Map<string, Date>();
  for (const s of shifts) if (!shiftOf.has(s.userId)) shiftOf.set(s.userId, s.startAt);
  const lastBy = new Map(last.map((l) => [l.userId, l._max.createdAt]));

  return people.map((p) => {
    const start = shiftOf.get(p.id) ?? null;
    const inShift = !!start && !isMissingExit(start, now);
    const lastAt = lastBy.get(p.id) ?? null;
    return {
      id: p.id,
      name: p.name,
      roleName: p.role.name,
      inShift,
      shiftStart: inShift && start ? start.toISOString() : null,
      open: openBy.get(p.id) ?? 0,
      untouched: untouchedBy.get(p.id) ?? 0,
      late: lateBy.get(p.id) ?? 0,
      calls: callsBy.get(p.id) ?? 0,
      answered: answeredBy.get(p.id) ?? 0,
      set: setBy.get(p.id) ?? 0,
      meetingsToday: meetingsToday.get(p.id)?.size ?? 0,
      lateTasks: lateTasksBy.get(p.id) ?? 0,
      lastActionAt: lastAt ? lastAt.toISOString() : null,
      levels: levelsOf.get(p.id) ?? {},
      activeMin: mergeSpans(touched.get(p.id) ?? []).reduce((n, x) => n + spanMinutes(x), 0),
      lastTouchAt: (() => {
        const sp = touched.get(p.id);
        return sp?.length ? new Date(Math.max(...sp.map((x) => x.endAt.getTime())) + 60_000).toISOString() : null;
      })(),
    };
  });
}

export type RecentAction = { id: string; kind: string; text: string; at: string; leadId: string; leadName: string };

export type RepDetail = {
  id: string;
  name: string;
  phone: string | null;
  roleName: string;
  autoAssign: boolean;
  lastLoginAt: string | null;
  today: TeamRow;
  queue: number;
  statuses: { status: LeadStatus; n: number }[];
  perf: RepRow | null;
  tiles: Tiles;
  prev: Tiles;
  agenda: AgendaItem[];
  tasks: TaskRow[];
  recent: RecentAction[];
  /** the chosen day: touches, active time and breaks, and the time in shift that day */
  day: DaySummary & { date: string; shiftMin: number; inShiftNow: boolean };
  /** active minutes in the chosen period */
  periodActiveMin: number;
};

/** One agent: today, their clients by status, the period's numbers, their meetings and tasks, and what they did last. Null when not on the team. */
export async function repDetail(id: string, period: Period, day: Date, now = new Date()): Promise<RepDetail | null> {
  const people = await teamPeople();
  const p = people.find((x) => x.id === id);
  if (!p) return null;
  const dayStart = sod(day);
  const dayEnd = addDays(dayStart, 1);
  const [today, queue, statuses, perf, agenda, tasks, recent, daySpans, periodSpans, shifts] = await Promise.all([
    teamToday(now).then((rows) => rows.find((r) => r.id === id)!),
    queueRows(id),
    prisma.lead.groupBy({ by: ["status"], where: { ownerId: id }, _count: { _all: true } }),
    performance(period, { projectId: null, source: null, repId: id }, now),
    agendaFor({ OR: [{ setById: id }, { hostId: id }] }, now),
    prisma.task.findMany({ where: openTaskWhere({ userId: id }), orderBy: { dueAt: "asc" }, take: 15, include: { lead: { select: { name: true } } } }),
    prisma.activity.findMany({
      where: { userId: id, kind: { in: ["call", "miss", "wa", "status", "meeting", "note"] } },
      orderBy: { createdAt: "desc" },
      take: 12,
      select: { id: true, kind: true, text: true, createdAt: true, leadId: true, lead: { select: { name: true } } },
    }),
    spansIn([id], dayStart, dayEnd),
    spansIn([id], period.cur.start, period.cur.end),
    prisma.workShift.findMany({ where: { userId: id, startAt: { lt: dayEnd }, OR: [{ endAt: null }, { endAt: { gt: dayStart } }] }, select: { startAt: true, endAt: true } }),
  ]);
  // the time in shift that day; a shift still open counts until now (a forgotten exit counts nothing)
  let shiftMin = 0;
  let inShiftNow = false;
  for (const x of shifts) {
    const open = !x.endAt;
    if (open && isMissingExit(x.startAt, now)) continue;
    if (open) inShiftNow = true;
    const from = x.startAt < dayStart ? dayStart : x.startAt;
    const endAt = x.endAt ?? now;
    const to = endAt > dayEnd ? dayEnd : endAt;
    if (to > from) shiftMin += Math.round((to.getTime() - from.getTime()) / 60_000);
  }
  const byStatus = new Map(statuses.map((s) => [s.status, s._count._all]));
  return {
    id: p.id,
    name: p.name,
    phone: p.phoneNumber,
    roleName: p.role.name,
    autoAssign: p.autoAssign,
    lastLoginAt: p.lastLoginAt ? p.lastLoginAt.toISOString() : null,
    today,
    queue: queue.length,
    statuses: ST_ORDER.map((s) => ({ status: s, n: byStatus.get(s) ?? 0 })),
    perf: perf.reps.find((r) => r.id === id) ?? null,
    tiles: perf.tiles,
    prev: perf.prev,
    agenda,
    tasks: tasks.map(taskRow),
    recent: recent.map((a) => ({ id: a.id, kind: a.kind, text: a.text, at: a.createdAt.toISOString(), leadId: a.leadId, leadName: a.lead.name })),
    day: { ...summarize(daySpans.get(id) ?? []), date: dayStart.toISOString(), shiftMin, inShiftNow },
    periodActiveMin: mergeSpans(periodSpans.get(id) ?? []).reduce((n, x) => n + spanMinutes(x), 0),
  };
}
