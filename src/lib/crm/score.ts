// How hot a client is, from everything recorded on them: what happened with calls and meetings, how they came back,
// and what the agents wrote in notes, meeting notes and their own tasks. Rules and Hebrew words, no outside service:
// nothing leaves the system. Every point comes with its reason, so an agent sees why a client is where they are.
import { OPEN_STATUSES, type LeadStatus } from "./constants";
import { DAY } from "./dates";

export type ScoreLevel = "hot" | "warm" | "cold" | "unknown" | "closed";

export const LEVELS: Record<ScoreLevel, { l: string; c: string; icon: string }> = {
  hot: { l: "חם", c: "sc-hot", icon: "🔥" },
  warm: { l: "פושר", c: "sc-warm", icon: "🌤" },
  cold: { l: "קר", c: "sc-cold", icon: "❄️" },
  unknown: { l: "עוד אין מספיק מידע", c: "sc-unknown", icon: "…" },
  closed: { l: "סגור", c: "sc-closed", icon: "" },
};
/** The levels a list can be filtered by, hottest first. */
export const LEVEL_ORDER: ScoreLevel[] = ["hot", "warm", "cold", "unknown"];
export const isScoreLevel = (s: string): s is ScoreLevel => Object.prototype.hasOwnProperty.call(LEVELS, s);

/** Points from this many up are hot; below COLD_BELOW are cold. Every client starts at BASE. */
export const HOT_FROM = 70;
export const COLD_BELOW = 40;
const BASE = 50;

export type ScoreInput = {
  status: string;
  attempts: number;
  createdAt: Date;
  /** every inquiry, the first one included */
  inquiries: Date[];
  activities: { kind: string; direction: string | null; text: string; auto: string | null; createdAt: Date }[];
  meetings: { status: string; startAt: Date; confirmed: boolean; note: string | null; updatedAt: Date }[];
  /** tasks people wrote by hand (automatic reminders say nothing about the client) */
  tasks: { title: string; createdAt: Date }[];
};

export type ScoreResult = { level: ScoreLevel; points: number; reasons: string[]; nextStep: string | null };

// ---------------------------------------------------------------- what the agents wrote

type Signal = { label: string; points: number; words: string[] };

/**
 * Phrases in what agents write, and what each says about the client. A phrase counts once, however many times it
 * was written. A positive phrase right after "לא", "אין", "בלי" or "ללא" doesn't count ("לא מעוניין" isn't interest).
 */
