// The number's guard: stops broadcasts before Meta blocks the business number.
//  - Meta lowered the number's quality (green -> yellow -> red), or flagged it: every running or scheduled
//    broadcast stops, once, at that moment. A manager can go on by hand; on red, not until it recovers.
//  - One broadcast that people push back on (asked to be removed, or Meta refused it as unwanted marketing):
//    that broadcast stops. Going on by hand afterwards is the manager's call, and it isn't stopped again.
import { prisma } from "@/lib/db";

export const GUARD_KEY = "whatsapp.guard";
export const GUARD_PREFIX = "שומר המספר: ";
/** Meta's refusals that mean "people don't want this": healthy-ecosystem limit, stopped marketing messages. */
export const PUSHBACK_CODES = [131049, 131050];
export const BRAKE = { minSent: 40, optOut: 0.03, pushback: 0.1 };

export type GuardState = { lastQuality?: string | null; lastEvent?: string | null; lastAt?: string; lastWhy?: string; allowed?: string[] };

const RANK: Record<string, number> = { GREEN: 0, YELLOW: 1, RED: 2 };
const rank = (q: string | null | undefined) => RANK[q ?? ""] ?? 0;

export async function guardState(): Promise<GuardState> {
  const row = await prisma.setting.findUnique({ where: { key: GUARD_KEY } });
  return (row?.value ?? {}) as GuardState;
}

async function saveGuard(s: GuardState) {
  await prisma.setting.upsert({ where: { key: GUARD_KEY }, create: { key: GUARD_KEY, value: s as never }, update: { value: s as never } });
}

async function stopAll(why: string, now: Date): Promise<number> {
  const r = await prisma.broadcast.updateMany({ where: { status: { in: ["SENDING", "SCHEDULED"] } }, data: { status: "PAUSED", pausedWhy: GUARD_PREFIX + why } });
  return r.count;
}

/** What Meta says about the number, against what the guard saw last time. */
export function qualityAlarm(prev: GuardState, quality: string | null, event: string | null): string | null {
  if (rank(quality) > rank(prev.lastQuality)) {
    return quality === "RED"
      ? "Meta הורידה את איכות המספר לנמוכה (אדום). כל הדיוורים נעצרו כדי שהמספר לא ייחסם. אפשר להמשיך רק כשהאיכות תשתפר"
      : "Meta הורידה את איכות המספר לבינונית (צהוב). כל הדיוורים נעצרו. כדאי לחכות כמה ימים לפני שממשיכים";
  }
  if (event && event !== prev.lastEvent && (event === "FLAGGED" || event === "DOWNGRADE"))
    return event === "DOWNGRADE" ? "Meta הקטינה את המכסה היומית של המספר. כל הדיוורים נעצרו" : "Meta סימנה את המספר באזהרה. כל הדיוורים נעצרו כדי שהמספר לא ייחסם";
  return null;
}

/** Looks at the number's quality and stops every broadcast when it got worse. */
export async function guardCheck(now = new Date()): Promise<string | null> {
  const row = await prisma.setting.findUnique({ where: { key: "whatsapp.phone" } });
  const phone = (row?.value ?? {}) as { quality_rating?: string; qualityEvent?: string | null };
  const quality = phone.quality_rating ?? null;
  const event = phone.qualityEvent ?? null;
  const prev = await guardState();
  if (prev.lastQuality === quality && prev.lastEvent === event) return null;
  // the first look: an old warning from before the guard existed stops nothing, a yellow or red number does
  const fresh = !("lastQuality" in prev);
  const why = qualityAlarm(prev, quality, fresh ? null : event);
  const next: GuardState = { ...prev, lastQuality: quality, lastEvent: event };
  if (why) {
    const n = await stopAll(why, now);
    Object.assign(next, { lastAt: now.toISOString(), lastWhy: n ? `${why} (${n === 1 ? "דיוור אחד נעצר" : `${n} דיוורים נעצרו`})` : why });
  }
  await saveGuard(next);
  return why;
}

export type BrakeCounts = { sent: number; optedOut: number; pushback: number };

/** Why this broadcast should stop, if people push back on it. */
export function brakeWhy(c: BrakeCounts): string | null {
  if (c.sent < BRAKE.minSent) return null;
  if (c.optedOut / c.sent >= BRAKE.optOut) return `${c.optedOut} מתוך ${c.sent} ביקשו הסרה. זה הרבה, והמספר עלול להיחסם. כדאי לבדוק את הנוסח ואת קהל היעד לפני שממשיכים`;
  if (c.pushback / c.sent >= BRAKE.pushback) return `Meta לא העבירה ${c.pushback} מתוך ${c.sent} הודעות, כי הלקוחות לא מעוניינים בהודעות שיווקיות. כדאי לבדוק את קהל היעד לפני שממשיכים`;
  return null;
}

/** Stops one broadcast that people push back on. */
export async function brakeCheck(broadcastId: string, now = new Date()): Promise<string | null> {
  const g = await guardState();
  if (g.allowed?.includes(broadcastId)) return null;
  const rows = await prisma.$queryRaw<{ sent: bigint; optedout: bigint; pushback: bigint }[]>`
    SELECT COUNT(*) FILTER (WHERE "sentAt" IS NOT NULL)::bigint AS sent,
      COUNT(*) FILTER (WHERE "optedOutAt" IS NOT NULL)::bigint AS optedout,
      COUNT(*) FILTER (WHERE status = 'FAILED' AND "errorCode" = ANY(${PUSHBACK_CODES}))::bigint AS pushback
    FROM "BroadcastRecipient" WHERE "broadcastId" = ${broadcastId}`;
  const r = rows[0];
  const why = brakeWhy({ sent: Number(r?.sent ?? 0), optedOut: Number(r?.optedout ?? 0), pushback: Number(r?.pushback ?? 0) });
  if (!why) return null;
  const n = await prisma.broadcast.updateMany({ where: { id: broadcastId, status: "SENDING" }, data: { status: "PAUSED", pausedWhy: GUARD_PREFIX + why } });
  if (n.count) await saveGuard({ ...g, lastAt: now.toISOString(), lastWhy: why });
  return n.count ? why : null;
}

/** A manager goes on with a broadcast the guard stopped: not on red, and the brake doesn't stop it again. */
export async function guardResume(broadcastId: string, pausedWhy: string | null): Promise<string | null> {
  const row = await prisma.setting.findUnique({ where: { key: "whatsapp.phone" } });
  const quality = ((row?.value ?? {}) as { quality_rating?: string }).quality_rating;
  if (quality === "RED") return "איכות המספר נמוכה (אדום). כדי שהמספר לא ייחסם, אפשר להמשיך לשלוח דיוורים רק כשהאיכות תשתפר";
  if (pausedWhy?.startsWith(GUARD_PREFIX)) {
    const g = await guardState();
    await saveGuard({ ...g, allowed: [...new Set([...(g.allowed ?? []), broadcastId])].slice(-200) });
  }
  return null;
}
