"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { run, type ActionResult } from "@/lib/action";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { chatScope, leadScope } from "@/lib/crm/views";
import { formatPhone, normalizePhone, waDigits } from "@/lib/phone";
import { getAutoConfig, isAutoKey, setAuto } from "@/lib/automations";
import { ActionError, can, isManagement, requestIp, requireActionUser, type CurrentUser } from "@/lib/session";
import { apiSendTemplate, apiSubscribeApp, WaApiError } from "@/lib/whatsapp/api";
import {
  CANCEL_MS,
  cancelBroadcast,
  cleanAudience,
  cleanFill,
  confirmBroadcast,
  createDraft,
  pauseBroadcast,
  planView,
  refreshPhone,
  resumeBroadcast,
  saveDraft,
  testSend,
  unconfirm,
  type PlanView,
} from "@/lib/whatsapp/broadcast";
import { chatFor, markChatRead, requireConfig, sendChatTemplate, sendChatText, windowOpen } from "@/lib/whatsapp/chat";
import { fillBody, leadValues, resolveParams } from "@/lib/whatsapp/templates";
import { sameHook, waConfig, waWebhookUrl } from "@/lib/whatsapp/config";
import { waErrorInfo } from "@/lib/whatsapp/errors";
import { fakeIncoming } from "@/lib/whatsapp/inbound";
import { addReadyTemplates, deleteTemplate, saveTemplate, syncTemplates } from "@/lib/whatsapp/library";
import { READY_FOR } from "@/lib/whatsapp/ready";
import { clearOptOut, setConsent, setOptOut } from "@/lib/whatsapp/optout";
import { addChatAsLead, deleteUnassignedChats, removeAutoLeads, setUnknownMode } from "@/lib/whatsapp/unassigned";
import { sendToUser } from "@/lib/push";
import { withUndo } from "@/lib/undo";
import { cleanRules, saveRules } from "@/lib/whatsapp/rules";

const by = (u: CurrentUser) => ({ id: u.id, name: u.name });
const id = z.string().trim().min(5).max(40);
const refresh = () => revalidatePath("/", "layout");

// ---------------------------------------------------------------- conversations

/**
 * A conversation with a number that isn't a client becomes a client: a card with the name from WhatsApp, the phone and
 * the source "וואטסאפ", assigned by the rules for new clients, with the conversation so far on its timeline. A number
 * that meanwhile became a client is linked to that card.
 */
export async function addChatLeadAction(chatId: string): Promise<ActionResult<{ leadId: string }>> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.add_lead");
    const cid = await visibleChat(u, chatId);
    const { result, undoId } = await withUndo(u.id, "הוספת שיחה מוואטסאפ כליד", (tx, rec) => addChatAsLead(tx, rec, cid, by(u)));
    // asked to be removed while not yet a client: no marketing messages now either
    if (result.optOut) await setOptOut(result.leadId, "word", null).catch(() => {});
    await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.add_lead", targetType: "lead", targetId: result.leadId, targetName: result.name, ip: await requestIp() });
    // the client manager hears about it, unless they added it themselves
    if (result.ownerId && result.ownerId !== u.id)
      await sendToUser(result.ownerId, { title: "לקוח חדש מוואטסאפ", body: `${result.name} שויך אליך`, url: `/whatsapp?c=${cid}`, tag: `wa-${cid}` }).catch(() => {});
    refresh();
    const message = !result.created
      ? `המספר כבר קיים כלקוח ${result.name}. השיחה קושרה לכרטיס`
      : `${result.name} נוסף כלקוח` + (result.ownerName ? (result.ownerId === u.id ? " אצלך" : ` ושויך ל${result.ownerName}`) : "");
    return { message, undoId, data: { leadId: result.leadId } };
  });
}

