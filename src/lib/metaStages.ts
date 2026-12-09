// Which stages of a client go back to Meta, and queuing them (the sending is in metaCapi.ts).
//
// A client who came from a Facebook or Instagram lead form has the form's lead id (Inquiry.externalId "meta:<id>").
// Meta learns from each such lead how far it got: "Lead" when it comes in, then "Contacted", "Meeting Scheduled",
// "Meeting Held", "Deal Won", or "Disqualified" / "Junk Lead". Campaigns that optimize for conversion leads use this
// to bring more leads like the ones that reached meetings.
//
// Each (Facebook lead, stage) is queued once, inside the same transaction as the status change, and waits a few
// minutes before it is sent: undoing the change (the toast's "ביטול", for two minutes) removes it first.
import type { Tx } from "./db";
import type { LeadStatus } from "./crm/constants";
import { junkReasons } from "./lists";
import { SEND_HOLD_MS, type Recorder } from "./undo";

export const STAGES = ["lead", "process", "noans", "meet", "held", "follow", "won", "lost", "junk"] as const;
export type Stage = (typeof STAGES)[number];

/** The names Meta gets. They are the funnel's stages in Events Manager, where the stage to optimize for is chosen. */
export const STAGE_EVENTS: Record<Stage, string> = {
  lead: "Lead",
  process: "Contacted",
  noans: "No Answer",
  meet: "Meeting Scheduled",
  held: "Meeting Held",
  follow: "Negotiation",
  won: "Deal Won",
  lost: "Disqualified",
  junk: "Junk Lead",
};

export const STAGE_LABELS: Record<Stage, string> = {
  lead: "ליד נכנס",
  process: "בתהליך (נוצר קשר)",
  noans: "אין מענה",
  meet: "נקבעה פגישה",
  held: "התקיימה פגישה",
  follow: "המשך טיפול לאחר פגישה",
  won: "נחתמה עסקה",
  lost: "לא רלוונטי",
  junk: "ליד לא אמיתי",
};

/** The way up. Reaching a stage means the ones before it happened too (a held meeting was scheduled first). */
const LADDER: Stage[] = ["lead", "process", "meet", "held", "follow", "won"];
/** How far a client's status is up the ladder; statuses off it count as the start. */
const RANK: Record<string, number> = { new: 0, noans: 0, lost: 0, process: 1, meet: 2, resched: 2, held: 3, follow: 4, won: 5 };
export const rankOf = (status: string | null | undefined) => (status ? (RANK[status] ?? 0) : 0);

/** The stage a status means. "Not relevant" is junk when its reason says the lead was never real (marked in רשימות והגדרות). */
export function stageOf(st: LeadStatus, reason: string | null, junkReasons: string[]): Stage | null {
  switch (st) {
    case "new":
      return null;
    case "process":
      return "process";
    case "noans":
      return "noans";
    case "meet":
    case "resched":
      return "meet";
    case "held":
      return "held";
    case "follow":
      return "follow";
    case "won":
      return "won";
    case "lost":
      return reason && junkReasons.includes(reason) ? "junk" : "lost";
    default:
      return null;
  }
}

/**
 * The stages to send when a client reaches `stage`: the stage, and the rungs below it that it implies (not "lead",
 * which is sent when the lead comes in, and not "follow", which a deal can skip). Rungs the client had already
 * reached before this Facebook lead came in (`baseline`) are not this lead's doing, so they are left out.
 */
export function stagesFor(stage: Stage, baseline: string | null = null): Stage[] {
  const i = LADDER.indexOf(stage);
  if (i < 0) return [stage];
  const floor = rankOf(baseline);
  return LADDER.slice(1, i + 1).filter((s, j) => j + 1 > floor && (s !== "follow" || stage === "follow"));
}

/** Meta takes events up to 7 days old; an hour is kept in hand for the queue. */
export const MAX_AGE_MS = 7 * 86_400_000 - 3600_000;
/** Longer than the two minutes in which a change can be undone (withUndo starts it again when the change is saved). */
export const HOLD_MS = SEND_HOLD_MS;
/** Clients whose Facebook lead is older than this are not reported any more. */
export const LEAD_WINDOW_MS = 180 * 86_400_000;

export const CAPI_KEY = "meta.capi";

const metaLeadOf = (externalId: string | null | undefined) => {
  const id = externalId?.startsWith("meta:") ? externalId.slice(5) : "";
  return /^\d{1,30}$/.test(id) ? id : null;
};

/** A new Facebook lead: its "Lead" stage, and the client's status when it came in (when the client was already known). */
export async function queueLead(tx: Tx, leadId: string, metaLeadId: string, baseline: string | null, at: Date, now = new Date()): Promise<void> {
  if (!/^\d{1,30}$/.test(metaLeadId) || now.getTime() - at.getTime() > MAX_AGE_MS) return;
  await tx.metaEvent.createMany({
    data: [{ leadId, metaLeadId, stage: "lead", eventName: STAGE_EVENTS.lead, baseline, eventTime: at, sendAfter: new Date(now.getTime() + HOLD_MS) }],
    skipDuplicates: true,
  });
}

/**
 * The client's status changed (called from setLeadStatus, in its transaction). The stage goes to the client's latest
 * Facebook lead, with the stages it implies; each is queued once, and recorded so that undoing the change removes it.
 */
export async function queueStage(tx: Tx, rec: Recorder, leadId: string, st: LeadStatus, reason: string | null, now = new Date()): Promise<void> {
  if (st === "new") return;
  const iq = await tx.inquiry.findFirst({ where: { leadId, externalId: { startsWith: "meta:" } }, orderBy: { createdAt: "desc" }, select: { externalId: true, createdAt: true } });
  const metaLeadId = metaLeadOf(iq?.externalId);
  if (!iq || !metaLeadId || now.getTime() - iq.createdAt.getTime() > LEAD_WINDOW_MS) return;
  const stage = stageOf(st, reason, st === "lost" ? await junkReasons(tx) : []);
  if (!stage) return;
  const first = await tx.metaEvent.findUnique({ where: { metaLeadId_stage: { metaLeadId, stage: "lead" } }, select: { baseline: true } });
  const sendAfter = new Date(now.getTime() + HOLD_MS);
  const rows = stagesFor(stage, first?.baseline ?? null).map((s) => ({ leadId, metaLeadId, stage: s, eventName: STAGE_EVENTS[s], eventTime: now, sendAfter }));
  // a lead that came in before this was set up: its "Lead" stage too, while Meta still takes it
  if (!first && now.getTime() - iq.createdAt.getTime() <= MAX_AGE_MS) rows.unshift({ leadId, metaLeadId, stage: "lead", eventName: STAGE_EVENTS.lead, eventTime: iq.createdAt, sendAfter });
  if (!rows.length) return;
  const made = await tx.metaEvent.createManyAndReturn({ data: rows, skipDuplicates: true, select: { id: true } });
  for (const m of made) rec.created("metaEvent", m.id);
}
