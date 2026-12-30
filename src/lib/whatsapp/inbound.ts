// Deliveries from Meta's webhook for the business number: what happened to our messages (sent, delivered, read,
// failed), the clients' messages, and Meta's answers about templates. Meta may send a delivery more than once;
// nothing here is done twice.
import { prisma } from "@/lib/db";
import { normalizePhone } from "@/lib/phone";
import { sendToUser } from "@/lib/push";
import { stopFlow } from "@/lib/flows";
import { unknownMode } from "./unassigned";
import { meetingAct, meetingWordOf, takeAct } from "./acts";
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

type Echo = {
  id: string;
  from?: string;
  /** the client's number; Meta leaves it out when the client hides it */
  to?: string;
  timestamp?: string;
  type: string;
  text?: { body?: string };
  revoke?: { original_message_id?: string };
  edit?: { original_message_id?: string; message?: { type?: string; text?: { body?: string } } };
} & Partial<Record<"image" | "video" | "audio" | "document" | "sticker", { id?: string; mime_type?: string; caption?: string; filename?: string }>>;

/**
 * A message someone sent from the WhatsApp Business app on the phone (the number works in the app and in the system
 * together). It joins the conversation as sent from the app, and counts as the client's last activity. A number that
 * is not a client gets a conversation of its own, under "לא משויכים", and no client card.
 */
async function takeEcho(e: Echo): Promise<"dropped" | void> {
  if (!e?.id) return;
  if (await prisma.waMessage.findUnique({ where: { waId: e.id }, select: { id: true } })) return;
  // deleted or edited in the app: the message as it is now
  if (e.type === "revoke") {
    if (e.revoke?.original_message_id) await prisma.waMessage.updateMany({ where: { waId: e.revoke.original_message_id }, data: { kind: "text", text: "ההודעה נמחקה באפליקציה", mediaId: null } });
    return;
  }
  if (e.type === "edit") {
    const body = e.edit?.message?.text?.body;
    if (e.edit?.original_message_id && body) await prisma.waMessage.updateMany({ where: { waId: e.edit.original_message_id }, data: { text: body } });
    return;
  }
  const digits = (e.to ?? "").replace(/\D/g, "");
  if (!digits) return;
  const phone = normalizePhone(`+${digits}`) ?? `+${digits}`;
  const at = e.timestamp && /^\d+$/.test(e.timestamp) ? new Date(Number(e.timestamp) * 1000) : new Date();
  const r = readMessage({ ...e, from: digits } as InMessage);
  const lead = await prisma.lead.findUnique({ where: { phone }, select: { id: true } });
  // to a number that isn't a client: a private message, not saved (unless the settings keep such conversations)
  if (!lead && (await unknownMode()) === "drop") return "dropped";
  const chat = await chatFor(phone, lead?.id ?? null);
  try {
    await prisma.waMessage.create({
      data: { chatId: chat.id, direction: "out", waId: e.id, kind: r.kind, text: r.text, mediaId: r.mediaId ?? null, mediaType: r.mediaType ?? null, mediaName: r.mediaName ?? null, status: "SENT", via: "app", createdAt: at },
    });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return;
    throw err;
  }
  // someone answered from the phone: the conversation no longer waits for a reply in the system
  await prisma.waChat.update({ where: { id: chat.id }, data: { lastAt: chat.lastAt > at ? chat.lastAt : at, preview: previewOf(r.kind, r.text), unread: 0, listed: true } });
  if (lead) {
    await waActivity(lead.id, { direction: "out", text: r.text || previewOf(r.kind, ""), auto: "נשלח מאפליקציית וואטסאפ בטלפון", touch: true });
    // someone is talking with the client: the automatic messages stop
    await stopFlow(lead.id, "app");
  }
}

/**
 * One message to the business number. From a client it goes into the client's conversation and card. A number that
 * isn't a client is not saved at all (the number may be someone's private WhatsApp too), unless the settings keep such
 * messages: then it stays a conversation of its own under "לא משויכים", with no card, client manager or alert.
 */
