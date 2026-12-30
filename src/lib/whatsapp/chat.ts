// Conversations on the business number: opening one, sending (any words within 24 hours of the client's last
// message, otherwise only an approved template), and keeping each message on the client's card.
import { prisma } from "@/lib/db";
import { waDigits } from "@/lib/phone";
import { apiMarkRead, apiSendTemplate, apiSendText, WaApiError } from "./api";
import { waConfig, WaUserError, type WaConfig } from "./config";
import { waErrorInfo } from "./errors";
import { cleanParam, fillBody, leadValues, orderButtons, parseButtons, resolveParams, sendComponents } from "./templates";

export const WINDOW_MS = 24 * 3600_000;
export const windowOpen = (lastInAt: Date | null | undefined, now = new Date()) => !!lastInAt && now.getTime() - lastInAt.getTime() < WINDOW_MS;
export const windowEnds = (lastInAt: Date) => new Date(lastInAt.getTime() + WINDOW_MS);

type By = { id: string; name: string };

/** A short line for the conversations list. */
export function previewOf(kind: string, text: string): string {
  const icon: Record<string, string> = { image: "📷 תמונה", video: "🎥 סרטון", audio: "🎤 הודעה קולית", document: "📄 מסמך", sticker: "סטיקר", location: "📍 מיקום", contacts: "👤 איש קשר" };
  const t = text.replace(/\s+/g, " ").trim();
  if (icon[kind]) return t ? `${icon[kind]}: ${t}`.slice(0, 120) : icon[kind];
  return t.slice(0, 120) || "הודעה";
}

export function requireConfig(): WaConfig {
  const cfg = waConfig();
  if (!cfg) throw new WaUserError("המספר העסקי עוד לא מחובר. אפשר לראות מה חסר בהגדרות הוואטסאפ");
  return cfg;
}

/** The conversation with a phone number, opened if there is none, and tied to the client with that number. */
export async function chatFor(phone: string, leadId?: string | null) {
  const lead = leadId ? { id: leadId } : await prisma.lead.findUnique({ where: { phone }, select: { id: true } });
  const chat = await prisma.waChat.findUnique({ where: { phone } });
  if (chat && (chat.leadId || !lead)) return chat;
  if (lead) {
    // the client's number changed: the old conversation stays under the old number
    await prisma.waChat.updateMany({ where: { leadId: lead.id, phone: { not: phone } }, data: { leadId: null } });
  }
  if (chat) return prisma.waChat.update({ where: { id: chat.id }, data: { leadId: lead?.id ?? null } });
  return prisma.waChat.upsert({ where: { phone }, create: { phone, leadId: lead?.id ?? null }, update: {} });
}

/** A line on the client's card. Messages a person sent or got count as the client's last activity; a broadcast does not. */
export async function waActivity(leadId: string | null | undefined, a: { direction: "in" | "out"; text: string; auto?: string | null; userId?: string | null; touch: boolean }) {
  if (!leadId) return;
  await prisma.activity.create({ data: { leadId, kind: "wa", direction: a.direction, text: a.text.slice(0, 2000), auto: a.auto ?? null, userId: a.userId ?? null } });
  if (a.touch) await prisma.lead.update({ where: { id: leadId }, data: { lastActivityAt: new Date() } });
}

function failure(e: unknown): { code: number | null; text: string; kind: string } {
  const code = e instanceof WaApiError ? e.code : null;
  const info = waErrorInfo(code, e instanceof Error ? e.message : null);
  return { code, text: info.text, kind: info.kind };
}

/** A reply in the conversation, within the 24 hours. */
export async function sendChatText(by: By, chatId: string, raw: string, replyTo?: string | null) {
  const cfg = requireConfig();
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (!text) throw new WaUserError("ההודעה ריקה");
  if (text.length > 4000) throw new WaUserError("ההודעה ארוכה מדי: עד 4,000 תווים");
  const chat = await prisma.waChat.findUnique({ where: { id: chatId } });
  if (!chat) throw new WaUserError("השיחה לא נמצאה");
  if (!windowOpen(chat.lastInAt)) throw new WaUserError("עברו 24 שעות מההודעה האחרונה של הלקוח, ולכן אפשר לשלוח לו רק תבנית מאושרת");
  const msg = await prisma.waMessage.create({ data: { chatId, direction: "out", kind: "text", text, status: "QUEUED", userId: by.id, replyTo: replyTo || null } });
  try {
    const waId = await apiSendText(cfg, waDigits(chat.phone), text, replyTo);
    await prisma.waMessage.update({ where: { id: msg.id }, data: { waId, status: "SENT" } });
  } catch (e) {
    const f = failure(e);
    await prisma.waMessage.update({ where: { id: msg.id }, data: { status: "FAILED", errorCode: f.code, error: f.text } });
    if (f.kind === "window") await prisma.waChat.update({ where: { id: chat.id }, data: { lastInAt: null } }).catch(() => {});
    throw new WaUserError(`ההודעה לא נשלחה: ${f.text}`);
  }
  await prisma.waChat.update({ where: { id: chat.id }, data: { lastAt: new Date(), preview: previewOf("text", text), listed: true } });
  await waActivity(chat.leadId, { direction: "out", text, auto: "נשלח מהמספר העסקי", userId: by.id, touch: true });
  return msg.id;
}

