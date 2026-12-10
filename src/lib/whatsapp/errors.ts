// What Meta's error codes mean for us, and the words for the people who read the report:
//   retry   try the same message again in a little while (limits, a passing fault)
//   fail    this message will not go out; the rest carry on
//   pause   stop the whole broadcast until someone fixes the cause (a paused template, payment, the access token)
//   optout  the client told WhatsApp they don't want marketing messages from the business
//   window  more than 24 hours since the client wrote: only a template may be sent
export type WaErrorKind = "retry" | "fail" | "pause" | "optout" | "window";
export type WaErrorInfo = { kind: WaErrorKind; text: string };

const RETRY_LIMIT = "הגענו למגבלת השליחה של Meta. השליחה תימשך בעוד כמה דקות";
const PASSING = "תקלה זמנית אצל Meta. ננסה שוב בעוד רגע";

const CODES: Record<number, WaErrorInfo> = {
  131047: { kind: "window", text: "עברו יותר מ-24 שעות מההודעה האחרונה של הלקוח, ולכן אפשר לשלוח לו רק תבנית מאושרת" },
  470: { kind: "window", text: "עברו יותר מ-24 שעות מההודעה האחרונה של הלקוח, ולכן אפשר לשלוח לו רק תבנית מאושרת" },
  131026: { kind: "fail", text: "המספר לא רשום בוואטסאפ, או שהאפליקציה של הלקוח ישנה מדי" },
  131049: { kind: "fail", text: "Meta לא מסרה את ההודעה כדי לא להציף את הלקוח בהודעות שיווקיות. אפשר לנסות שוב בעוד כמה ימים" },
  131050: { kind: "optout", text: "הלקוח ביקש מוואטסאפ להפסיק לקבל הודעות שיווקיות מהעסק" },
  130429: { kind: "retry", text: RETRY_LIMIT },
  131056: { kind: "retry", text: "נשלחו יותר מדי הודעות לאותו לקוח בזמן קצר. ננסה שוב בעוד כמה דקות" },
  80007: { kind: "retry", text: RETRY_LIMIT },
  4: { kind: "retry", text: RETRY_LIMIT },
  1: { kind: "retry", text: PASSING },
  2: { kind: "retry", text: PASSING },
  131000: { kind: "retry", text: PASSING },
  131016: { kind: "retry", text: PASSING },
  131048: { kind: "pause", text: "Meta הגבילה את המספר העסקי כי הרבה לקוחות חסמו אותו או דיווחו עליו" },
  131042: { kind: "pause", text: "יש בעיה בתשלום בחשבון הוואטסאפ ב-Meta. צריך לעדכן אמצעי תשלום ואז להמשיך" },
  131031: { kind: "pause", text: "Meta נעלה את החשבון העסקי. צריך לבדוק ב-Business Manager" },
  368: { kind: "pause", text: "Meta חסמה זמנית את המספר העסקי בגלל הפרת מדיניות" },
  190: { kind: "pause", text: "מפתח הגישה ל-Meta פג או בוטל. צריך ליצור מפתח חדש ולעדכן את WHATSAPP_TOKEN בשרת" },
  10: { kind: "pause", text: "למפתח הגישה אין הרשאה לפעולה הזו. צריך לבדוק את ההרשאות של ה-System User ב-Meta" },
  200: { kind: "pause", text: "למפתח הגישה אין הרשאה לפעולה הזו. צריך לבדוק את ההרשאות של ה-System User ב-Meta" },
  133010: { kind: "pause", text: "המספר העסקי לא רשום ב-WhatsApp Cloud API" },
  132001: { kind: "pause", text: "התבנית לא קיימת ב-Meta או שאינה מאושרת בעברית" },
  132015: { kind: "pause", text: "Meta השהתה את התבנית בגלל איכות נמוכה" },
  132016: { kind: "pause", text: "Meta השביתה את התבנית" },
  132000: { kind: "fail", text: "מספר השדות שנשלחו לא מתאים לתבנית" },
  132005: { kind: "fail", text: "ההודעה ארוכה מדי אחרי מילוי השדות" },
  132007: { kind: "fail", text: "התוכן שנשלח מפר את המדיניות של Meta" },
  132012: { kind: "fail", text: "אחד השדות לא בצורה שהתבנית מצפה לה" },
  131008: { kind: "fail", text: "חסר פרט חובה בהודעה" },
  131009: { kind: "fail", text: "אחד הפרטים בהודעה לא תקין" },
  131021: { kind: "fail", text: "אי אפשר לשלוח הודעה למספר העסקי עצמו" },
  131051: { kind: "fail", text: "סוג ההודעה לא נתמך" },
  131052: { kind: "fail", text: "לא הצלחנו להוריד את הקובץ" },
  131053: { kind: "fail", text: "לא הצלחנו להעלות את הקובץ" },
};

/** What an error means. No code at all: the request did not reach Meta (network, timeout), so it is tried again. */
export function waErrorInfo(code: number | null | undefined, message?: string | null): WaErrorInfo {
  if (code == null) return { kind: "retry", text: "לא הצלחנו להגיע ל-Meta. ננסה שוב בעוד רגע" };
  const known = CODES[code];
  if (known) return known;
  if (code >= 132000 && code < 133000) return { kind: "fail", text: `בעיה בתבנית${message ? `: ${message}` : ""}` };
  return { kind: "fail", text: message ? `Meta: ${message}` : `שגיאה ${code} מ-Meta` };
}
