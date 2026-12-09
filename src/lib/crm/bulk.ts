// Changes to many clients at once, from the clients list: the clients chosen on screen, or every client in the
// current filter. Each client gets the change and a line in its history, all in one transaction that can be undone.
import type { Prisma } from "@/generated/prisma/client";
import type { Tx } from "@/lib/db";
import { prisma } from "@/lib/db";
import type { CurrentUser } from "@/lib/session";
import type { Recorder } from "@/lib/undo";
import { ST, type LeadStatus } from "./constants";
import { fD, fT } from "./dates";
import { leadsQuery, VIEW_KEYS } from "./leadViews";
import * as crm from "./service";
import { leadScope } from "./views";

/** The most clients one change can take. */
export const MAX_BULK = 2000;

/** Statuses a person can set for many clients at once. A meeting's statuses come from the meeting itself. */
export const BULK_STATUSES: LeadStatus[] = ["new", "process", "noans", "resched", "follow", "won", "lost"];

export type BulkOp =
  | { kind: "status"; status: LeadStatus; reason?: string | null }
  | { kind: "owner"; ownerId: string | null }
  | { kind: "project"; projectId: string | null }
  | { kind: "source"; source: string }
  | { kind: "next"; at: Date | null }
  | { kind: "note"; text: string }
  | { kind: "campaign"; campaign: string | null }
  | { kind: "consent"; consent: boolean };

/** The clients chosen on screen, or the whole filter the screen shows (its address: view, filters, search). */
export type BulkTarget = { ids: string[] } | { filter: Record<string, string> };

type By = { id: string; name: string };

/** The clients a change is about, only those this person may see. Null when there are more than MAX_BULK. */
export async function bulkLeadIds(u: CurrentUser, target: BulkTarget): Promise<string[] | null> {
  let where: Prisma.LeadWhereInput;
  if ("ids" in target) {
    const asked = [...new Set(target.ids.map(String))].slice(0, MAX_BULK + 1);
    where = { AND: [{ id: { in: asked } }, leadScope(u)] };
  } else {
    const sp: Record<string, string> = {};
    for (const k of [...VIEW_KEYS, "q"]) {
      const v = target.filter[k];
      if (typeof v === "string" && v.trim() && v.length <= 120) sp[k] = v.trim();
    }
    where = leadsQuery(u, sp).where;
  }
  const rows = await prisma.lead.findMany({ where, select: { id: true }, orderBy: { createdAt: "asc" }, take: MAX_BULK + 1 });
  return rows.length > MAX_BULK ? null : rows.map((r) => r.id);
}

const when = (d: Date) => `${fD(d)} ${fT(d)}`;

