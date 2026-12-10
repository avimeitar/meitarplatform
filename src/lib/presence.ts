// Active time in the system: the browser reports the minutes in which someone touched the system (a key, a tap,
// a click, scrolling). Touches up to GAP_MIN apart are one stretch of work; a longer pause is a break.
// Reading a card or a short call without touching anything fits in the gap; a long phone call shows as a break.
import { prisma } from "./db";

export const MIN_MS = 60_000;
/** The longest pause, in minutes, that still counts as working. Longer is a break. */
export const GAP_MIN = 5;
/** Two touched minutes this far apart or less are one stretch: at most GAP_MIN whole minutes without a touch between them. */
const JOIN_MS = (GAP_MIN + 1) * MIN_MS;
/** How far back a report may reach: a tab that was asleep sends what it held when it wakes, but not hours later. */
const LATE_MS = 15 * MIN_MS;

export type Span = { startAt: Date; endAt: Date };

/** Keeps the touched minutes, extending the person's last span or starting a new one. */
export async function recordTouches(userId: string, times: unknown, now = new Date()): Promise<number> {
  if (!Array.isArray(times)) return 0;
  const minutes = [
    ...new Set(
      times
        .slice(0, 60)
        .map((t) => (typeof t === "number" && Number.isFinite(t) ? Math.floor(t / MIN_MS) * MIN_MS : NaN))
        .filter((t) => t >= now.getTime() - LATE_MS && t <= now.getTime() + MIN_MS),
    ),
  ].sort((a, b) => a - b);
  if (!minutes.length) return 0;
  const last = await prisma.activeSpan.findFirst({ where: { userId }, orderBy: { endAt: "desc" } });
  let cur = last ? { id: last.id as string | null, start: last.startAt.getTime(), end: last.endAt.getTime(), dirty: false } : null;
  const writes: Promise<unknown>[] = [];
  const save = () => {
    if (!cur || !cur.dirty) return;
    const data = { startAt: new Date(cur.start), endAt: new Date(cur.end) };
    writes.push(cur.id ? prisma.activeSpan.update({ where: { id: cur.id }, data }) : prisma.activeSpan.create({ data: { userId, ...data } }));
  };
  for (const t of minutes) {
    // already covered (another tab, or a repeat)
    if (cur && t >= cur.start && t <= cur.end) continue;
    if (cur && t > cur.end && t - cur.end <= JOIN_MS) {
      cur.end = t;
      cur.dirty = true;
      continue;
    }
    // an older minute inside a break, from a tab that was late: it doesn't move anything
    if (cur && t < cur.start) continue;
    save();
    cur = { id: null, start: t, end: t, dirty: true };
  }
  save();
  await Promise.all(writes);
  return minutes.length;
}

/** Spans that overlap or are within the gap become one, so two tabs or two devices never count twice. */
export function mergeSpans(spans: Span[]): Span[] {
  const s = [...spans].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  const out: Span[] = [];
  for (const x of s) {
    const prev = out[out.length - 1];
    if (prev && x.startAt.getTime() - prev.endAt.getTime() <= JOIN_MS) {
      if (x.endAt > prev.endAt) prev.endAt = x.endAt;
    } else out.push({ startAt: new Date(x.startAt), endAt: new Date(x.endAt) });
  }
  return out;
}

/** A span's minutes: from its first touched minute to the end of its last one. */
export const spanMinutes = (s: Span) => Math.round((s.endAt.getTime() - s.startAt.getTime()) / MIN_MS) + 1;

export type Break = { from: string; to: string; minutes: number };
export type DaySummary = {
  first: string | null;
  last: string | null;
  activeMin: number;
  breaks: Break[];
  breakMin: number;
  longestBreakMin: number;
  spans: { from: string; to: string; minutes: number }[];
};

/** One day: when the first and last touch were, the active minutes, and every break longer than the gap. */
export function summarize(spans: Span[]): DaySummary {
  const m = mergeSpans(spans);
  const breaks: Break[] = [];
  for (let i = 1; i < m.length; i++) {
    // a break starts when the minute of the last touch ends
    const from = new Date(m[i - 1].endAt.getTime() + MIN_MS);
    const to = m[i].startAt;
    breaks.push({ from: from.toISOString(), to: to.toISOString(), minutes: Math.round((to.getTime() - from.getTime()) / MIN_MS) });
  }
  return {
    first: m[0]?.startAt.toISOString() ?? null,
    last: m.length ? new Date(m[m.length - 1].endAt.getTime() + MIN_MS).toISOString() : null,
    activeMin: m.reduce((n, s) => n + spanMinutes(s), 0),
    breaks,
    breakMin: breaks.reduce((n, b) => n + b.minutes, 0),
    longestBreakMin: breaks.reduce((n, b) => Math.max(n, b.minutes), 0),
    spans: m.map((s) => ({ from: s.startAt.toISOString(), to: new Date(s.endAt.getTime() + MIN_MS).toISOString(), minutes: spanMinutes(s) })),
  };
}

/** Spans of these people that touch [start, end), cut to it. */
export async function spansIn(userIds: string[], start: Date, end: Date): Promise<Map<string, Span[]>> {
  const rows = await prisma.activeSpan.findMany({
    where: { userId: { in: userIds }, endAt: { gte: start }, startAt: { lt: end } },
    orderBy: { startAt: "asc" },
    select: { userId: true, startAt: true, endAt: true },
  });
  const by = new Map<string, Span[]>();
  const lastMinute = new Date(end.getTime() - MIN_MS);
  for (const r of rows) {
    const s = { startAt: r.startAt < start ? start : r.startAt, endAt: r.endAt > lastMinute ? lastMinute : r.endAt };
    by.set(r.userId, [...(by.get(r.userId) ?? []), s]);
  }
  return by;
}

/** Active minutes per person in [start, end). */
export async function activeMinutes(userIds: string[], start: Date, end: Date): Promise<Map<string, number>> {
  const by = await spansIn(userIds, start, end);
  return new Map([...by].map(([id, spans]) => [id, mergeSpans(spans).reduce((n, s) => n + spanMinutes(s), 0)]));
}

/** "3:05 ש׳" / "45 דק׳" */
export function fmtActive(min: number): string {
  if (min < 60) return `${min} דק׳`;
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")} ש׳`;
}