export const SIGNALS: Signal[] = [
  // money and the ability to buy
  { label: "יש הון עצמי או כסף מוכן", points: 15, words: ["הון עצמי", "יש לו כסף", "יש לה כסף", "יש להם כסף", "כסף מוכן", "מזומן", "נזילות", "נזיל", "מכר דירה", "מכרה דירה", "מוכר דירה", "מוכרת דירה", "מכירת דירה", "פיצויים", "ירושה", "קרן השתלמות", "חסכונות"] },
  { label: "יש אישור משכנתא", points: 12, words: ["אישור עקרוני", "אישור משכנתא", "משכנתא אושרה", "קיבל משכנתא", "קיבלה משכנתא"] },
  // close to a deal
  { label: "מדברים על חוזה, שריון או עורך דין", points: 20, words: ["דמי רצינות", "שריון", "לשריין", "שריין", "חוזה", "הסכם", "עורך דין", "עורכת דין", "עו״ד", 'עו"ד', "לחתום", "חתימה"] },
  { label: "רוצה להתקדם עכשיו", points: 15, words: ["רוצה להתקדם", "מוכן להתקדם", "מוכנה להתקדם", "רוצה לסגור", "מעוניין לסגור", "מעוניינת לסגור", "דחוף", "בהקדם", "מיידי", "מיד", "כמה שיותר מהר", "מחפש עכשיו", "מחפשת עכשיו"] },
  // interest
  { label: "הביע עניין", points: 8, words: ["מעוניין", "מעוניינת", "מעוניינים", "מתעניין", "מתעניינת", "התלהב", "התלהבה", "נלהב", "אהב", "אהבה", "אהבו", "מאוד רוצה", "חם על", "בעניין"] },
  { label: "ביקש פרטים, מחירון או תוכניות", points: 6, words: ["ביקש פרטים", "ביקשה פרטים", "מחירון", "תוכניות", "הדמיות", "ביקש לראות", "ביקשה לראות", "רוצה לראות", "סיור", "לבוא למשרד", "יגיע למשרד", "תגיע למשרד"] },
  { label: "בן או בת הזוג מעורבים", points: 5, words: ["עם אשתו", "עם בעלה", "עם בת הזוג", "עם בן הזוג", "עם אישתו", "יתייעץ עם", "תתייעץ עם", "עם המשפחה"] },
  { label: "משקיע", points: 5, words: ["משקיע", "משקיעה", "השקעה נוספת", "כבר השקיע", "כבר השקיעה", "תיק השקעות"] },
  // against
  { label: "אמר שלא מעוניין", points: -30, words: ["לא מעוניין", "לא מעוניינת", "לא מעוניינים", "לא רלוונטי", "לא מתאים לו", "לא מתאים לה", "אין עניין", "אל תתקשרו", "להוריד מהרשימה", "להסיר", "תפסיקו", "לא השאיר פרטים", "לא השאירה פרטים", "מכחיש", "הכחיש", "הכחישה", "טעות במספר", "מספר שגוי"] },
  { label: "קנה כבר במקום אחר", points: -25, words: ["קנה במקום אחר", "קנתה במקום אחר", "כבר קנה", "כבר קנתה", "קנה כבר", "קנתה כבר", "קנו כבר", "כבר קנו", "סגר עם", "סגרה עם", "קנה דירה", "קנתה דירה", "רכישה במקום אחר"] },
  { label: "בעיית תקציב", points: -15, words: ["אין כסף", "אין הון", "אין לו הון", "אין לה הון", "אין תקציב", "תקציב נמוך", "יקר מדי", "יקר לו", "יקר לה", "לא יכול להרשות", "לא יכולה להרשות", "אין משכנתא", "לא אישרו משכנתא", "סירוב משכנתא"] },
  { label: "לא בשל עכשיו", points: -10, words: ["בעוד שנה", "בשנה הבאה", "לא עכשיו", "בעתיד", "מתישהו", "רק בודק", "רק בודקת", "סתם בודק", "סתם בודקת", "רק מתעניין", "רק מתעניינת", "לא בטוח", "לא בטוחה", "צריך לחשוב", "צריכה לחשוב"] },
  { label: "לא נעים בשיחה", points: -5, words: ["עצבני", "עצבנית", "כועס", "כועסת", "צעק", "צעקה", "גס רוח", "חצוף"] },
];

