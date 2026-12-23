// "מאושר להיום" and "מאושר למחר": a meeting whose arrival was confirmed, by the day it is on. A client with such a
// meeting shows it as their status too. Nothing is stored for it: it is the meeting's date and its confirmation,
// so tomorrow's confirmed meeting reads "מאושר להיום" when the day comes. Safe for the browser.
import { addDays, sod } from "./dates";

export type ConfDay = "today" | "tomorrow";
export const CONF_LABEL: Record<ConfDay, string> = { today: "מאושר להיום", tomorrow: "מאושר למחר" };

export function confDay(start: Date | string | null | undefined, now = new Date()): ConfDay | null {
  if (!start) return null;
  const d = sod(new Date(start)).getTime();
  const t = sod(now);
  if (d === t.getTime()) return "today";
  if (d === addDays(t, 1).getTime()) return "tomorrow";
  return null;
}

/** The confirmed meetings that count: still set, confirmed, from the start of today to the end of tomorrow. */
export function confirmedSoon(now = new Date()) {
  const t = sod(now);
  return { status: "set", confirmed: true, startAt: { gte: t, lt: addDays(t, 2) } };
}

/** For a status filter: "c:today" and "c:tomorrow". */
export const CONF_FILTER = { today: "c:today", tomorrow: "c:tomorrow" } as const;
