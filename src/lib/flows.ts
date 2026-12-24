// The messages to a client who didn't answer the phone: up to three, a few working days apart, starting a few minutes
// after the first missed call. A run stops by itself when the client is reached (an answered call, a message from
// the client, a meeting, a new status, a removal request), and an agent can stop it from the card. When all three went
// out and nothing came back, the client manager gets a task to close the client or keep trying.
// The sending itself is in automations.ts, with the other automatic messages.
import { prisma } from "@/lib/db";
import { addDays, at, DAY, isWorkday, MIN, sod } from "@/lib/crm/dates";
import { defaultLeadOwner } from "@/lib/settings";

export const NO_ANSWER = "noAnswer";
/** Messages in a run. */
export const NA_STEPS = 3;
/** The calls a client may still undo before anything goes out. */
export const NA_DELAY_MS = 2.5 * MIN;
/** A client who had a run recently doesn't start another one. */
export const NA_RESTART_DAYS = 14;
/** Working days from each message to the next; the last number is the wait before the closing task. */
export const NA_GAPS = [1, 3, 2];
/** The statuses a run starts in: before any meeting. */
export const NA_STATUSES = ["new", "process", "noans"];
/** A step waiting for a template Meta hasn't approved is dropped after this long. */
export const NA_STALE_MS = 2 * DAY;

/** "answered" | "replied" | ... → the words people see. */
export const STOP_LABEL: Record<string, string> = {
  answered: "היה מענה בטלפון",
  replied: "הלקוח ענה בוואטסאפ",
  meeting: "נקבעה פגישה",
  status: "הסטטוס השתנה",
  optout: "הלקוח ביקש הסרה",
  manual: "נעצר ידנית",
  app: "נשלחה הודעה מהאפליקציה בטלפון",
  failed: "ההודעה לא נשלחה",
  template: "התבנית לא אושרה בזמן",
};

/** The working day n working days after from, at 10:30 (Friday and Saturday are skipped). */
export function workdaysLater(from: Date, n: number): Date {
  let d = sod(from);
  for (let i = 0; i < n; i++) {
    d = addDays(d, 1);
    while (!isWorkday(d)) d = addDays(d, 1);
  }
  return at(d, 10, 30);
}

/** When the step after `step` (1, 2 or 3 sent) is due: the next message, or after the third, the closing task. */
export const nextDue = (step: number, sentAt: Date) => workdaysLater(sentAt, NA_GAPS[Math.min(step, NA_GAPS.length) - 1]);

/** Imported from Fireberry: history, not something that just happened. */
const notImported = { NOT: { inquiries: { some: { payload: { path: ["fireberry"], equals: true } } } } };

/**
 * Starts a run for each client whose missed call (since the automation was turned on, in the last day) is old enough
 * that it can no longer be undone, unless the client had a run in the last two weeks. Returns how many started.
 */
export async function startNoAnswerRuns(now: Date, since: Date): Promise<number> {
  const from = new Date(Math.max(since.getTime(), now.getTime() - DAY));
  const misses = await prisma.activity.findMany({
    where: { kind: "miss", userId: { not: null }, createdAt: { gte: from, lte: new Date(now.getTime() - NA_DELAY_MS) }, lead: { status: { in: NA_STATUSES }, optOutAt: null, ...notImported } },
    select: { leadId: true, createdAt: true },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  const first = new Map<string, Date>();
  for (const m of misses) if (!first.has(m.leadId)) first.set(m.leadId, m.createdAt);
  if (!first.size) return 0;
  const recent = await prisma.leadFlow.findMany({
    where: { kind: NO_ANSWER, leadId: { in: [...first.keys()] }, OR: [{ status: "ACTIVE" }, { startedAt: { gte: new Date(now.getTime() - NA_RESTART_DAYS * DAY) } }] },
    select: { leadId: true },
  });
  const busy = new Set(recent.map((r) => r.leadId));
  let started = 0;
  for (const [leadId, startedAt] of first) {
    if (busy.has(leadId)) continue;
    try {
      await prisma.leadFlow.create({ data: { leadId, kind: NO_ANSWER, startedAt, nextAt: now } });
      started++;
    } catch (e) {
      // started at the same moment by another server
      if ((e as { code?: string }).code !== "P2002") throw e;
    }
  }
  return started;
}

/** Why a running run should stop now, or null: something happened with the client since it started. */
export async function stopReason(flow: { leadId: string; startedAt: Date }): Promise<{ why: string; note?: string } | null> {
  const lead = await prisma.lead.findUnique({ where: { id: flow.leadId }, select: { status: true, optOutAt: true } });
  if (!lead) return { why: "status" };
  if (lead.optOutAt) return { why: "optout" };
  const after = { gt: flow.startedAt };
  const [answered, wrote, meeting] = await Promise.all([
    prisma.activity.findFirst({ where: { leadId: flow.leadId, kind: "call", userId: { not: null }, createdAt: after }, select: { id: true } }),
    prisma.waMessage.findFirst({ where: { direction: "in", createdAt: after, kind: { not: "reaction" }, chat: { leadId: flow.leadId } }, select: { id: true } }),
    prisma.meeting.findFirst({ where: { leadId: flow.leadId, createdAt: after }, select: { id: true } }),
  ]);
  if (answered) return { why: "answered" };
  if (wrote) return { why: "replied" };
  if (meeting) return { why: "meeting" };
  if (!NA_STATUSES.includes(lead.status)) return { why: "status" };
  return null;
}

/** Stops the client's running run, if there is one. Returns whether one stopped. */
export async function stopFlow(leadId: string, why: string, opts: { note?: string | null; byId?: string | null } = {}): Promise<boolean> {
  const r = await prisma.leadFlow.updateMany({
    where: { leadId, kind: NO_ANSWER, status: "ACTIVE" },
    data: { status: "STOPPED", stopWhy: why, stopNote: opts.note ?? null, stoppedAt: new Date(), stoppedById: opts.byId ?? null, nextAt: null },
  });
  return r.count > 0;
}

/** Who gets a task about the client: the client manager, else the person new clients go to. */
export async function taskOwner(lead: { ownerId: string | null }): Promise<string | null> {
  return lead.ownerId ?? (await defaultLeadOwner());
}

/** After the third message, nothing came back: the client manager decides whether to close the client. */
export async function finishNoAnswer(flowId: string, leadId: string, now = new Date()): Promise<void> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { id: true, name: true, ownerId: true } });
  if (lead) {
    const userId = await taskOwner(lead);
    if (userId) {
      const open = await prisma.task.findFirst({ where: { leadId, auto: "closecheck", done: false }, select: { id: true } });
      if (!open) await prisma.task.create({ data: { leadId, userId, title: `אין מענה מ${lead.name} גם אחרי שלוש הודעות בוואטסאפ. לסגור את הפנייה או להמשיך לנסות?`, dueAt: now, auto: "closecheck" } });
    }
  }
  await prisma.leadFlow.update({ where: { id: flowId }, data: { status: "DONE", nextAt: null } });
}
