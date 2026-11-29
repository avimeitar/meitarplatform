"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { run, type ActionResult } from "@/lib/action";
import { archiveSelected } from "@/lib/archive";
import { audit } from "@/lib/audit";
import type { LeadStatus } from "@/lib/crm/constants";
import { applyBulk, BULK_STATUSES, bulkLeadIds, bulkMessage, MAX_BULK, type BulkOp, type BulkTarget } from "@/lib/crm/bulk";
import { getLists } from "@/lib/lists";
import { prisma } from "@/lib/db";
import { ActionError, can, requestIp, requireActionUser, type CurrentUser } from "@/lib/session";
import { withUndo } from "@/lib/undo";

const targetSchema = z.union([z.object({ ids: z.array(z.string().max(60)).max(MAX_BULK) }), z.object({ filter: z.record(z.string(), z.string().max(200)) })]);

const opSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("status"), status: z.enum(BULK_STATUSES as [string, ...string[]]), reason: z.string().max(120).optional().nullable() }),
  z.object({ kind: z.literal("owner"), ownerId: z.string().max(60).nullable() }),
  z.object({ kind: z.literal("project"), projectId: z.string().max(60).nullable() }),
  z.object({ kind: z.literal("source"), source: z.string().trim().min(1, "צריך לבחור מקור").max(60) }),
  z.object({ kind: z.literal("next"), at: z.string().max(20).nullable() }),
  z.object({ kind: z.literal("note"), text: z.string().trim().min(1, "צריך לכתוב משהו בהערה").max(4000, "ההערה ארוכה מדי") }),
  z.object({ kind: z.literal("campaign"), campaign: z.string().trim().max(200).nullable() }),
  z.object({ kind: z.literal("consent"), consent: z.boolean() }),
]);

const LABELS: Record<BulkOp["kind"], string> = {
  status: "שינוי סטטוס לכמה לקוחות",
  owner: "שיוך כמה לקוחות",
  project: "שינוי פרויקט לכמה לקוחות",
  source: "שינוי מקור הגעה לכמה לקוחות",
  next: "מתי לחזור, לכמה לקוחות",
  note: "הערה לכמה לקוחות",
  campaign: "שינוי קמפיין לכמה לקוחות",
  consent: "אישור דיוור לכמה לקוחות",
};

/** "2026-12-01T10:30" in Israel time → a date; anything else → an error. */
function localTime(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{1,2}):(\d{2})$/.exec(s);
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
  if (!d || Number.isNaN(d.getTime()) || d.getDate() !== +m![3]) throw new ActionError("צריך לבחור יום ושעה");
  return d;
}

async function targetIds(u: CurrentUser, raw: unknown): Promise<string[]> {
  const ids = await bulkLeadIds(u, targetSchema.parse(raw) as BulkTarget);
  if (ids === null) throw new ActionError(`אפשר לעדכן עד ${MAX_BULK.toLocaleString("he-IL")} לקוחות בפעם אחת. כדאי לצמצם את הסינון`);
  if (!ids.length) throw new ActionError("לא נבחרו לקוחות");
  return ids;
}

/** One change to every chosen client (or every client in the filter). Managers who may work on many clients at once. */
export async function bulkLeadsAction(target: unknown, input: z.input<typeof opSchema>): Promise<ActionResult<{ count: number }>> {
  return run(async () => {
    const u = await requireActionUser("leads.bulk");
    const raw = opSchema.parse(input);
    if (!can(u, raw.kind === "owner" ? "leads.assign" : "leads.edit")) throw new ActionError("אין לך הרשאה לפעולה הזו");
    const extra: { owner?: string | null; project?: string | null } = {};
    let op: BulkOp;
    switch (raw.kind) {
      case "status": {
        const reasons = (await getLists()).reasons.map((r) => r.label);
        if (raw.status === "lost" && !raw.reason) throw new ActionError("צריך לבחור סיבה", "reason");
        op = { kind: "status", status: raw.status as LeadStatus, reason: raw.status === "lost" ? (reasons.includes(raw.reason ?? "") ? raw.reason : "אחר") : null };
        break;
      }
      case "owner": {
        if (raw.ownerId) {
          const t = await prisma.user.findFirst({ where: { id: raw.ownerId, active: true, deletedAt: null }, select: { id: true, name: true } });
          if (!t) throw new ActionError("המשתמש שנבחר לא פעיל");
          extra.owner = t.name;
        }
        op = { kind: "owner", ownerId: raw.ownerId || null };
        break;
      }
      case "project": {
        if (raw.projectId) {
          const p = await prisma.project.findUnique({ where: { id: raw.projectId }, select: { name: true } });
          if (!p) throw new ActionError("פרויקט לא מוכר");
          extra.project = p.name;
        }
        op = { kind: "project", projectId: raw.projectId || null };
        break;
      }
      case "next":
        op = { kind: "next", at: raw.at ? localTime(raw.at) : null };
        break;
      case "campaign":
        op = { kind: "campaign", campaign: raw.campaign || null };
        break;
      default:
        op = raw;
    }
    const ids = await targetIds(u, target);
    const { undoId } = await withUndo(u.id, LABELS[op.kind], (tx, rec) => applyBulk(tx, rec, ids, op, { id: u.id, name: u.name }), { timeout: 5 * 60_000 });
    await audit({ actorId: u.id, actorName: u.name, action: `lead.bulk_${op.kind}`, targetName: extra.owner ?? extra.project ?? undefined, meta: { count: ids.length }, ip: await requestIp() });
    revalidatePath("/", "layout");
    return { message: bulkMessage(op, ids.length, extra), undoId, data: { count: ids.length } };
  });
}

/** Moves the chosen clients, with their whole story, to the archive. System administrators only. */
export async function bulkArchiveAction(target: unknown): Promise<ActionResult<{ count: number }>> {
  return run(async () => {
    const u = await requireActionUser("archive.manage");
    const ids = await targetIds(u, target);
    const r = await archiveSelected({ id: u.id, name: u.name }, ids);
    await audit({ actorId: u.id, actorName: u.name, action: "archive.selected", targetType: "archive", targetId: r.batchId, meta: { ...r.counts }, ip: await requestIp() });
    revalidatePath("/", "layout");
    const n = r.counts.leads === 1 ? "לקוח אחד הועבר" : `${r.counts.leads} לקוחות הועברו`;
    return { message: `${n} לארכיון, עם כל ההיסטוריה שלהם`, data: { count: r.counts.leads } };
  });
}
