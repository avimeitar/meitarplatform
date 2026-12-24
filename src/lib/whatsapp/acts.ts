// What a client's tap on an acting button does. "אפשר להתקשר עכשיו": an urgent task for the client manager, and
// the client goes first in the call queue. "מתי נוח לכם?": the client picks a time, and a call-back task is set for
// it. "כבר לא רלוונטי": the client picks why, and the client manager gets a task to check and close. Every tap stops
// the automatic messages, and the answer to the client goes out at once, inside the 24 hours the tap opened.
import { prisma } from "@/lib/db";
import { addDays, at, dayLabel, fT, HOUR, isWorkday, sameDay, sod, WD } from "@/lib/crm/dates";
import * as crm from "@/lib/crm/service";
import { stopFlow, taskOwner } from "@/lib/flows";
import { getLists } from "@/lib/lists";
import { waDigits } from "@/lib/phone";
import { sendToUser } from "@/lib/push";
import { Recorder } from "@/lib/undo";
import { apiSendInteractive, apiSendText, type Interactive } from "./api";
import { previewOf } from "./chat";
import { waConfig } from "./config";
import { getRules, inHours, nextOpening } from "./rules";
import { ACT_PREFIX } from "./templates";

type Lead = { id: string; name: string; ownerId: string | null };
type Chat = { id: string; phone: string };

/** Up to three times to be called back: this afternoon while there is time, then the next working days, morning and afternoon. */
export function callTimes(now: Date): { at: Date; title: string }[] {
  const out: { at: Date; title: string }[] = [];
  const today = sod(now);
  if (isWorkday(today) && now.getTime() < at(today, 15, 0).getTime()) out.push({ at: at(today, 16, 0), title: "היום אחר הצהריים" });
  let d = today;
  while (out.length < 3) {
    d = addDays(d, 1);
    if (!isWorkday(d)) continue;
    const word = sameDay(d, addDays(today, 1)) ? "מחר" : WD[d.getDay()];
    out.push({ at: at(d, 10, 0), title: `${word} בבוקר` });
    if (out.length < 3) out.push({ at: at(d, 16, 0), title: `${word} אחר הצהריים` });
  }
  return out;
}

/** "מחר בבוקר", "ביום ראשון בבוקר": when the office opens next, for the answer to a client who asked for a call. */
function openingWords(d: Date, now: Date): string {
  if (sameDay(d, addDays(sod(now), 1))) return "מחר בבוקר";
  return `ביום ${WD[d.getDay()]} בבוקר`;
}

async function sendText(chat: Chat, text: string) {
  const cfg = waConfig();
  if (!cfg) return;
  try {
    const waId = await apiSendText(cfg, waDigits(chat.phone), text);
    await prisma.waMessage.create({ data: { chatId: chat.id, direction: "out", waId, kind: "text", text, status: "SENT" } });
    await prisma.waChat.update({ where: { id: chat.id }, data: { lastAt: new Date(), preview: previewOf("text", text) } });
  } catch (e) {
    console.error("[whatsapp] answer to a tap failed", e instanceof Error ? e.message : e);
  }
}

async function sendChoices(chat: Chat, x: Interactive) {
  const cfg = waConfig();
  if (!cfg) return;
  try {
    const waId = await apiSendInteractive(cfg, waDigits(chat.phone), x);
    const titles = x.type === "button" ? x.buttons.map((b) => b.title) : x.rows.map((r) => r.title);
    await prisma.waMessage.create({ data: { chatId: chat.id, direction: "out", waId, kind: "interactive", text: x.body, buttons: titles, status: "SENT" } });
    await prisma.waChat.update({ where: { id: chat.id }, data: { lastAt: new Date(), preview: previewOf("text", x.body) } });
  } catch (e) {
    console.error("[whatsapp] choices after a tap failed", e instanceof Error ? e.message : e);
  }
}

/** A client who asks to be called is in touch: a new client, or one who didn't answer, moves to "בתהליך". */
async function inTouch(leadId: string) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { status: true } });
  if (!lead || (lead.status !== "new" && lead.status !== "noans")) return;
  await prisma.$transaction((tx) => crm.setLeadStatus(tx, new Recorder(tx), leadId, "process", null, { auto: "הלקוח ענה בוואטסאפ" }));
}

/** Closes the client's open reminders of these kinds (a new time replaces them). */
async function closeReminders(leadId: string, kinds: string[]) {
  await prisma.task.updateMany({ where: { leadId, done: false, auto: { in: kinds } }, data: { done: true, doneAt: new Date(), voided: true } });
}

/**
 * The tap of an acting button, or a choice that followed one. Returns null when the payload is not one of ours,
 * "alerted" when the client manager already got an alert about it, and "taken" otherwise.
 */
