// Conversations with numbers that aren't clients ("לא משויכים"): a message from an unknown number stays a conversation,
// with no client card, until someone adds it as a client. And the cards WhatsApp opened by itself before that, to clean up.
import { prisma, type Tx } from "@/lib/db";
import * as crm from "@/lib/crm/service";
import { formatPhone } from "@/lib/phone";
import type { Recorder } from "@/lib/undo";
import { previewOf } from "./chat";
import { WaUserError } from "./config";
import { isOptOutText } from "./rules";

type By = { id: string; name: string };

/**
 * What happens to a message from a number that isn't a client. The business number may also be someone's private
 * WhatsApp (it works in the phone app too), so by default such messages are not saved at all: they stay only in the
 * app on the phone. Keeping them under "לא משויכים", to add leads from them, is a choice on the settings screen.
 */
export const UNKNOWN_KEY = "whatsapp.unknownNumbers";
export type UnknownMode = "drop" | "keep";
export async function unknownMode(): Promise<UnknownMode> {
  const row = await prisma.setting.findUnique({ where: { key: UNKNOWN_KEY } });
  return row?.value === "keep" ? "keep" : "drop";
}
export async function setUnknownMode(mode: UnknownMode): Promise<void> {
  await prisma.setting.upsert({ where: { key: UNKNOWN_KEY }, create: { key: UNKNOWN_KEY, value: mode }, update: { value: mode } });
}

/** Deletes conversations with numbers that aren't clients, with all their messages: the chosen ones, or all of them. A client's conversation is never deleted here. */
export async function deleteUnassignedChats(ids?: string[]): Promise<number> {
  const r = await prisma.waChat.deleteMany({ where: { leadId: null, ...(ids ? { id: { in: ids } } : {}) } });
  return r.count;
}

/** At most this many earlier messages go onto the card when a conversation becomes a client. */
const BACKFILL = 500;

/**
 * A conversation becomes a client: a card with the name from WhatsApp, the phone and the source "וואטסאפ", assigned by
 * the rules for new clients, and the conversation so far on its timeline. A number that has meanwhile become a client
 * (from Facebook, say) is linked to that card instead.
 */
export async function addChatAsLead(
  tx: Tx,
  rec: Recorder,
  chatId: string,
  by: By,
): Promise<{ leadId: string; name: string; created: boolean; ownerId: string | null; ownerName: string | null; optOut: boolean }> {
  const chat = await tx.waChat.findUnique({ where: { id: chatId } });
  if (!chat) throw new WaUserError("השיחה לא נמצאה");
  if (chat.leadId) throw new WaUserError("השיחה כבר משויכת ללקוח");
  // remembered before anything links it, so undo puts the conversation back under "לא משויכים"
  await rec.before("waChat", chat.id, ["leadId"]);
  const existing = await tx.lead.findUnique({ where: { phone: chat.phone }, select: { id: true, name: true, ownerId: true, owner: { select: { name: true } } } });
  let lead: { id: string; name: string; ownerId: string | null; ownerName: string | null; created: boolean };
  if (existing) lead = { id: existing.id, name: existing.name, ownerId: existing.ownerId, ownerName: existing.owner?.name ?? null, created: false };
  else {
    const name = chat.profileName?.trim() || formatPhone(chat.phone);
    const r = await crm.createOrMergeLead(tx, rec, { name, phone: chat.phone, source: "וואטסאפ", owner: "default" }, by);
    lead = { id: r.leadId, name, ownerId: r.ownerId, ownerName: r.ownerName, created: !r.duplicate };
  }
  // a new card already took the conversation along; otherwise it is linked here, once
  const linked = await tx.waChat.updateMany({ where: { id: chat.id, OR: [{ leadId: null }, { leadId: lead.id }] }, data: { leadId: lead.id } });
  if (!linked.count) throw new WaUserError("השיחה כבר משויכת ללקוח");

  // the conversation so far, on the client's card, at the times it happened
  const msgs = (await tx.waMessage.findMany({ where: { chatId: chat.id, kind: { not: "reaction" } }, orderBy: { createdAt: "desc" }, take: BACKFILL })).reverse();
  if (msgs.length) {
    const rows = await tx.activity.createManyAndReturn({
      data: msgs.map((m) => ({
        leadId: lead.id,
        kind: "wa",
        direction: m.direction,
        text: (m.text || previewOf(m.kind, "")).slice(0, 2000),
        auto: m.direction === "out" ? (m.via === "app" ? "נשלח מאפליקציית וואטסאפ בטלפון" : m.userId ? null : "נשלח אוטומטית") : null,
        userId: m.userId ?? null,
        createdAt: m.createdAt,
      })),
      select: { id: true },
    });
    for (const r of rows) rec.created("activity", r.id);
    const last = msgs[msgs.length - 1].createdAt;
    const cur = await tx.lead.findUnique({ where: { id: lead.id }, select: { lastActivityAt: true } });
    if (!cur?.lastActivityAt || cur.lastActivityAt < last) {
      await rec.before("lead", lead.id, ["lastActivityAt"]);
      await tx.lead.update({ where: { id: lead.id }, data: { lastActivityAt: last } });
    }
  }
  // asked to be removed before becoming a client: a removal word alone
  const optOut = msgs.some((m) => m.direction === "in" && (m.kind === "text" || m.kind === "button") && isOptOutText(m.text));
  return { leadId: lead.id, name: lead.name, created: lead.created, ownerId: lead.ownerId, ownerName: lead.ownerName, optOut };
}

