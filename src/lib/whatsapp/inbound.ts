// Deliveries from Meta's webhook for the business number: what happened to our messages (sent, delivered, read,
// failed), the clients' messages, and Meta's answers about templates. Meta may send a delivery more than once;
// nothing here is done twice.
import { prisma } from "@/lib/db";
import { normalizePhone, formatPhone } from "@/lib/phone";
import { sendToUser } from "@/lib/push";
import { Recorder } from "@/lib/undo";
import * as crm from "@/lib/crm/service";
import { stopFlow } from "@/lib/flows";
import { takeAct } from "./acts";
import { apiSendText } from "./api";
import { waConfig } from "./config";
import { chatFor, previewOf, waActivity } from "./chat";
import { waErrorInfo } from "./errors";
import { setOptOut } from "./optout";
import { getRules, isOptOutText } from "./rules";
import { OPTOUT_PAYLOAD, rejectionText } from "./templates";

type Json = Record<string, unknown>;

export type WaStatus = { id: string; status: string; timestamp?: string; recipient_id?: string; errors?: { code?: number; title?: string; message?: string }[] };

const ORDER = ["QUEUED", "SENDING", "SENT", "DELIVERED", "READ"];

/** What happened to a message we sent. Statuses may come out of order ("read" before "delivered"): they only move forward. */
export async function takeStatus(s: WaStatus): Promise<void> {
  if (!s?.id) return;
  const at = s.timestamp && /^\d+$/.test(s.timestamp) ? new Date(Number(s.timestamp) * 1000) : new Date();
  const st = String(s.status ?? "").toUpperCase();
  if (st === "FAILED") {
    const err = s.errors?.[0];
    const code = typeof err?.code === "number" ? err.code : null;
    const info = waErrorInfo(code, err?.message || err?.title);
    await prisma.waMessage.updateMany({ where: { waId: s.id, status: { notIn: ["DELIVERED", "READ"] } }, data: { status: "FAILED", errorCode: code, error: info.text } });
    const rcp = await prisma.broadcastRecipient.findUnique({ where: { waId: s.id }, select: { id: true, leadId: true, status: true, broadcastId: true } });
    if (rcp && rcp.status !== "DELIVERED" && rcp.status !== "READ") await prisma.broadcastRecipient.update({ where: { id: rcp.id }, data: { status: "FAILED", errorCode: code, error: info.text } });
    const msg = await prisma.waMessage.findUnique({ where: { waId: s.id }, select: { chat: { select: { leadId: true } } } });
    const leadId = rcp?.leadId ?? msg?.chat.leadId;
    if (info.kind === "optout" && leadId) await setOptOut(leadId, "meta", null);
    if (info.kind === "pause" && rcp) await prisma.broadcast.updateMany({ where: { id: rcp.broadcastId, status: "SENDING" }, data: { status: "PAUSED", pausedWhy: info.text } });
    return;
  }
  const rank = ORDER.indexOf(st);
  if (rank < 2) return;
  const lower = ORDER.slice(0, rank);
  const stamp = st === "DELIVERED" ? { deliveredAt: at } : st === "READ" ? { readAt: at } : {};
  await prisma.waMessage.updateMany({ where: { waId: s.id, status: { in: lower } }, data: { status: st, ...stamp } });
  await prisma.broadcastRecipient.updateMany({ where: { waId: s.id, status: { in: lower } }, data: { status: st, ...stamp } });
  if (st === "READ") {
    await prisma.waMessage.updateMany({ where: { waId: s.id, deliveredAt: null }, data: { deliveredAt: at } });
    await prisma.broadcastRecipient.updateMany({ where: { waId: s.id, deliveredAt: null }, data: { deliveredAt: at } });
  }
}

type InMessage = {
  id: string;
  from: string;
  timestamp?: string;
  type: string;
  context?: { id?: string };
  text?: { body?: string };
  button?: { text?: string; payload?: string };
  interactive?: { type?: string; button_reply?: { id?: string; title?: string }; list_reply?: { id?: string; title?: string } };
  reaction?: { message_id?: string; emoji?: string };
  location?: { latitude?: number; longitude?: number; name?: string; address?: string };
  contacts?: { name?: { formatted_name?: string }; phones?: { phone?: string }[] }[];
} & Partial<Record<"image" | "video" | "audio" | "document" | "sticker", { id?: string; mime_type?: string; caption?: string; filename?: string }>>;