export async function takeAct(lead: Lead, chat: Chat, payload: string | null | undefined, now = new Date()): Promise<"alerted" | "taken" | null> {
  if (!payload?.startsWith(ACT_PREFIX)) return null;
  const [act, arg] = [payload.slice(ACT_PREFIX.length).split(":")[0], payload.slice(ACT_PREFIX.length).split(":").slice(1).join(":")];
  await stopFlow(lead.id, "replied");
  const owner = await taskOwner(lead);

  if (act === "call") {
    const rules = await getRules();
    if (owner) {
      await closeReminders(lead.id, ["callnow"]);
      await prisma.task.create({ data: { leadId: lead.id, userId: owner, title: `${lead.name}: בקשה בוואטסאפ שנתקשר עכשיו`, dueAt: now, auto: "callnow", remindedAt: now } });
      await sendToUser(owner, { title: "בקשה לשיחה עכשיו", body: `${lead.name} ביקשו בוואטסאפ שנתקשר עכשיו`, url: `/leads/${lead.id}`, tag: `callnow-${lead.id}` }).catch(() => {});
    }
    await prisma.lead.update({ where: { id: lead.id }, data: { nextAt: now } });
    await inTouch(lead.id);
    await sendText(chat, inHours(rules, now) ? "תודה! נתקשר אליך בדקות הקרובות." : `תודה! נתקשר אליך ${openingWords(nextOpening(rules, now), now)}.`);
    return owner ? "alerted" : "taken";
  }

  if (act === "when") {
    await sendChoices(chat, { type: "button", body: "מתי נוח שנתקשר?", buttons: callTimes(now).map((t) => ({ id: `${ACT_PREFIX}at:${t.at.toISOString()}`, title: t.title })) });
    return "taken";
  }

  if (act === "at") {
    const when = new Date(arg);
    // a time from an old message that already passed: the next time instead
    const time = Number.isNaN(when.getTime()) || when.getTime() < now.getTime() - HOUR ? callTimes(now)[0].at : when;
    const words = `${dayLabel(time, now)} ב-${fT(time)}`;
    await closeReminders(lead.id, ["retry", "callback", "callnow"]);
    if (owner) {
      await prisma.task.create({ data: { leadId: lead.id, userId: owner, title: `לחזור ל${lead.name}: נקבע בוואטסאפ ל${words}`, dueAt: time, auto: "callback" } });
      await sendToUser(owner, { title: "שיחה חוזרת נקבעה בוואטסאפ", body: `${lead.name}, ${words}`, url: `/leads/${lead.id}`, tag: `callback-${lead.id}` }).catch(() => {});
    }
    await prisma.lead.update({ where: { id: lead.id }, data: { nextAt: time } });
    await inTouch(lead.id);
    await sendText(chat, `סגרנו, נתקשר אליך ${words}. תודה!`);
    return owner ? "alerted" : "taken";
  }

  if (act === "lost") {
    if (owner) {
      const open = await prisma.task.findFirst({ where: { leadId: lead.id, auto: "closecheck", done: false }, select: { id: true } });
      if (!open) await prisma.task.create({ data: { leadId: lead.id, userId: owner, title: `${lead.name}: ״כבר לא רלוונטי״ בוואטסאפ. לבדוק ולסגור`, dueAt: now, auto: "closecheck" } });
    }
    const reasons = (await getLists()).reasons.slice(0, 10);
    if (reasons.length)
      await sendChoices(chat, { type: "list", body: "תודה על העדכון. נשמח לדעת למה, זה עוזר לנו להשתפר:", button: "בחירת סיבה", rows: reasons.map((r, i) => ({ id: `${ACT_PREFIX}why:${i}`, title: r.label })) });
    else await sendText(chat, "תודה על העדכון. אם משהו ישתנה, אנחנו כאן.");
    return "taken";
  }

  if (act === "why") {
    const reason = (await getLists()).reasons[Number(arg)]?.label;
    if (reason) {
      await prisma.activity.create({ data: { leadId: lead.id, kind: "status", text: `הסיבה שהלקוח בחר בוואטסאפ ל״כבר לא רלוונטי״: ${reason}` } });
      const open = await prisma.task.findFirst({ where: { leadId: lead.id, auto: "closecheck", done: false }, select: { id: true, title: true } });
      if (open && !open.title.includes(reason)) await prisma.task.update({ where: { id: open.id }, data: { title: `${open.title} (${reason})` } });
    }
    await sendText(chat, "תודה! אם משהו ישתנה, אנחנו כאן.");
    return "taken";
  }
  return null;
}
