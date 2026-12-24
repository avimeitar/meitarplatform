// Templates the system offers ready-made, so the automations can start the day the number is connected: one click
// adds them as drafts (and submits them to Meta when the number is connected). Nothing here touches the database.
import { cleanContent, type TplContent } from "./templates";

/** The three buttons of the messages to a client who didn't answer: each one does something when tapped. */
const ANSWERS = [
  { kind: "reply", text: "אפשר להתקשר עכשיו", act: "call" },
  { kind: "reply", text: "מתי נוח לכם?", act: "when" },
  { kind: "reply", text: "כבר לא רלוונטי", act: "lost" },
] as const;

export type ReadyKey = "na1" | "na2" | "na3" | "welcome" | "meetSet" | "dayCar" | "dayNoCar" | "morning";

/** The office: Waze to the entrance of the Global Towers parking, from Yitzhak Rabin street. */
export const WAZE_URL = "https://waze.com/ul?ll=32.08977,34.86480&navigate=yes";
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
    title: "לסגור את הפנייה?",
    category: "UTILITY",
    body: "היי {לקוח}, לא הצלחנו לתפוס אותך. לסגור את הפנייה שלך על {פרויקט}, או שנחזור אליך בזמן שנוח לך?",
    buttons: [
      { kind: "reply", text: "תחזרו אליי", act: "call" },
      { kind: "reply", text: "מתי נוח לכם?", act: "when" },
      { kind: "reply", text: "אפשר לסגור", act: "lost" },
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
