// Templates the system offers ready-made, so the automations can start the day the number is connected: one click
// adds them as drafts (and submits them to Meta when the number is connected). Nothing here touches the database.
import { cleanContent, type TplContent } from "./templates";

/** The three buttons of the messages to a client who didn't answer: each one does something when tapped. */
const ANSWERS = [
  { kind: "reply", text: "אפשר להתקשר עכשיו", act: "call" },
  { kind: "reply", text: "מתי נוח לכם?", act: "when" },
] as const;

export type ReadyKey = "na1" | "na2" | "na3" | "welcome" | "meetSet" | "dayCar" | "dayNoCar" | "morning" | "metroPt";

/** The office: Waze to Global Tower A, Yitzhak Rabin 1, Petah Tikva (the link the office gave). */
export const WAZE_URL =
  "https://www.waze.com/he/live-map/directions/%D7%92%D7%9C%D7%95%D7%91%D7%9C-%D7%98%D7%90%D7%95%D7%95%D7%A8-a-%D7%99%D7%A6%D7%97%D7%A7-%D7%A8%D7%91%D7%99%D7%9F-1-%D7%A4%D7%AA%D7%97-%D7%AA%D7%A7%D7%95%D7%95%D7%94?to=place.w.22872385.228461705.565580";
/** Waze links the ready-made templates had before, which are replaced where they are still kept. */
export const OLD_WAZE = ["https://waze.com/ul?ll=32.08977,34.86480&navigate=yes"];

const NA3_BODY = "היי {לקוח}, לא הצלחנו לתפוס אותך. נשמח לחזור אליך לגבי {פרויקט} בזמן שנוח לך 🙂";
/** Ready templates that changed: the title they had, and the words they had, which are replaced where still kept. */
export const OLD_TITLES: Record<string, string> = { "נחזור אליך בזמן שנוח לך": "לסגור את הפנייה?" };
export const OLD_BODIES: Record<string, string> = {
  "היי {לקוח}, לא הצלחנו לתפוס אותך. לסגור את הפנייה שלך על {פרויקט}, או שנחזור אליך בזמן שנוח לך?": NA3_BODY,
};

/** Buttons the ready templates no longer have: "כבר לא רלוונטי" (the office asked to leave it out). */
const DROPPED_ACTS = ["lost"];

/** The buttons as they are now: an old Waze link changed to the current one, a dropped answer left out. Null when nothing changed. */
export function freshLinks(buttons: unknown): unknown[] | null {
  if (!Array.isArray(buttons)) return null;
  let changed = false;
  const kept = buttons.filter((b) => !(b && typeof b === "object" && DROPPED_ACTS.includes((b as { act?: string }).act ?? "")));
  if (kept.length !== buttons.length) changed = true;
  const out = kept.map((b) => {
    if (b && typeof b === "object" && OLD_WAZE.includes((b as { url?: string }).url ?? "")) {
      changed = true;
      return { ...b, url: WAZE_URL };
    }
    return b;
  });
  return changed ? out : null;
}
export const SITE_URL = "https://www.meitargroup.co.il";
const WAZE = { kind: "url", text: "ניווט בוויז", url: WAZE_URL } as const;
const RESCHEDULE = { kind: "reply", text: "צריך לשנות מועד", act: "reschedule" } as const;
const CONFIRM = { kind: "reply", text: "1 - מאשר/ת הגעה", act: "confirm" } as const;