/** Removes cards WhatsApp opened by itself, chosen on the settings screen, with their conversations or keeping them under "לא משויכים". */
export async function removeAutoLeadsAction(ids: string[], chats = true): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.delete");
    const list = z.array(id).min(1, "צריך לבחור לפחות כרטיס אחד").max(300).parse(ids);
    const gone = await removeAutoLeads(list, { chats: !!chats });
    if (!gone.length) throw new ActionError("הכרטיסים שנבחרו כבר לא ברשימה");
    const ip = await requestIp();
    for (const g of gone)
      await audit({ actorId: u.id, actorName: u.name, action: "lead.delete", targetType: "lead", targetId: g.id, targetName: g.name, meta: { why: "נפתח אוטומטית מהודעה בוואטסאפ", chats: !!chats } as never, ip });
    refresh();
    const n = gone.length === 1 ? "כרטיס אחד הוסר" : `${gone.length} כרטיסים הוסרו`;
    return { message: chats ? `${n}, עם השיחות` : `${n}. השיחות נמצאות ב״לא משויכים״` };
  });
}

/**
 * Deletes a conversation with a number that isn't a client, with all its messages: a private conversation that reached
 * the system. In WhatsApp on the phone it stays. A client's conversation can't be deleted here.
 */
export async function deleteChatAction(chatId: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.unassigned");
    const cid = await visibleChat(u, chatId);
    if (!(await deleteUnassignedChats([cid]))) throw new ActionError("אפשר למחוק רק שיחה ממספר שאינו לקוח");
    // no number or name in the log: the conversation was a private one
    await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.delete_chat", ip: await requestIp() });
    refresh();
    return { message: "השיחה נמחקה מהמערכת" };
  });
}

/** Deletes every conversation with a number that isn't a client, from the settings screen. */
export async function deleteAllUnassignedAction(): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("settings.manage");
    const n = await deleteUnassignedChats();
    await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.delete_chats", meta: { count: n } as never, ip: await requestIp() });
    refresh();
    return { message: n ? (n === 1 ? "שיחה אחת נמחקה מהמערכת" : `${n} שיחות נמחקו מהמערכת`) : "אין שיחות כאלה" };
  });
}

/** Whether messages from numbers that aren't clients are saved (under "לא משויכים") or not saved at all. */
export async function setUnknownModeAction(mode: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("settings.manage");
    const m = mode === "keep" ? "keep" : "drop";
    await setUnknownMode(m);
    await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.unknown_numbers", meta: { mode: m } as never, ip: await requestIp() });
    refresh();
    return { message: m === "keep" ? "הודעות ממספרים שאינם לקוחות יישמרו תחת ״לא משויכים״" : "הודעות ממספרים שאינם לקוחות לא יישמרו במערכת" };
  });
}

/** A conversation this person may see and answer: one of a client they see, or with a number that isn't a client if they may. */
async function visibleChat(u: CurrentUser, chatId: string): Promise<string> {
  const chat = await prisma.waChat.findFirst({ where: { AND: [{ id: id.parse(chatId) }, chatScope(u)] }, select: { id: true } });
  if (!chat) throw new ActionError("השיחה לא נמצאה");
  return chat.id;
}

export async function sendTextAction(chatId: string, text: string, replyTo?: string | null): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.chat");
    await sendChatText(by(u), await visibleChat(u, chatId), String(text ?? ""), replyTo ? String(replyTo).slice(0, 200) : null);
    revalidatePath("/whatsapp");
  });
}

export async function sendTemplateAction(chatId: string, templateId: string, custom: Record<string, string> = {}): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.chat");
    const values = z.record(z.string().max(30), z.string().max(200)).parse(custom ?? {});
    await sendChatTemplate(by(u), await visibleChat(u, chatId), id.parse(templateId), values);
    revalidatePath("/whatsapp");
    return { message: "התבנית נשלחה" };
  });
}

export async function readChatAction(chatId: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.chat");
    await markChatRead(await visibleChat(u, chatId));
    refresh();
  });
}

/** The conversation with a client, opened from the client's card. */
export async function openChatAction(leadId: string): Promise<ActionResult<{ chatId: string }>> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.chat");
    const lead = await prisma.lead.findFirst({ where: { AND: [{ id: id.parse(leadId) }, leadScope(u)] }, select: { id: true, phone: true } });
    if (!lead) throw new ActionError("הלקוח לא נמצא");
    const chat = await chatFor(lead.phone, lead.id);
    return { data: { chatId: chat.id } };
  });
}