const MEDIA = ["image", "video", "audio", "document", "sticker"] as const;

/** A client's message, in words the system keeps: what kind, the text, a file. */
function readMessage(m: InMessage): { kind: string; text: string; mediaId?: string; mediaType?: string; mediaName?: string; payload?: string } {
  switch (m.type) {
    case "text":
      return { kind: "text", text: m.text?.body ?? "" };
    case "button":
      return { kind: "button", text: m.button?.text ?? "", payload: m.button?.payload };
    case "interactive": {
      const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
      return { kind: "interactive", text: r?.title ?? "", payload: r?.id };
    }
    case "reaction":
      return { kind: "reaction", text: m.reaction?.emoji ?? "" };
    case "location": {
      const l = m.location ?? {};
      const where = [l.name, l.address].filter(Boolean).join(", ");
      const map = l.latitude != null && l.longitude != null ? `https://maps.google.com/?q=${l.latitude},${l.longitude}` : "";
      return { kind: "location", text: [where, map].filter(Boolean).join("\n") };
    }
    case "contacts":
      return { kind: "contacts", text: (m.contacts ?? []).map((c) => [c.name?.formatted_name, c.phones?.[0]?.phone].filter(Boolean).join(" ")).join("\n") };
  }
  const media = MEDIA.find((k) => k === m.type);
  if (media) {
    const f = m[media] ?? {};
    return { kind: media, text: f.caption ?? "", mediaId: f.id, mediaType: f.mime_type, mediaName: f.filename };
  }
  return { kind: "unsupported", text: "הודעה מסוג שהמערכת לא מציגה. אפשר לראות אותה באפליקציית הוואטסאפ העסקית" };
}

/** The client of a phone number; a new number becomes a new client from the source "וואטסאפ". */
async function leadFor(phone: string, name: string | null): Promise<{ id: string; ownerId: string | null; name: string }> {
  const found = await prisma.lead.findUnique({ where: { phone }, select: { id: true, ownerId: true, name: true } });
  if (found) return found;
  const made = await prisma.$transaction(async (tx) => {
    const rec = new Recorder(tx);
    return crm.createOrMergeLead(tx, rec, { name: name?.trim() || formatPhone(phone), phone, source: "וואטסאפ", owner: "default" }, null);
  });
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: made.leadId }, select: { id: true, ownerId: true, name: true } });
  return lead;
}

