// The rules for broadcasts, set on the WhatsApp settings screen: when they may go out, how long to wait between two
// broadcasts to the same client, and what a client who asks to be removed is told. Conversations are not limited.
import { prisma } from "@/lib/db";

export type Span = { from: string; to: string };
export type WaRules = { week: Span; fri: Span | null; gapDays: number; optOutReply: string };

export const RULES_KEY = "whatsapp.rules";
export const DEFAULT_RULES: WaRules = {
  week: { from: "09:00", to: "20:00" },
  fri: { from: "09:00", to: "13:00" },
  gapDays: 7,
  optOutReply: "ההסרה בוצעה. לא יישלחו יותר הודעות שיווקיות למספר הזה.",
};
/** The choices for the wait between two broadcasts to the same client (0: no wait). */
export const GAP_DAYS = [0, 1, 3, 7, 14, 30];

/** A client who sends one of these (alone) is removed from marketing messages at once. */
export const OPT_OUT_WORDS = ["הסר", "הסרה", "להסרה", "הסירו", "הסירו אותי", "תסירו", "תסירו אותי", "הסר אותי", "stop", "unsubscribe"];

export function isOptOutText(text: string | null | undefined): boolean {
  const t = (text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[֑-ׇ]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return !!t && OPT_OUT_WORDS.includes(t);
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

function cleanSpan(raw: unknown, fallback: Span | null): Span | null {
  const r = raw as Partial<Span> | null;
  if (r === null) return null;
  if (!r || typeof r.from !== "string" || typeof r.to !== "string" || !TIME.test(r.from) || !TIME.test(r.to) || minutes(r.from) >= minutes(r.to)) return fallback;
  return { from: r.from, to: r.to };
}

export function cleanRules(raw: unknown): WaRules {
  const r = (raw ?? {}) as Record<string, unknown>;
  const reply = typeof r.optOutReply === "string" ? r.optOutReply.replace(/\r\n?/g, "\n").trim().slice(0, 300) : "";
  return {
    week: cleanSpan(r.week, DEFAULT_RULES.week) ?? DEFAULT_RULES.week,
    fri: "fri" in r ? cleanSpan(r.fri, DEFAULT_RULES.fri) : DEFAULT_RULES.fri,
    gapDays: GAP_DAYS.includes(Number(r.gapDays)) ? Number(r.gapDays) : DEFAULT_RULES.gapDays,
    optOutReply: reply || DEFAULT_RULES.optOutReply,
  };
}

export async function getRules(): Promise<WaRules> {
  const row = await prisma.setting.findUnique({ where: { key: RULES_KEY } });
  return cleanRules(row?.value);
}

export async function saveRules(r: WaRules): Promise<void> {
  await prisma.setting.upsert({ where: { key: RULES_KEY }, create: { key: RULES_KEY, value: r as never }, update: { value: r as never } });
}

/** The hours of one day: Sunday to Thursday, Friday, and none on Saturday. */
function spanOf(r: WaRules, day: number): Span | null {
  return day <= 4 ? r.week : day === 5 ? r.fri : null;
}

/** Whether a broadcast may send at this moment (Israel time: the server runs on it). */
export function inHours(r: WaRules, d: Date): boolean {
  const span = spanOf(r, d.getDay());
  if (!span) return false;
  const m = d.getHours() * 60 + d.getMinutes();
  return m >= minutes(span.from) && m < minutes(span.to);
}

/** The first moment from d on when a broadcast may send. */
export function nextOpening(r: WaRules, d: Date): Date {
  for (let i = 0; i < 8; i++) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    const span = spanOf(r, day.getDay());
    if (!span) continue;
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Number(span.from.slice(0, 2)), Number(span.from.slice(3, 5)));
    const end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Number(span.to.slice(0, 2)), Number(span.to.slice(3, 5)));
    if (d < start) return start;
    if (d < end) return d;
  }
  return d;
}

/** "א׳–ה׳ 09:00–20:00, ו׳ 09:00–13:00", for notes on the screens. */
export function hoursText(r: WaRules): string {
  return `בימים א׳–ה׳ בין ${r.week.from} ל-${r.week.to}${r.fri ? ` ובשישי בין ${r.fri.from} ל-${r.fri.to}` : ""}`;
}