/** The pretend number only: a message as if a client sent it, to try the conversations screen. */
export async function fakeIncomingAction(phone: string, text: string): Promise<ActionResult> {
  return run(async () => {
    await requireActionUser("whatsapp.chat");
    if (!waConfig()?.fake) throw new ActionError("אפשר רק במצב בדיקה");
    const p = normalizePhone(phone);
    if (!p) throw new ActionError("מספר הטלפון לא תקין");
    const t = String(text ?? "").trim().slice(0, 1000);
    if (!t) throw new ActionError("ההודעה ריקה");
    await fakeIncoming(p, t, null);
    refresh();
    return { message: "ההודעה התקבלה" };
  });
}

// ---------------------------------------------------------------- a client's say on marketing messages

export async function setOptOutAction(leadId: string, on: boolean): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const lead = await prisma.lead.findFirst({ where: { AND: [{ id: id.parse(leadId) }, leadScope(u)] }, select: { id: true, name: true } });
    if (!lead) throw new ActionError("הלקוח לא נמצא");
    if (on) await setOptOut(lead.id, "manual", by(u));
    else await clearOptOut(lead.id, by(u));
    await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.optout", targetType: "lead", targetId: lead.id, targetName: lead.name, meta: { on }, ip: await requestIp() });
    refresh();
    return { message: on ? "סומן שהלקוח ביקש הסרה מדיוורים" : "ההסרה בוטלה" };
  });
}

export async function setConsentAction(leadId: string, on: boolean): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("leads.edit");
    const lead = await prisma.lead.findFirst({ where: { AND: [{ id: id.parse(leadId) }, leadScope(u)] }, select: { id: true } });
    if (!lead) throw new ActionError("הלקוח לא נמצא");
    await setConsent(lead.id, on, by(u));
    refresh();
    return { message: on ? "סומן שהלקוח אישר דיוור" : "סומן שאין אישור דיוור" };
  });
}

// ---------------------------------------------------------------- templates

export async function saveTemplateAction(templateId: string | null, content: unknown, submit: boolean): Promise<ActionResult<{ id: string; status: string }>> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.templates");
    const r = await saveTemplate(by(u), templateId ? id.parse(templateId) : null, content, !!submit);
    if (submit) {
      const t = await prisma.waTemplate.findUnique({ where: { id: r.id }, select: { title: true } });
      await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.template_submit", targetType: "waTemplate", targetId: r.id, targetName: t?.title ?? null, ip: await requestIp() });
    }
    refresh();
    return {
      message: !submit ? "הטיוטה נשמרה" : r.status === "APPROVED" ? "התבנית אושרה" : r.status === "REJECTED" ? "Meta דחתה את התבנית" : "התבנית הוגשה. Meta בודקת אותה, בדרך כלל תוך כמה דקות",
      data: r,
    };
  });
}

export async function deleteTemplateAction(templateId: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.templates");
    const t = await prisma.waTemplate.findUnique({ where: { id: id.parse(templateId) }, select: { id: true, title: true } });
    if (!t) throw new ActionError("התבנית לא נמצאה");
    await deleteTemplate(t.id);
    await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.template_delete", targetType: "waTemplate", targetId: t.id, targetName: t.title, ip: await requestIp() });
    refresh();
    return { message: `התבנית ״${t.title}״ נמחקה` };
  });
}

/**
 * The ready-made templates of an automation (by default the three messages to a client who didn't answer): added as
 * drafts, and submitted to Meta when the number is connected. The automation takes them where none was chosen yet.
 */