/** One message from a client. */
async function takeMessage(m: InMessage, profileName: string | null): Promise<void> {
  if (!m?.id || !m.from) return;
  if (await prisma.waMessage.findUnique({ where: { waId: m.id }, select: { id: true } })) return;
  const phone = normalizePhone(`+${m.from.replace(/\D/g, "")}`) ?? `+${m.from.replace(/\D/g, "")}`;
  const at = m.timestamp && /^\d+$/.test(m.timestamp) ? new Date(Number(m.timestamp) * 1000) : new Date();
  const r = readMessage(m);
  const lead = await leadFor(phone, profileName);
  const chat = await chatFor(phone, lead.id);
  try {
    await prisma.waMessage.create({
      data: { chatId: chat.id, direction: "in", waId: m.id, kind: r.kind, text: r.text, replyTo: m.context?.id ?? (m.type === "reaction" ? (m.reaction?.message_id ?? null) : null), mediaId: r.mediaId ?? null, mediaType: r.mediaType ?? null, mediaName: r.mediaName ?? null, status: "RECEIVED", createdAt: at },
    });
  } catch (e) {
    // the same delivery, twice at once
    if ((e as { code?: string }).code === "P2002") return;
    throw e;
  }
  const reaction = r.kind === "reaction";
  const preview = reaction ? `תגובה ${r.text} להודעה` : previewOf(r.kind, r.text);
  await prisma.waChat.update({
    where: { id: chat.id },
    data: {
      ...(reaction ? {} : { lastInAt: chat.lastInAt && chat.lastInAt > at ? chat.lastInAt : at }),
      lastAt: at,
      preview,
      unread: { increment: 1 },
      listed: true,
      ...(profileName ? { profileName } : {}),
    },
  });

  // an answer to a broadcast
  const rcp = m.context?.id
    ? await prisma.broadcastRecipient.findUnique({ where: { waId: m.context.id }, include: { broadcast: { select: { name: true } } } })
    : await prisma.broadcastRecipient.findFirst({ where: { leadId: lead.id, sentAt: { gte: new Date(at.getTime() - 7 * 86_400_000) } }, orderBy: { sentAt: "desc" }, include: { broadcast: { select: { name: true } } } });
  if (rcp && !rcp.repliedAt && !reaction) await prisma.broadcastRecipient.update({ where: { id: rcp.id }, data: { repliedAt: at, ...(rcp.status === "SENT" || rcp.status === "DELIVERED" ? { status: "READ", readAt: at } : {}) } });

  const quoted = r.text ? `״${r.text.slice(0, 500)}״` : previewOf(r.kind, "");
  if (!reaction) await waActivity(lead.id, { direction: "in", text: rcp && !rcp.repliedAt ? `תשובה לדיוור ״${rcp.broadcast.name}״: ${quoted}` : r.text || previewOf(r.kind, ""), touch: true });

  // asking to be removed: a removal word alone, or the removal button
  const optout = (r.kind === "button" || r.kind === "interactive") && r.payload === OPTOUT_PAYLOAD ? "button" : (r.kind === "text" || r.kind === "button") && isOptOutText(r.text) ? "word" : null;
  if (optout) {
    const fresh = await setOptOut(lead.id, optout, null);
    if (rcp) await prisma.broadcastRecipient.update({ where: { id: rcp.id }, data: { optedOutAt: at } }).catch(() => {});
    const cfg = waConfig();
    if (fresh && cfg) {
      const rules = await getRules();
      try {
        const waId = await apiSendText(cfg, phone.replace(/\D/g, ""), rules.optOutReply);
        await prisma.waMessage.create({ data: { chatId: chat.id, direction: "out", waId, kind: "text", text: rules.optOutReply, status: "SENT" } });
      } catch (e) {
        console.error("[whatsapp] removal reply failed", e instanceof Error ? e.message : e);
      }
    }
  }

  // any answer stops the automatic messages; a tap on an acting button does more (a task, a choice of time or reason)
  let acted: Awaited<ReturnType<typeof takeAct>> = null;
  if (!reaction) {
    try {
      if (r.kind === "button" || r.kind === "interactive") acted = await takeAct(lead, { id: chat.id, phone }, r.payload);
      if (!acted) await stopFlow(lead.id, "replied");
    } catch (e) {
      console.error("[whatsapp] could not act on a tap", e);
    }
  }

  // the client manager hears about it on the phone (unless the tap already sent its own alert)
  if (lead.ownerId && !reaction && acted !== "alerted")
    await sendToUser(lead.ownerId, { title: `וואטסאפ מ${lead.name}`, body: preview, url: `/whatsapp?c=${chat.id}`, tag: `wa-${chat.id}` }).catch((e) => console.error("[whatsapp] notification failed", e));
}

type TemplateUpdate = { event?: string; message_template_id?: string | number; message_template_name?: string; reason?: string; other_info?: { title?: string; description?: string } };