/** The messages to a client who didn't answer the phone, in the order they go out. */
export const READY: Record<ReadyKey, TplContent> = {
  na1: cleanContent({
    title: "ניסינו להשיג אותך",
    category: "UTILITY",
    body: "היי {לקוח}, כאן {מנהל הלקוח} מקבוצת מיתר. ניסינו להשיג אותך בטלפון בקשר לפנייה שלך על {פרויקט}. מתי נוח לך שנדבר?",
    buttons: ANSWERS,
  }),
  na2: cleanContent({
    title: "עדיין רלוונטי?",
    category: "UTILITY",
    body: "היי {לקוח}, עדיין מחפשים לגבי {פרויקט}? נשמח לענות על כל שאלה ולדבר בזמן שנוח לך. {מנהל הלקוח}, קבוצת מיתר",
    buttons: ANSWERS,
  }),
  na3: cleanContent({
    title: "נחזור אליך בזמן שנוח לך",
    category: "UTILITY",
    body: NA3_BODY,
    buttons: [
      { kind: "reply", text: "תחזרו אליי", act: "call" },
      { kind: "reply", text: "מתי נוח לכם?", act: "when" },
    ],
  }),
  welcome: cleanContent({
    title: "תודה על הפנייה",
    category: "UTILITY",
    body: "היי {לקוח}, תודה שפנית לקבוצת מיתר! 🙏\nקיבלנו את הפנייה שלך, ונציג מטעמנו יחזור אליך בהקדם.\n\nבינתיים אפשר להתרשם מאיתנו ומהפרויקטים שלנו באתר.",
    buttons: [{ kind: "url", text: "לאתר קבוצת מיתר", url: SITE_URL }],
  }),
  meetSet: cleanContent({
    title: "הפגישה נקבעה ופרטי הגעה",
    category: "UTILITY",
    body:
      "היי {לקוח}, כאן {נציג} מקבוצת מיתר.\nהפגישה שלנו נקבעה ליום {יום} בשעה {שעה} ✅\n\n" +
      "📍 הכתובת: מגדלי גלובל טאוורס, רחוב יצחק רבין 1, פתח תקווה. בניין A, קומה 4.\n" +
      "🚗 החנייה: בחניון המנויים של גלובל טאוורס. החנייה חופשית ואין מקומות מסומנים. מהחניון עולים ללובי, ומשם לקומה 4.\n\n" +
      "לניווט בוויז לוחצים על הכפתור למטה. מחכים לראות אותך!",
    buttons: [WAZE, RESCHEDULE],
  }),
  dayCar: cleanContent({
    title: "תזכורת לפגישה מחר, עם מספר רכב",
    category: "UTILITY",
    body:
      "היי {לקוח}, תזכורת: מחכים לך לפגישה ביום {יום} בשעה {שעה} 🙂\n\n" +
      "🚗 מספר הרכב שרשום אצלנו לחניון: {רכב}. בהגעה לחניון המחסום ייפתח אוטומטית.\nאם יש טעות במספר, שלחו לנו כאן את המספר הנכון.\n\n" +
      "כדי לאשר הגעה השיבו 1 או לחצו על הכפתור.\n{נציג}, קבוצת מיתר",
    buttons: [CONFIRM, RESCHEDULE, WAZE],
  }),
  dayNoCar: cleanContent({
    title: "תזכורת לפגישה מחר, בקשת מספר רכב",
    category: "UTILITY",
    body:
      "היי {לקוח}, תזכורת: מחכים לך לפגישה ביום {יום} בשעה {שעה} 🙂\n\n" +
      "🚗 החניון שלנו נפתח אוטומטית לפי מספר הרכב. שלחו לנו כאן את מספר הרכב שלכם ונרשום אותו.\nלא צריכים חנייה? לחצו ״לא צריך חנייה״.\n\n" +
      "כדי לאשר הגעה השיבו 1 או לחצו על הכפתור.\n{נציג}, קבוצת מיתר",
    buttons: [CONFIRM, { kind: "reply", text: "לא צריך חנייה", act: "noparking" }, RESCHEDULE],
  }),
  // marketing, to clients who asked about investing before: only those who agreed to marketing messages get it
  metroPt: cleanContent({
    title: "מטרו פתח תקווה: ללקוחות שהתעניינו בעבר",
    category: "MARKETING",
    body:
      "פרסומת\n\nהיי {לקוח}, כאן קבוצת מיתר 👋\n" +
      "לפני זמן מה התעניינת אצלנו בהשקעה בנדל״ן, ורצינו לעדכן אותך ראשון: יצאנו לדרך עם פרויקט חדש, *מטרו פתח תקווה* 🏙️\n\n" +
      "רוצה שנחזור אליך עם כל הפרטים?",
    footer: "להסרה מרשימת התפוצה לחצו על הכפתור",
    buttons: [
      { kind: "reply", text: "כן, אשמח לפרטים", act: "details" },
      { kind: "reply", text: "לא כרגע", act: "notnow" },
      { kind: "optout", text: "הסרה מהרשימה" },
    ],
  }),
  morning: cleanContent({
    title: "תזכורת בבוקר הפגישה",
    category: "UTILITY",
    body: "בוקר טוב {לקוח} ☀️\nמזכירים שהיום בשעה {שעה} נפגשים במשרדי קבוצת מיתר: גלובל טאוורס, יצחק רבין 1 פתח תקווה, בניין A קומה 4.\n\nמחכים לראות אותך! {נציג}, קבוצת מיתר",
    buttons: [WAZE, RESCHEDULE],
  }),
};

export const READY_NO_ANSWER: ReadyKey[] = ["na1", "na2", "na3"];

/** The ready-made templates of each automation, in the order of its templates (the first is its main one). */
export const READY_FOR: Partial<Record<string, ReadyKey[]>> = {
  welcome: ["welcome"],
  meetSet: ["meetSet"],
  meetDayBefore: ["dayCar", "dayNoCar"],
  meetMorning: ["morning"],
  noAnswer: READY_NO_ANSWER,
};