export async function addReadyTemplatesAction(auto: string = "noAnswer"): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.templates");
    // "all": every automation's ready-made templates at once
    const autos = auto === "all" ? Object.keys(READY_FOR) : [auto];
    if (autos.some((a) => !READY_FOR[a] || !isAutoKey(a))) throw new ActionError("אין תבניות מוכנות לאוטומציה הזו");
    const r = { created: 0, submitted: 0, updated: 0, problems: [] as string[] };
    for (const a of autos) {
      if (!isAutoKey(a)) continue;
      const keys = READY_FOR[a]!;
      const one = await addReadyTemplates(by(u), keys);
      r.created += one.created;
      r.submitted += one.submitted;
      r.updated += one.updated;
      r.problems.push(...one.problems);
      // the automation takes them where none was chosen yet (it stays off until someone turns it on)
      if (isManagement(u)) {
        const s = (await getAutoConfig())[a];
        const ids = keys.map((k) => one.ids[k] ?? null);
        const templateId = s.templateId ?? ids[0];
        const steps = s.steps.length ? s.steps.map((x, i) => (i === 0 ? templateId : (x ?? ids[i] ?? null))) : undefined;
        if (templateId !== s.templateId || (steps && steps.some((x, i) => x !== s.steps[i]))) await setAuto(a, { on: s.on, templateId, steps });
      }
    }
    await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.ready_templates", meta: { auto, created: r.created, submitted: r.submitted }, ip: await requestIp() });
    refresh();
    const made = r.created
      ? r.created === 1
        ? "נוספה תבנית אחת"
        : `נוספו ${r.created} תבניות`
      : r.updated
        ? `הקישור לוויז עודכן ב-${r.updated === 1 ? "תבנית אחת" : `${r.updated} תבניות`}`
        : "התבניות כבר קיימות";
    if (r.problems.length) return { message: `${made}. ${r.problems[0]}` };
    const one = r.created === 1;
    return { message: r.submitted ? `${made} ${r.submitted === 1 ? "והוגשה" : "והוגשו"} לאישור Meta` : waConfig() ? made : `${made} ${one ? "כטיוטה. היא תוגש" : "כטיוטות. הן יוגשו"} לאישור Meta כשהמספר העסקי יחובר` };
  });
}

export async function syncTemplatesAction(): Promise<ActionResult> {
  return run(async () => {
    await requireActionUser("whatsapp.templates");
    const r = await syncTemplates();
    refresh();
    return { message: r.added || r.changed ? `עודכן מ-Meta: ${r.added ? `${r.added} תבניות חדשות` : ""}${r.added && r.changed ? ", " : ""}${r.changed ? `${r.changed} שינויים` : ""}` : "הכול מעודכן. אין שינויים ב-Meta" };
  });
}

// ---------------------------------------------------------------- broadcasts

export type { PlanView } from "@/lib/whatsapp/broadcast";

/** A new draft, for the clients chosen on the clients list (or all of its filter). */
export async function newBroadcastAction(audience: unknown, name?: string): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.send");
    const newId = await createDraft(u, cleanAudience(audience), typeof name === "string" ? name : undefined);
    return { data: { id: newId } };
  });
}

const draftSchema = z.object({
  name: z.string().max(120).optional(),
  templateId: z.string().max(40).nullable().optional(),
  audience: z.unknown().optional(),
  skipRecent: z.boolean().optional(),
  fill: z.unknown().optional(),
  sendAt: z.string().max(40).nullable().optional(),
});

/** Saves what changed in a draft, and answers with who it will reach now. */
export async function saveBroadcastAction(broadcastId: string, input: z.input<typeof draftSchema>): Promise<ActionResult<PlanView>> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.send");
    const d = draftSchema.parse(input ?? {});
    let templateId: string | null | undefined = d.templateId;
    if (templateId) {
      const t = await prisma.waTemplate.findUnique({ where: { id: templateId }, select: { status: true } });
      if (!t || t.status !== "APPROVED") throw new ActionError("אפשר לבחור רק תבנית ש-Meta אישרה");
    }
    let sendAt: Date | null | undefined = undefined;
    if (d.sendAt !== undefined) {
      sendAt = d.sendAt ? new Date(d.sendAt) : null;
      if (sendAt && Number.isNaN(sendAt.getTime())) throw new ActionError("המועד לא תקין");
    }
    await saveDraft(id.parse(broadcastId), {
      ...(d.name !== undefined ? { name: d.name } : {}),
      ...(templateId !== undefined ? { templateId } : {}),
      ...(d.audience !== undefined ? { audience: cleanAudience(d.audience) } : {}),
      ...(d.skipRecent !== undefined ? { skipRecent: d.skipRecent } : {}),
      ...(d.fill !== undefined ? { fill: cleanFill(d.fill) } : {}),
      ...(sendAt !== undefined ? { sendAt } : {}),
    });
    return { data: await planView(u, broadcastId) };
  });
}