const NEGATION = /(?:^|[\s,.;:!?()"׳״'-])(?:לא|אין|בלי|ללא)\s+$/;
const WORD_EDGE = /[\s,.;:!?()"׳״'\-/]/;

/** Hebrew letters can take a prefix (ו, ה, ש, ב, כ, ל, מ) but a phrase must not be the middle of another word. */
function mentions(text: string, word: string): boolean {
  let from = 0;
  for (;;) {
    const i = text.indexOf(word, from);
    if (i < 0) return false;
    from = i + 1;
    const startOk = i === 0 || WORD_EDGE.test(text[i - 1]) || (/^[והשבכלמ]$/.test(text[i - 1]) && (i === 1 || WORD_EDGE.test(text[i - 2])));
    const end = i + word.length;
    const endOk = end >= text.length || WORD_EDGE.test(text[end]) || /^[הםןיו]$/.test(text[end]);
    if (!startOk || !endOk) continue;
    return true;
  }
}

/** Signals that say opposite things: when both were written, the later one is what holds now. */
const OPPOSITES: [string, string][] = [
  ["יש הון עצמי או כסף מוכן", "בעיית תקציב"],
  ["יש אישור משכנתא", "בעיית תקציב"],
  ["הביע עניין", "אמר שלא מעוניין"],
  ["רוצה להתקדם עכשיו", "לא בשל עכשיו"],
];

export type Written = { text: string; at: Date };
type Found = Signal & { at: number };

/** The signals in what was written. A positive phrase after a negation is left out; of two opposite ones, the later holds. */
export function textSignals(input: (string | Written)[]): Signal[] {
  const texts = input.map((x, i) => (typeof x === "string" ? { text: x, at: new Date(i) } : x));
  const found: Found[] = [];
  for (const s of SIGNALS) {
    let at = -Infinity;
    for (const { text: raw, at: when } of texts) {
      const t = " " + raw.replace(/\s+/g, " ").trim() + " ";
      const hit = s.words.some((w) => {
        if (!mentions(t, w)) return false;
        if (s.points < 0) return true;
        // the positive phrase counts only where it isn't negated
        let from = 0;
        for (;;) {
          const i = t.indexOf(w, from);
          if (i < 0) return false;
          from = i + 1;
          if (!NEGATION.test(t.slice(Math.max(0, i - 8), i))) return true;
        }
      });
      if (hit) at = Math.max(at, when.getTime());
    }
    if (at > -Infinity) found.push({ ...s, at });
  }
  const drop = new Set<string>();
  for (const [a, b] of OPPOSITES) {
    const x = found.find((f) => f.label === a);
    const y = found.find((f) => f.label === b);
    if (x && y && x.at !== y.at) drop.add(x.at < y.at ? a : b);
  }
  return found.filter((f) => !drop.has(f.label)).map(({ at: _at, ...s }) => s);
}

// ---------------------------------------------------------------- the score

const days = (a: Date, b: Date) => (a.getTime() - b.getTime()) / DAY;

export function scoreLead(x: ScoreInput, now = new Date()): ScoreResult {
  // points order the list by level: closed clients and the ones with no level yet go after every scored one
  if (x.status === "won") return { level: "closed", points: -1, reasons: ["נחתמה עסקה"], nextStep: null };
  if (x.status === "lost") return { level: "closed", points: -1, reasons: ["סומן לא רלוונטי"], nextStep: null };

  const parts: { label: string; points: number }[] = [];
  const add = (label: string, points: number) => points && parts.push({ label, points });

  const answered = x.activities.filter((a) => a.kind === "call").length;
  const waIn = x.activities.filter((a) => a.kind === "wa" && a.direction === "in").length;
  const held = x.meetings.filter((m) => m.status === "held");
  const upcoming = x.meetings.filter((m) => m.status === "set" && m.startAt >= now);
  const noShow = x.meetings.filter((m) => m.status === "noshow").length;
  const canceled = x.meetings.filter((m) => m.status === "cancel").length;
  const texts: Written[] = [
    ...x.activities.filter((a) => a.kind === "note" || (a.kind === "wa" && a.direction === "in")).map((a) => ({ text: a.text, at: a.createdAt })),
    ...x.meetings.filter((m) => m.note).map((m) => ({ text: m.note as string, at: m.updatedAt })),
    ...x.tasks.map((t) => ({ text: t.title, at: t.createdAt })),
  ];
  const signals = textSignals(texts);

  // not enough to say anything: nobody spoke with them and nothing was written
  if (!answered && !waIn && !x.meetings.length && !signals.length) {
    const reasons = x.attempts ? [`${x.attempts} שיחות בלי מענה, עוד לא דיברו איתו`] : ["עוד לא דיברו איתו"];
    if (x.inquiries.length > 1) reasons.push(`פנה ${x.inquiries.length} פעמים`);
    return { level: "unknown", points: 0, reasons, nextStep: x.attempts >= 3 ? "לשלוח וואטסאפ במקום להתקשר שוב" : "להתקשר" };
  }

  // meetings: the strongest sign
  if (held.length) add(held.length === 1 ? "הגיע לפגישה" : `הגיע ל-${held.length} פגישות`, held.length === 1 ? 25 : 32);
  if (upcoming.length) add(upcoming.some((m) => m.confirmed) ? "יש פגישה קרובה, ואישר הגעה" : "יש פגישה קרובה", upcoming.some((m) => m.confirmed) ? 22 : 15);
  if (noShow) add(noShow === 1 ? "לא הגיע לפגישה" : `לא הגיע ל-${noShow} פגישות`, -12 * Math.min(noShow, 2));
  if (canceled) add(canceled === 1 ? "ביטל פגישה" : `ביטל ${canceled} פגישות`, -6 * Math.min(canceled, 2));
  if (x.status === "follow") add("בהמשך טיפול אחרי פגישה", 8);

  // conversations
  if (answered >= 3) add(`${answered} שיחות עם מענה`, 10);
  else if (answered) add(answered === 1 ? "שיחה אחת עם מענה" : "2 שיחות עם מענה", 4);
  if (waIn) add("כתב בוואטסאפ", 5);
  if (x.attempts >= 2) add(`${x.attempts} שיחות אחרונות בלי מענה`, -Math.min(25, 5 * x.attempts));

  // coming back by himself
  const again = x.inquiries.length - 1;
  if (again > 0) add(again === 1 ? "פנה שוב" : `פנה שוב ${again} פעמים`, Math.min(20, 10 * again));
  const lastInquiry = x.inquiries.reduce<Date | null>((a, d) => (!a || d > a ? d : a), null);
  if (again > 0 && lastInquiry && days(now, lastInquiry) <= 7) add("פנה בשבוע האחרון", 6);

  // how long since anyone really talked with them
  const talks = [...x.activities.filter((a) => a.kind === "call" || (a.kind === "wa" && a.direction === "in")).map((a) => a.createdAt), ...held.map((m) => m.startAt)];
  const lastTalk = talks.reduce<Date | null>((a, d) => (!a || d > a ? d : a), null);
  if (lastTalk && !upcoming.length) {
    const d = days(now, lastTalk);
    if (d > 90) add("לא דיברו איתו יותר מ-3 חודשים", -20);
    else if (d > 45) add("לא דיברו איתו יותר מחודש וחצי", -12);
    else if (d > 21) add("לא דיברו איתו יותר מ-3 שבועות", -6);
  }

  for (const s of signals) add(s.label, s.points);

  const points = Math.max(0, Math.min(100, BASE + parts.reduce((n, p) => n + p.points, 0)));
  const level: ScoreLevel = points >= HOT_FROM ? "hot" : points < COLD_BELOW ? "cold" : "warm";
  // the reasons that weigh the most, for and against
  const reasons = [...parts].sort((a, b) => Math.abs(b.points) - Math.abs(a.points)).slice(0, 5).map((p) => (p.points > 0 ? "+ " : "− ") + p.label);

  return { level, points, reasons, nextStep: nextStep(x.status as LeadStatus, level, { held: held.length, upcoming, signals, attempts: x.attempts }) };
}

function nextStep(status: LeadStatus, level: ScoreLevel, f: { held: number; upcoming: ScoreInput["meetings"]; signals: Signal[]; attempts: number }): string | null {
  if (!OPEN_STATUSES.includes(status)) return null;
  const said = (label: string) => f.signals.some((s) => s.label === label);
  const out = said("אמר שלא מעוניין") || said("קנה כבר במקום אחר");
  if (f.upcoming.length) return out ? "לברר אם הפגישה עוד רלוונטית" : f.upcoming.some((m) => m.confirmed) ? "להכין את הפגישה" : "לאשר הגעה לפגישה";
  if (out) return "לבדוק אם לסמן ״לא רלוונטי״";
  if (f.attempts >= 3) return "לשלוח וואטסאפ במקום להתקשר שוב";
  if (said("מדברים על חוזה, שריון או עורך דין")) return "לקדם חוזה או שריון";
  if (f.held) return level === "hot" ? "לקבוע פגישת המשך או לשלוח הצעה" : "לחזור אליו אחרי הפגישה";
  if (level === "hot") return "לקבוע פגישה";
  if (said("בעיית תקציב")) return "להציע פתרון מימון או פרויקט מתאים לתקציב";
  if (said("לא בשל עכשיו")) return "לקבוע תזכורת לחזור בעוד כמה חודשים";
  return level === "warm" ? "לקבוע פגישה" : "לחזור אליו במועד שנקבע";
}