/** A template in the conversation: the first message to a client, or after the 24 hours. */
export async function sendChatTemplate(by: By, chatId: string, templateId: string, custom: Record<string, string> = {}) {
  const cfg = requireConfig();
  const [chat, t] = await Promise.all([
    prisma.waChat.findUnique({ where: { id: chatId }, include: { lead: { include: { owner: { select: { name: true } }, project: { select: { name: true } } } } } }),
    prisma.waTemplate.findUnique({ where: { id: templateId } }),
  ]);
  if (!chat) throw new WaUserError("השיחה לא נמצאה");
  if (!t || t.status !== "APPROVED") throw new WaUserError("אפשר לשלוח רק תבנית ש-Meta אישרה");
  const lead = chat.lead;
  if (t.category === "MARKETING") {
    if (!lead || !lead.consent) throw new WaUserError("ללקוח הזה אין אישור לקבל הודעות שיווקיות, ולכן אפשר לשלוח לו רק תבנית שירות");
    if (lead.optOutAt) throw new WaUserError("הלקוח ביקש הסרה מהודעות שיווקיות, ולכן אפשר לשלוח לו רק תבנית שירות");
  }
  const meeting = lead ? await prisma.meeting.findFirst({ where: { leadId: lead.id, status: "set", startAt: { gte: new Date() } }, orderBy: { startAt: "asc" }, select: { startAt: true } }) : null;
  const own: Record<string, string> = {
    // a person sends it by hand: the message is in their name, also where the template signs with the client's manager
    ...leadValues({ name: lead?.name ?? chat.profileName ?? "", owner: by.name, project: lead?.project?.name, sender: by.name, meetingAt: meeting?.startAt }),
  };
  for (const [k, v] of Object.entries(custom)) if (cleanParam(v)) own[k] = cleanParam(v);
  const { params, values, missing } = resolveParams(t.body, own);
  if (missing.length) throw new WaUserError(`צריך למלא: ${missing.map((m) => `{${m}}`).join(", ")}`);
  const buttons = parseButtons(t.buttons);
  const text = fillBody(t.body, values);
  const msg = await prisma.waMessage.create({
    data: { chatId, direction: "out", kind: "template", text, header: t.headerKind === "text" ? t.header : null, footer: t.footer, buttons: orderButtons(buttons).map((b) => b.text), templateId: t.id, status: "QUEUED", userId: by.id },
  });
  try {
    const waId = await apiSendTemplate(cfg, waDigits(chat.phone), { name: t.name, language: t.language, components: sendComponents({ buttons }, params) });
    await prisma.waMessage.update({ where: { id: msg.id }, data: { waId, status: "SENT" } });
  } catch (e) {
    const f = failure(e);
    await prisma.waMessage.update({ where: { id: msg.id }, data: { status: "FAILED", errorCode: f.code, error: f.text } });
    if (f.kind === "optout" && lead) {
      const { setOptOut } = await import("./optout");
      await setOptOut(lead.id, "meta", null);
    }
    throw new WaUserError(`ההודעה לא נשלחה: ${f.text}`);
  }
  await prisma.waChat.update({ where: { id: chat.id }, data: { lastAt: new Date(), preview: previewOf("template", text), listed: true } });
  await waActivity(chat.leadId, { direction: "out", text, auto: `התבנית ״${t.title}״ מהמספר העסקי`, userId: by.id, touch: true });
  return msg.id;
}

/** The person opened the conversation: nothing unread, and blue ticks for the client. */
export async function markChatRead(chatId: string) {
  const chat = await prisma.waChat.findUnique({ where: { id: chatId }, select: { unread: true } });
  if (!chat || !chat.unread) return;
  await prisma.waChat.update({ where: { id: chatId }, data: { unread: 0 } });
  const cfg = waConfig();
  const last = await prisma.waMessage.findFirst({ where: { chatId, direction: "in", waId: { not: null } }, orderBy: { createdAt: "desc" }, select: { waId: true } });
  if (cfg && last?.waId) await apiMarkRead(cfg, last.waId).catch((e) => console.error("[whatsapp] mark read failed", e instanceof Error ? e.message : e));
}