export async function broadcastPlanAction(broadcastId: string): Promise<ActionResult<PlanView>> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.send");
    return { data: await planView(u, id.parse(broadcastId)) };
  });
}

export async function confirmBroadcastAction(broadcastId: string): Promise<ActionResult<{ count: number; sendAt: string; cancelMs: number }>> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.send");
    const r = await confirmBroadcast(u, id.parse(broadcastId));
    const b = await prisma.broadcast.findUnique({ where: { id: broadcastId }, select: { name: true } });
    await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.broadcast_confirm", targetType: "broadcast", targetId: broadcastId, targetName: b?.name ?? null, meta: { recipients: r.count }, ip: await requestIp() });
    // no refresh here: the screen shows the seconds left to cancel, and opens the report by itself
    return { data: { count: r.count, sendAt: r.sendAt.toISOString(), cancelMs: CANCEL_MS } };
  });
}

export async function unconfirmBroadcastAction(broadcastId: string): Promise<ActionResult> {
  return run(async () => {
    await requireActionUser("whatsapp.send");
    await unconfirm(id.parse(broadcastId));
    refresh();
    return { message: "האישור בוטל. הדיוור חזר להיות טיוטה" };
  });
}

function control(broadcastId: string, action: "pause" | "resume" | "cancel"): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.send");
    const b = await prisma.broadcast.findUnique({ where: { id: id.parse(broadcastId) }, select: { id: true, name: true } });
    if (!b) throw new ActionError("הדיוור לא נמצא");
    if (action === "pause") await pauseBroadcast(b.id, u);
    else if (action === "resume") await resumeBroadcast(b.id);
    else await cancelBroadcast(b.id);
    await audit({ actorId: u.id, actorName: u.name, action: `whatsapp.broadcast_${action}`, targetType: "broadcast", targetId: b.id, targetName: b.name, ip: await requestIp() });
    refresh();
    return { message: action === "pause" ? "הדיוור נעצר" : action === "resume" ? "הדיוור ממשיך" : "הדיוור בוטל. מי שעוד לא קיבל אותו לא יקבל" };
  });
}

export async function pauseBroadcastAction(broadcastId: string): Promise<ActionResult> {
  return control(broadcastId, "pause");
}
export async function resumeBroadcastAction(broadcastId: string): Promise<ActionResult> {
  return control(broadcastId, "resume");
}
export async function cancelBroadcastAction(broadcastId: string): Promise<ActionResult> {
  return control(broadcastId, "cancel");
}

export async function deleteBroadcastAction(broadcastId: string): Promise<ActionResult> {
  return run(async () => {
    await requireActionUser("whatsapp.send");
    const r = await prisma.broadcast.deleteMany({ where: { id: id.parse(broadcastId), status: "DRAFT" } });
    if (!r.count) throw new ActionError("אפשר למחוק רק טיוטה");
    refresh();
    return { message: "הטיוטה נמחקה" };
  });
}