/** Meta's answer about a template: approved, rejected, paused. A paused or disabled template stops its broadcasts. */
export async function takeTemplateUpdate(v: TemplateUpdate): Promise<void> {
  const metaId = v.message_template_id != null ? String(v.message_template_id) : null;
  const t = (metaId && (await prisma.waTemplate.findUnique({ where: { metaId } }))) || (v.message_template_name ? await prisma.waTemplate.findFirst({ where: { name: v.message_template_name } }) : null);
  if (!t) return;
  const event = String(v.event ?? "").toUpperCase();
  const status = event === "REINSTATED" || event === "FLAGGED" ? "APPROVED" : event;
  if (!["APPROVED", "REJECTED", "PAUSED", "DISABLED", "PENDING", "PENDING_DELETION", "DELETED", "IN_APPEAL"].includes(status)) return;
  const reason =
    status === "REJECTED"
      ? rejectionText(v.reason)
      : status === "PAUSED"
        ? v.other_info?.description || "Meta השהתה את התבנית כי לקוחות חסמו את המספר או דיווחו עליו. אפשר לנסות שוב אחרי ההשהיה, או לנסח אותה מחדש."
        : status === "DISABLED"
          ? "Meta השביתה את התבנית אחרי כמה השהיות. אפשר ליצור תבנית חדשה בניסוח אחר."
          : event === "FLAGGED"
            ? "Meta סימנה את התבנית בגלל תגובות של לקוחות. אם זה יימשך היא תושהה."
            : null;
  await prisma.waTemplate.update({ where: { id: t.id }, data: { status, reason, ...(metaId && !t.metaId ? { metaId } : {}) } });
  if (status === "PAUSED" || status === "DISABLED")
    await prisma.broadcast.updateMany({ where: { templateId: t.id, status: { in: ["SENDING", "SCHEDULED"] } }, data: { status: "PAUSED", pausedWhy: `התבנית ״${t.title}״ ${status === "PAUSED" ? "הושהתה" : "הושבתה"} על ידי Meta` } });
  if (t.createdById && t.status !== status && (status === "APPROVED" || status === "REJECTED" || status === "PAUSED"))
    await sendToUser(t.createdById, {
      title: status === "APPROVED" ? "התבנית אושרה" : status === "REJECTED" ? "התבנית נדחתה" : "התבנית הושהתה",
      body: `״${t.title}״${reason ? `: ${reason}` : ""}`,
      url: `/whatsapp/templates/${t.id}`,
      tag: `wa-tpl-${t.id}`,
    }).catch(() => {});
}

async function takeCategoryUpdate(v: { message_template_id?: string | number; previous_category?: string; new_category?: string }) {
  if (v.message_template_id == null || !v.new_category) return;
  const t = await prisma.waTemplate.findUnique({ where: { metaId: String(v.message_template_id) } });
  if (!t || t.category === v.new_category) return;
  await prisma.waTemplate.update({ where: { id: t.id }, data: { category: v.new_category, categoryWas: v.previous_category ?? t.category } });
}

export const PHONE_KEY = "whatsapp.phone";
/** When the last delivery came from Meta, to show the webhook works. */
export const HOOK_KEY = "whatsapp.lastHook";

/** One delivery: every change in it. Returns how many could not be taken, so Meta sends the delivery again. */
export async function takeDelivery(body: unknown): Promise<number> {
  const b = body as { object?: string; entry?: { changes?: { field?: string; value?: Json }[] }[] };
  if (b?.object !== "whatsapp_business_account" || !Array.isArray(b.entry)) return 0;
  let failed = 0;
  const safely = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      failed++;
      console.error(`[whatsapp] could not take ${what}`, e);
    }
  };
  for (const e of b.entry) {
    for (const c of Array.isArray(e?.changes) ? e.changes : []) {
      const v = (c?.value ?? {}) as Json;
      if (c?.field === "messages") {
        const contacts = (Array.isArray(v.contacts) ? v.contacts : []) as { wa_id?: string; profile?: { name?: string } }[];
        for (const s of (Array.isArray(v.statuses) ? v.statuses : []) as WaStatus[]) await safely("status", () => takeStatus(s));
        for (const m of (Array.isArray(v.messages) ? v.messages : []) as InMessage[]) {
          const name = contacts.find((x) => x.wa_id === m.from)?.profile?.name ?? contacts[0]?.profile?.name ?? null;
          await safely("message", () => takeMessage(m, name));
        }
      } else if (c?.field === "message_template_status_update") await safely("template update", () => takeTemplateUpdate(v as TemplateUpdate));
      else if (c?.field === "template_category_update") await safely("category update", () => takeCategoryUpdate(v));
      else if (c?.field === "phone_number_quality_update") {
        await safely("quality update", async () => {
          const row = await prisma.setting.findUnique({ where: { key: PHONE_KEY } });
          const prev = (row?.value ?? {}) as Json;
          const value = { ...prev, qualityEvent: v.event ?? null, limit: v.current_limit ?? prev.limit ?? null, at: new Date().toISOString() };
          await prisma.setting.upsert({ where: { key: PHONE_KEY }, create: { key: PHONE_KEY, value: value as never }, update: { value: value as never } });
        });
      }
    }
  }
  return failed;
}

/** The pretend number only: a client's message, as if Meta had delivered it. */
export async function fakeIncoming(phone: string, text: string, name: string | null): Promise<void> {
  const digits = phone.replace(/\D/g, "");
  await takeMessage({ id: `wamid.FAKEIN${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, from: digits, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }, name);
}