/** A card WhatsApp opened by itself (before conversations from unknown numbers stayed unassigned), and what was done in it since. */
export type AutoLead = {
  id: string;
  name: string;
  phone: string;
  createdAt: Date;
  ownerName: string | null;
  status: string;
  /** what people did in the card: calls, notes, status changes, meetings, tasks done */
  work: string[];
};

/** Cards opened by a WhatsApp message: source "וואטסאפ", nobody added them, and their conversation began with them. */
export async function autoMadeLeads(): Promise<AutoLead[]> {
  const leads = await prisma.lead.findMany({
    where: { source: "וואטסאפ", createdById: null, waChat: { isNot: null } },
    orderBy: { createdAt: "desc" },
    take: 300,
    select: {
      id: true,
      name: true,
      phone: true,
      createdAt: true,
      status: true,
      owner: { select: { name: true } },
      waChat: { select: { createdAt: true } },
      _count: { select: { meetings: true } },
    },
  });
  // the conversation was opened with the card (the same message), not long after it
  const made = leads.filter((l) => l.waChat && Math.abs(l.waChat.createdAt.getTime() - l.createdAt.getTime()) < 2 * 60_000);
  if (!made.length) return [];
  const ids = made.map((l) => l.id);
  const [acts, tasks] = await Promise.all([
    prisma.activity.groupBy({ by: ["leadId"], where: { leadId: { in: ids }, userId: { not: null }, kind: { not: "wa" } }, _count: { _all: true } }),
    prisma.task.groupBy({ by: ["leadId"], where: { leadId: { in: ids }, done: true, voided: false }, _count: { _all: true } }),
  ]);
  const actN = new Map(acts.map((a) => [a.leadId, a._count._all]));
  const taskN = new Map(tasks.map((t) => [t.leadId, t._count._all]));
  return made.map((l) => {
    const work: string[] = [];
    const a = actN.get(l.id) ?? 0;
    const t = taskN.get(l.id) ?? 0;
    if (l.status !== "new") work.push("הסטטוס שונה");
    if (a) work.push(a === 1 ? "פעולה אחת של הצוות" : `${a} פעולות של הצוות`);
    if (l._count.meetings) work.push(l._count.meetings === 1 ? "פגישה" : `${l._count.meetings} פגישות`);
    if (t) work.push(t === 1 ? "משימה שבוצעה" : `${t} משימות שבוצעו`);
    return { id: l.id, name: l.name, phone: l.phone, createdAt: l.createdAt, ownerName: l.owner?.name ?? null, status: l.status, work };
  });
}

/**
 * Removes cards WhatsApp opened by itself. Only those cards: anything else in the list is ignored. Their conversations
 * are deleted with them, or stay under "לא משויכים"; their meetings stay in the meetings list under the client's name.
 */
export async function removeAutoLeads(ids: string[], opts: { chats?: boolean } = {}): Promise<{ id: string; name: string }[]> {
  const allowed = new Map((await autoMadeLeads()).map((l) => [l.id, l]));
  const pick = [...new Set(ids)].filter((id) => allowed.has(id));
  const gone: { id: string; name: string }[] = [];
  for (const id of pick) {
    const l = allowed.get(id)!;
    await prisma.$transaction([
      prisma.meeting.updateMany({ where: { leadId: id, clientName: null }, data: { clientName: l.name } }),
      prisma.lead.delete({ where: { id } }),
      // and its conversation too, when it was a private one
      ...(opts.chats ? [prisma.waChat.deleteMany({ where: { phone: l.phone, leadId: null } })] : []),
    ]);
    gone.push({ id, name: l.name });
  }
  return gone;
}