/** A new draft like an earlier broadcast: the same message, to the same clients or to some of them (e.g. who did not read). */
export async function copyBroadcastAction(broadcastId: string, who: "all" | "unread" | "failed" = "all"): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.send");
    const b = await prisma.broadcast.findUnique({ where: { id: id.parse(broadcastId) } });
    if (!b) throw new ActionError("הדיוור לא נמצא");
    let audience = cleanAudience(b.audience);
    if (who !== "all") {
      const rows = await prisma.broadcastRecipient.findMany({
        where: { broadcastId: b.id, ...(who === "unread" ? { status: { in: ["SENT", "DELIVERED"] }, repliedAt: null } : { status: "FAILED", errorCode: { not: 131026 } }) },
        select: { leadId: true },
      });
      if (!rows.length) throw new ActionError(who === "unread" ? "כל מי שקיבל את הדיוור כבר קרא אותו" : "אין הודעות שלא נמסרו ואפשר לשלוח שוב");
      audience = { mode: "ids", ids: rows.map((r) => r.leadId) };
    }
    const copy = await prisma.broadcast.create({
      data: { name: `${b.name}${who === "unread" ? " — למי שלא קרא" : who === "failed" ? " — שליחה חוזרת" : " (עותק)"}`.slice(0, 80), templateId: b.templateId, audience: audience as never, skipRecent: who === "all" ? b.skipRecent : false, fill: b.fill as never, createdById: u.id },
    });
    return { data: { id: copy.id } };
  });
}

/** Clients to add by hand to a broadcast: by name or phone, among the clients this person may see. */
export async function findBroadcastLeadsAction(q: string): Promise<ActionResult<{ id: string; name: string; phone: string; note: string }[]>> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.send");
    const text = String(q ?? "").trim().slice(0, 60);
    if (text.length < 2) return { data: [] };
    const digits = text.replace(/\D/g, "").replace(/^0/, "");
    const rows = await prisma.lead.findMany({
      where: { AND: [leadScope(u), { OR: [{ name: { contains: text, mode: "insensitive" } }, ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : [])] }] },
      orderBy: { lastActivityAt: "desc" },
      take: 8,
      select: { id: true, name: true, phone: true, consent: true, optOutAt: true, project: { select: { name: true } } },
    });
    return {
      data: rows.map((l) => ({
        id: l.id,
        name: l.name,
        phone: formatPhone(l.phone),
        note: l.optOutAt ? "ביקש הסרה מדיוורים" : !l.consent ? "בלי אישור דיוור" : (l.project?.name ?? ""),
      })),
    };
  });
}

export async function testBroadcastAction(broadcastId: string, phone: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.send");
    const p = normalizePhone(phone);
    if (!p) throw new ActionError("מספר הטלפון לא תקין", "phone");
    await testSend(u, id.parse(broadcastId), p);
    return { message: "הודעת הבדיקה נשלחה" };
  });
}

// ---------------------------------------------------------------- the number and the rules

export async function saveRulesAction(input: unknown): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.send");
    const r = cleanRules(input);
    await saveRules(r);
    await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.rules", meta: r as never, ip: await requestIp() });
    refresh();
    return { message: "הכללים נשמרו" };
  });
}

export async function checkConnectionAction(): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser();
    if (!can(u, "whatsapp.send") && !can(u, "whatsapp.templates") && !can(u, "settings.manage")) throw new ActionError("אין לך הרשאה לפעולה הזו");
    const cfg = requireConfig();
    const p = await refreshPhone();
    refresh();
    if (p.error) throw new ActionError(`החיבור לא עובד: ${p.error}`);
    // and make sure the clients' messages reach the system
    try {
      await apiSubscribeApp(cfg);
    } catch (e) {
      throw new ActionError(`המספר מחובר, אבל ההרשמה לעדכונים מ-Meta נכשלה: ${waErrorInfo(e instanceof WaApiError ? e.code : null, e instanceof Error ? e.message : null).text}`);
    }
    // Meta sends the number's messages to another address: they will never reach the system
    if (p.route?.url && !sameHook(p.route.url, waWebhookUrl())) throw new ActionError(`המספר מחובר, אבל Meta שולחת את ההודעות שלו לכתובת אחרת: ${p.route.url}`);
    return { message: "החיבור ל-Meta תקין" };
  });
}