/** One change, on one client. */
async function applyOne(tx: Tx, rec: Recorder, leadId: string, op: BulkOp, by: By, projectName: string | null) {
  const note = (text: string) => crm.addActivity(tx, rec, leadId, { kind: "status", text, userId: by.id });
  switch (op.kind) {
    case "status":
      if (op.status === "lost") await crm.logLost(tx, rec, leadId, by, op.reason || "אחר", false);
      else await crm.setLeadStatus(tx, rec, leadId, op.status, by.id);
      return;
    case "owner":
      await crm.assignLead(tx, rec, leadId, op.ownerId, by);
      return;
    case "note":
      await crm.addActivity(tx, rec, leadId, { kind: "note", text: op.text, userId: by.id });
      return;
  }
  const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId }, select: { projectId: true, source: true, nextAt: true, consent: true } });
  switch (op.kind) {
    case "project":
      if (lead.projectId === op.projectId) return;
      await rec.before("lead", leadId, ["projectId"]);
      await tx.lead.update({ where: { id: leadId }, data: { projectId: op.projectId } });
      await note(projectName ? `הפרויקט שונה ל״${projectName}״` : "הפרויקט הוסר");
      return;
    case "source":
      if (lead.source === op.source) return;
      await rec.before("lead", leadId, ["source"]);
      await tx.lead.update({ where: { id: leadId }, data: { source: op.source } });
      await note(`מקור ההגעה שונה ל״${op.source}״`);
      return;
    case "next":
      if ((lead.nextAt?.getTime() ?? null) === (op.at?.getTime() ?? null)) return;
      await rec.before("lead", leadId, ["nextAt"]);
      await tx.lead.update({ where: { id: leadId }, data: { nextAt: op.at } });
      await note(op.at ? `לחזור ב-${when(op.at)}` : "התאריך לחזור הוסר");
      return;
    case "consent":
      if (lead.consent === op.consent) return;
      await rec.before("lead", leadId, ["consent", "consentAt", "consentFrom"]);
      await tx.lead.update({ where: { id: leadId }, data: op.consent ? { consent: true, consentAt: new Date(), consentFrom: `סומן ידנית על ידי ${by.name}` } : { consent: false, consentAt: null, consentFrom: null } });
      await note(op.consent ? "אישור דיוור: כן" : "אישור דיוור: לא");
      return;
    case "campaign": {
      // the campaign is kept on the client's inquiries; a client added by hand gets one to hold it
      const inquiries = await tx.inquiry.findMany({ where: { leadId }, select: { id: true, campaign: true } });
      if (inquiries.length && inquiries.every((q) => q.campaign === op.campaign)) return;
      if (!inquiries.length) {
        if (!op.campaign) return;
        const full = await tx.lead.findUniqueOrThrow({ where: { id: leadId }, select: { source: true, projectId: true } });
        const q = await tx.inquiry.create({ data: { leadId, source: full.source, projectId: full.projectId, campaign: op.campaign } });
        rec.created("inquiry", q.id);
      }
      for (const q of inquiries) {
        if (q.campaign === op.campaign) continue;
        await rec.before("inquiry", q.id, ["campaign"]);
        await tx.inquiry.update({ where: { id: q.id }, data: { campaign: op.campaign } });
      }
      await note(op.campaign ? `הקמפיין שונה ל״${op.campaign}״` : "הקמפיין הוסר");
      return;
    }
  }
}

/** The change, on every client in the list. */
export async function applyBulk(tx: Tx, rec: Recorder, leadIds: string[], op: BulkOp, by: By): Promise<void> {
  const projectName = op.kind === "project" && op.projectId ? ((await tx.project.findUnique({ where: { id: op.projectId }, select: { name: true } }))?.name ?? null) : null;
  for (const id of leadIds) await applyOne(tx, rec, id, op, by, projectName);
}

/** What the toast says after the change. */
export function bulkMessage(op: BulkOp, count: number, extra: { owner?: string | null; project?: string | null } = {}): string {
  const n = count === 1 ? "לקוח אחד" : `${count} לקוחות`;
  switch (op.kind) {
    case "status":
      return `${n}: הסטטוס עודכן ל״${ST[op.status].l}״` + (op.status === "lost" && op.reason ? ` (${op.reason})` : "");
    case "owner":
      return extra.owner ? `${n} שויכו ל${extra.owner}` : `${n}: השיוך הוסר`;
    case "project":
      return extra.project ? `${n} עברו לפרויקט ${extra.project}` : `${n}: הפרויקט הוסר`;
    case "source":
      return `${n}: מקור ההגעה עודכן ל״${op.source}״`;
    case "next":
      return op.at ? `${n}: לחזור ב-${when(op.at)}` : `${n}: התאריך לחזור הוסר`;
    case "note":
      return `ההערה נוספה ל${n}`;
    case "campaign":
      return op.campaign ? `${n}: הקמפיין עודכן ל״${op.campaign}״` : `${n}: הקמפיין הוסר`;
    case "consent":
      return `${n}: אישור דיוור ${op.consent ? "כן" : "לא"}`;
  }
}