async function takeMessage(m: InMessage, profileName: string | null): Promise<"dropped" | void> {
  if (!m?.id || !m.from) return;
  if (await prisma.waMessage.findUnique({ where: { waId: m.id }, select: { id: true } })) return;
  const phone = normalizePhone(`+${m.from.replace(/\D/g, "")}`) ?? `+${m.from.replace(/\D/g, "")}`;
  const at = m.timestamp && /^\d+$/.test(m.timestamp) ? new Date(Number(m.timestamp) * 1000) : new Date();
  const r = readMessage(m);
  const lead = await prisma.lead.findUnique({ where: { phone }, select: { id: true, ownerId: true, name: true } });
  if (!lead && (await unknownMode()) === "drop") return "dropped";
  const chat = await chatFor(phone, lead?.id ?? null);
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

  // not a client: kept in the conversation, nothing else
  if (!lead) return;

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
      // a typed answer about the coming meeting: "1" confirms, a car number, "לא צריך חנייה"
      else if (r.kind === "text") {
        const w = meetingWordOf(r.text);
        if (w) acted = await meetingAct(lead, { id: chat.id, phone }, w.act, w.car ?? null, new Date(), true);
      }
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
/** The last deliveries from Meta, in short, for the settings screen: what came and what became of it. */
export const HOOK_LOG_KEY = "whatsapp.hookLog";
/** Meta's last word about the account, e.g. that it disconnected the number from the system. */
export const ACCOUNT_KEY = "whatsapp.account";

/** One delivery, in short: what it held and what became of it. No message text and no numbers of clients. */
export type DeliveryNote = { at: string; fields: string[]; messages: number; statuses: number; echoes: number; skipped: string[]; errors: string[] };
export const newNote = (): DeliveryNote => ({ at: new Date().toISOString(), fields: [], messages: 0, statuses: 0, echoes: 0, skipped: [], errors: [] });

/** Deliveries turned away because the signature didn't match: how many, and the last one. Written at most once a minute. */
export const BAD_SIG_KEY = "whatsapp.badSignature";
let badSigAt = 0;
let badSigPending = 0;
export async function noteBadSignature(now = Date.now()): Promise<void> {
  badSigPending++;
  if (now - badSigAt < 60_000) return;
  badSigAt = now;
  const add = badSigPending;
  badSigPending = 0;
  const row = await prisma.setting.findUnique({ where: { key: BAD_SIG_KEY } });
  const prev = (row?.value ?? {}) as { count?: number };
  const value = { count: (prev.count ?? 0) + add, at: new Date(now).toISOString() };
  await prisma.setting.upsert({ where: { key: BAD_SIG_KEY }, create: { key: BAD_SIG_KEY, value: value as never }, update: { value: value as never } });
}

/** Keeps the last 30 notes. */
export async function logDelivery(note: DeliveryNote): Promise<void> {
  const row = await prisma.setting.findUnique({ where: { key: HOOK_LOG_KEY } });
  const list = [note, ...(Array.isArray(row?.value) ? (row.value as DeliveryNote[]) : [])].slice(0, 30);
  await prisma.setting.upsert({ where: { key: HOOK_LOG_KEY }, create: { key: HOOK_LOG_KEY, value: list as never }, update: { value: list as never } });
}

/** A change about another phone number of the same app (Meta's test number, say) is left alone. */
function otherNumber(v: Json): string | null {
  const cfg = waConfig();
  const id = (v.metadata as { phone_number_id?: unknown } | undefined)?.phone_number_id;
  if (!cfg || cfg.fake || id == null || String(id) === cfg.phoneId) return null;
  return String(id);
}

/** One delivery: every change in it. Returns how many could not be taken, so Meta sends the delivery again. */
export async function takeDelivery(body: unknown, note: DeliveryNote = newNote()): Promise<number> {
  const b = body as { object?: string; entry?: { changes?: { field?: string; value?: Json }[] }[] };
  if (b?.object !== "whatsapp_business_account" || !Array.isArray(b.entry)) return 0;
  let failed = 0;
  const safely = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      failed++;
      note.errors.push(`${what}: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 200)}`);
      console.error(`[whatsapp] could not take ${what}`, e);
    }
  };
  for (const e of b.entry) {
    for (const c of Array.isArray(e?.changes) ? e.changes : []) {
      const v = (c?.value ?? {}) as Json;
      if (c?.field && !note.fields.includes(c.field)) note.fields.push(c.field);
      if ((c?.field === "messages" || c?.field === "smb_message_echoes") && otherNumber(v)) {
        note.skipped.push(`עדכון של מספר אחר באפליקציה (${otherNumber(v)})`);
        continue;
      }
      if (c?.field === "messages") {
        const contacts = (Array.isArray(v.contacts) ? v.contacts : []) as { wa_id?: string; profile?: { name?: string } }[];
        const statuses = (Array.isArray(v.statuses) ? v.statuses : []) as WaStatus[];
        note.statuses += statuses.length;
        for (const s of statuses) await safely("status", () => takeStatus(s));
        for (const m of (Array.isArray(v.messages) ? v.messages : []) as InMessage[]) {
          // a client who hides the phone number (a WhatsApp username): the system works by numbers
          if (!m?.from) {
            note.skipped.push("הודעה מלקוח שמסתיר את מספר הטלפון");
            continue;
          }
          note.messages++;
          const name = contacts.find((x) => x.wa_id === m.from)?.profile?.name ?? contacts[0]?.profile?.name ?? null;
          await safely("message", async () => {
            if ((await takeMessage(m, name)) === "dropped") note.skipped.push("הודעה ממספר שאינו לקוח: לא נשמרה");
          });
        }
      } else if (c?.field === "smb_message_echoes") {
        for (const m of (Array.isArray(v.message_echoes) ? v.message_echoes : []) as Echo[]) {
          note.echoes++;
          await safely("message from the app", async () => {
            if ((await takeEcho(m)) === "dropped") note.skipped.push("הודעה מהטלפון למספר שאינו לקוח: לא נשמרה");
          });
        }
      } else if (c?.field === "account_update") {
        await safely("account update", async () => {
          const value = { event: typeof v.event === "string" ? v.event : null, reason: typeof v.reason === "string" ? v.reason : null, at: new Date().toISOString() };
          await prisma.setting.upsert({ where: { key: ACCOUNT_KEY }, create: { key: ACCOUNT_KEY, value: value as never }, update: { value: value as never } });
        });
      } else if (c?.field === "history") note.skipped.push("היסטוריית שיחות מהאפליקציה (לא נקלטת)");
      else if (c?.field === "smb_app_state_sync") note.skipped.push("אנשי קשר מהאפליקציה (לא נקלטים)");
      else if (c?.field === "message_template_status_update") await safely("template update", () => takeTemplateUpdate(v as TemplateUpdate));
      else if (c?.field === "template_category_update") await safely("category update", () => takeCategoryUpdate(v));
      else if (c?.field === "phone_number_quality_update") {
        await safely("quality update", async () => {
          const row = await prisma.setting.findUnique({ where: { key: PHONE_KEY } });
          const prev = (row?.value ?? {}) as Json;
          const value = { ...prev, qualityEvent: v.event ?? null, limit: v.current_limit ?? prev.limit ?? null, at: new Date().toISOString() };
          await prisma.setting.upsert({ where: { key: PHONE_KEY }, create: { key: PHONE_KEY, value: value as never }, update: { value: value as never } });
          // Meta reports the new quality only on the next check: ask now, then let the guard look
          const { refreshPhone } = await import("./broadcast");
          await refreshPhone().catch(() => {});
          const { guardCheck } = await import("./guard");
          await guardCheck();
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