/** Meta's own sample template (hello_world, in English), which every WhatsApp account has: proves messages go out. */
export async function testMessageAction(phone: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser();
    if (!can(u, "whatsapp.send") && !can(u, "settings.manage")) throw new ActionError("אין לך הרשאה לפעולה הזו");
    const cfg = requireConfig();
    const p = normalizePhone(phone);
    if (!p) throw new ActionError("מספר הטלפון לא תקין", "phone");
    try {
      await apiSendTemplate(cfg, waDigits(p), { name: "hello_world", language: "en_US", components: [] });
    } catch (e) {
      throw new ActionError(`ההודעה לא נשלחה: ${waErrorInfo(e instanceof WaApiError ? e.code : null, e instanceof Error ? e.message : null).text}`);
    }
    return { message: "הודעת בדיקה נשלחה. היא אמורה להגיע לטלפון תוך כמה שניות" };
  });
}

// ---------------------------------------------------------------- WhatsApp from the client's card, through the business number

export type LeadWaTemplate = { id: string; title: string; text: string; category: string };
/** How a message reaches this client: from the business number inside the system, or (no number connected) from the person's own WhatsApp. */
export type LeadWa = { mode: "own" } | { mode: "biz"; chatId: string; window: boolean; templates: LeadWaTemplate[]; autoMeet: boolean };

async function leadInScope(u: CurrentUser, leadId: string) {
  const lead = await prisma.lead.findFirst({
    where: { AND: [{ id: id.parse(leadId) }, leadScope(u)] },
    include: { owner: { select: { name: true } }, project: { select: { name: true } } },
  });
  if (!lead) throw new ActionError("הלקוח לא נמצא");
  return lead;
}

export async function leadWaAction(leadId: string): Promise<ActionResult<LeadWa>> {
  return run(async (): Promise<{ data: LeadWa }> => {
    const u = await requireActionUser();
    if (!waConfig() || !can(u, "whatsapp.chat")) return { data: { mode: "own" } };
    const lead = await leadInScope(u, leadId);
    const chat = await chatFor(lead.phone, lead.id);
    const marketingOk = lead.consent && !lead.optOutAt;
    const [rows, meeting, auto] = await Promise.all([
      prisma.waTemplate.findMany({ where: { status: "APPROVED", category: marketingOk ? { in: ["UTILITY", "MARKETING"] } : "UTILITY" }, orderBy: { title: "asc" } }),
      prisma.meeting.findFirst({ where: { leadId: lead.id, status: "set", startAt: { gte: new Date() } }, orderBy: { startAt: "asc" }, select: { startAt: true } }),
      getAutoConfig(),
    ]);
    // sent by hand: in the sender's name, as sendChatTemplate fills it
    const own = leadValues({ name: lead.name, owner: u.name, project: lead.project?.name, sender: u.name, meetingAt: meeting?.startAt });
    const templates: LeadWaTemplate[] = [];
    for (const t of rows) {
      // only templates the system can fill by itself, so one tap sends it
      const { values, missing } = resolveParams(t.body, own);
      if (missing.length) continue;
      templates.push({ id: t.id, title: t.title, text: fillBody(t.body, values), category: t.category });
    }
    return { data: { mode: "biz", chatId: chat.id, window: windowOpen(chat.lastInAt), templates, autoMeet: !!(auto.meetSet.on && auto.meetSet.templateId) } };
  });
}

export async function sendLeadTextAction(leadId: string, text: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.chat");
    const lead = await leadInScope(u, leadId);
    const chat = await chatFor(lead.phone, lead.id);
    await sendChatText(by(u), chat.id, String(text ?? ""));
    revalidatePath("/whatsapp");
    refresh();
    return { message: "ההודעה נשלחה מהמספר העסקי" };
  });
}

export async function sendLeadTemplateAction(leadId: string, templateId: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("whatsapp.chat");
    const lead = await leadInScope(u, leadId);
    const chat = await chatFor(lead.phone, lead.id);
    await sendChatTemplate(by(u), chat.id, id.parse(templateId));
    revalidatePath("/whatsapp");
    refresh();
    return { message: "ההודעה נשלחה מהמספר העסקי" };
  });
}
