"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/lib/action";
import { restoreFromArchive, archiveAll, archiveFacebook, archivePreview, CONFIRM_WORDS, facebookPreview, type ArchiveCounts } from "@/lib/archive";
import { audit } from "@/lib/audit";
import { ActionError, requestIp, requireActionUser } from "@/lib/session";
import { prisma } from "@/lib/db";
import { archiveScope, setArchiveAccess } from "@/lib/archiveAccess";

const ids = (list: unknown) => (Array.isArray(list) ? list.filter((x): x is string => typeof x === "string" && x.length < 60).slice(0, 200) : []);

/** How much a move would take, with these projects staying. */
export async function archivePreviewAction(keepProjectIds: string[]): Promise<ActionResult<ArchiveCounts>> {
  return run(async () => {
    await requireActionUser("archive.manage");
    return { data: await archivePreview(ids(keepProjectIds)) };
  });
}

/** Moves every client, meeting and task, and every project except the ones kept, to the archive. System administrators only. */
export async function archiveRunAction(keepProjectIds: string[], confirm: string): Promise<ActionResult<ArchiveCounts>> {
  return run(async () => {
    const u = await requireActionUser("archive.manage");
    if (String(confirm ?? "").trim() !== CONFIRM_WORDS) throw new ActionError(`כדי לאשר צריך לכתוב ״${CONFIRM_WORDS}״`, "confirm");
    const r = await archiveAll({ id: u.id, name: u.name }, ids(keepProjectIds));
    await audit({ actorId: u.id, actorName: u.name, action: "archive.run", targetType: "archive", targetId: r.batchId, meta: { ...r.counts, kept: r.kept.join(", ") || "אף פרויקט" }, ip: await requestIp() });
    // every screen changes
    revalidatePath("/", "layout");
    const c = r.counts;
    return { message: `הועברו לארכיון ${c.leads} לקוחות, ${c.meetings} פגישות, ${c.tasks} משימות ו-${c.projects} פרויקטים`, data: c };
  });
}

/** How many clients came from Facebook, and how many of them the team already worked with. */
export async function facebookPreviewAction(): Promise<ActionResult<ArchiveCounts & { worked: number }>> {
  return run(async () => {
    await requireActionUser("archive.manage");
    return { data: await facebookPreview() };
  });
}

/** Moves the clients who came from Facebook to the archive. New Facebook leads keep coming in; these never come back. */
export async function archiveFacebookAction(confirm: string): Promise<ActionResult<ArchiveCounts>> {
  return run(async () => {
    const u = await requireActionUser("archive.manage");
    if (String(confirm ?? "").trim() !== CONFIRM_WORDS) throw new ActionError(`כדי לאשר צריך לכתוב ״${CONFIRM_WORDS}״`, "confirm");
    const r = await archiveFacebook({ id: u.id, name: u.name });
    await audit({ actorId: u.id, actorName: u.name, action: "archive.run", targetType: "archive", targetId: r.batchId, meta: { ...r.counts, kept: "הלקוחות מפייסבוק בלבד" }, ip: await requestIp() });
    revalidatePath("/", "layout");
    const c = r.counts;
    return { message: `הועברו לארכיון ${c.leads} לקוחות שהגיעו מפייסבוק, עם ${c.meetings} פגישות ו-${c.tasks} משימות`, data: c };
  });
}

/** Opens the archive's clients to one person, from a day on (read only), or closes it. System administrators only. */
export async function setArchiveAccessAction(userId: string, from: string | null): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("archive.manage");
    const id = String(userId ?? "").slice(0, 60);
    const person = await prisma.user.findFirst({ where: { id, deletedAt: null }, select: { id: true, name: true } });
    if (!person) throw new ActionError("המשתמש לא נמצא");
    const day = from === null ? null : String(from ?? "").trim();
    if (day !== null && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ActionError("צריך לבחור מאיזה תאריך", "from");
    await setArchiveAccess(person.id, day);
    await audit({ actorId: u.id, actorName: u.name, action: "archive.access", targetType: "user", targetId: person.id, meta: { name: person.name, from: day ?? "נסגר" }, ip: await requestIp() });
    revalidatePath("/", "layout");
    return { message: day ? `${person.name} רואה עכשיו בארכיון לקוחות שנוצרו מ-${day.split("-").reverse().join(".")}` : `הגישה של ${person.name} לארכיון נסגרה` };
  });
}

/** Brings an archived client back as a regular client of whoever pressed: source "ארכיון", out of the archive. */
export async function restoreArchivedAction(recordId: string): Promise<ActionResult<{ leadId: string }>> {
  return run(async () => {
    const u = await requireActionUser();
    const scope = await archiveScope(u);
    const id = String(recordId ?? "").slice(0, 60);
    const r = await prisma.archiveRecord.findUnique({ where: { id }, select: { kind: true, at: true, name: true } });
    if (!scope || !r || r.kind !== "lead" || (!scope.full && r.at < scope.from)) throw new ActionError("הלקוח לא נמצא בארכיון");
    const res = await restoreFromArchive({ id: u.id, name: u.name }, id);
    if ("exists" in res) throw new ActionError("הטלפון הזה כבר שייך ללקוח במערכת. אפשר לחפש אותו ברשימת הלקוחות");
    await audit({ actorId: u.id, actorName: u.name, action: "archive.restore", targetType: "lead", targetId: res.leadId, meta: { name: r.name }, ip: await requestIp() });
    revalidatePath("/", "layout");
    return { message: `${r.name} חזר מהארכיון ושויך אליך`, data: res };
  });
}
