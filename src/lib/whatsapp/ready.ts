// Templates the system offers ready-made, so the automations can start the day the number is connected: one click
// adds them as drafts (and submits them to Meta when the number is connected). Nothing here touches the database.
import { cleanContent, type TplContent } from "./templates";

/** The three buttons of the messages to a client who didn't answer: each one does something when tapped. */
const ANSWERS = [
  { kind: "reply", text: "אפשר להתקשר עכשיו", act: "call" },
  { kind: "reply", text: "מתי נוח לכם?", act: "when" },
  { kind: "reply", text: "כבר לא רלוונטי", act: "lost" },
] as const;

export type ReadyKey = "na1" | "na2" | "na3";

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
};

export const READY_NO_ANSWER: ReadyKey[] = ["na1", "na2", "na3"];
