// Keeps every lead's score (lib/crm/score) up to date: a lead is scored again when something on it changed since it
// was last scored, and open leads once a day, because time without contact counts.
import { prisma } from "@/lib/db";
import { OPEN_STATUSES } from "./constants";
import { sod } from "./dates";
import { scoreLead } from "./score";

/** Scores these leads now, from what is recorded on them. */
export async function rescoreLeads(ids: string[], now = new Date()): Promise<number> {
  if (!ids.length) return 0;
  const leads = await prisma.lead.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      status: true,
      attempts: true,
      createdAt: true,
      inquiries: { select: { createdAt: true } },
      activities: { orderBy: { createdAt: "desc" }, take: 300, select: { kind: true, direction: true, text: true, auto: true, createdAt: true } },
      meetings: { select: { status: true, startAt: true, confirmed: true, note: true, updatedAt: true } },
      tasks: { where: { auto: null }, select: { title: true, createdAt: true } },
    },
  });
  for (const l of leads) {
    const r = scoreLead({ ...l, inquiries: l.inquiries.map((i) => i.createdAt) }, now);
    const data = { level: r.level, points: r.points, reasons: r.reasons, nextStep: r.nextStep, scoredAt: now };
    await prisma.leadScore.upsert({ where: { leadId: l.id }, create: { leadId: l.id, ...data }, update: data });
  }
  return leads.length;
}

/**
 * Leads whose score is missing or out of date: something on them changed after it was scored (the lead, a meeting,
 * a new task), or it is open and was last scored before today.
 */
export async function staleLeadIds(limit: number, now = new Date()): Promise<string[]> {
  const today = sod(now);
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT l.id FROM "Lead" l
    LEFT JOIN "LeadScore" s ON s."leadId" = l.id
    WHERE s."leadId" IS NULL
       OR s."scoredAt" < GREATEST(l."updatedAt", l."lastActivityAt")
       OR (l.status = ANY(${OPEN_STATUSES as string[]}) AND s."scoredAt" < ${today})
       OR EXISTS (SELECT 1 FROM "Meeting" m WHERE m."leadId" = l.id AND m."updatedAt" > s."scoredAt")
       OR EXISTS (SELECT 1 FROM "Task" t WHERE t."leadId" = l.id AND t."createdAt" > s."scoredAt")
    ORDER BY l."lastActivityAt" DESC
    LIMIT ${limit}`;
  return rows.map((r) => r.id);
}

/** Scores what is out of date, up to a limit, and returns how many. */
export async function rescoreStale(limit = 300, now = new Date()): Promise<number> {
  return rescoreLeads(await staleLeadIds(limit, now), now);
}

/** One lead, when its score is out of date (the lead card calls this, so a change shows right away). */
export async function ensureScore(leadId: string): Promise<void> {
  const [l, s] = await Promise.all([
    prisma.lead.findUnique({ where: { id: leadId }, select: { updatedAt: true, lastActivityAt: true, status: true, meetings: { select: { updatedAt: true } }, tasks: { select: { createdAt: true } } } }),
    prisma.leadScore.findUnique({ where: { leadId }, select: { scoredAt: true } }),
  ]);
  if (!l) return;
  const changed = [l.updatedAt, l.lastActivityAt, ...l.meetings.map((m) => m.updatedAt), ...l.tasks.map((t) => t.createdAt)];
  const stale = !s || changed.some((d) => d > s.scoredAt) || ((OPEN_STATUSES as string[]).includes(l.status) && s.scoredAt < sod(new Date()));
  if (stale) await rescoreLeads([leadId]);
}

/** Every two minutes, everything out of date, in batches. Started once with the server. */
export function startScoring() {
  const g = globalThis as { __meitarScoring?: ReturnType<typeof setInterval>; __meitarScoringBusy?: boolean };
  if (g.__meitarScoring) return;
  const tick = async () => {
    if (g.__meitarScoringBusy) return;
    g.__meitarScoringBusy = true;
    try {
      // at most a few thousand a round, so one round never holds the database for long
      for (let i = 0; i < 20; i++) if ((await rescoreStale(200)) < 200) break;
    } catch (e) {
      console.error("[score] scoring failed", e);
    } finally {
      g.__meitarScoringBusy = false;
    }
  };
  g.__meitarScoring = setInterval(tick, 120_000);
  void tick();
}
