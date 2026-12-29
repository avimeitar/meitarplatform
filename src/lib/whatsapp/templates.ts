// WhatsApp message templates, without the database: their fields, Meta's rules, what goes to Meta for approval, and
// the words that go into a message. The screens, the broadcasts, the conversations and the tests share it.
//
// A template keeps the system's field names in braces, e.g. "היי {לקוח}". Meta gets {{1}}, {{2}} in their place, in
// order (a field used twice takes two places), with an example for each.
import { fD, fT, WD } from "@/lib/crm/dates";
import { normalizePhone } from "@/lib/phone";

export type TplCategory = "MARKETING" | "UTILITY";
export type ButtonKind = "reply" | "optout" | "url" | "phone";
/** What a quick reply does when the client taps it, beyond showing in the conversation. */
export type ButtonAct = "call" | "when" | "lost" | "confirm" | "reschedule" | "noparking" | "details" | "notnow";
export type TplButton = { kind: ButtonKind; text: string; url?: string; phone?: string; act?: ButtonAct };
export type TplContent = {
  title: string;
  category: TplCategory;
  headerKind: "none" | "text";
  header: string;
  body: string;
  footer: string;
  buttons: TplButton[];
  /** an example for each field, by the field's name */
  examples: Record<string, string>;
};

export const LIMITS = { title: 60, header: 60, body: 1024, footer: 60, button: 25, buttons: 10, url: 2, phone: 1, field: 30, param: 200 } as const;

export const CATEGORY_LABEL: Record<TplCategory, string> = { MARKETING: "שיווק", UTILITY: "שירות" };
export const STATUS_LABEL: Record<string, string> = {
  DRAFT: "טיוטה",
  PENDING: "ממתינה לאישור",
  APPROVED: "מאושרת",
  REJECTED: "נדחתה",
  PAUSED: "הושהתה",
  DISABLED: "הושבתה",
  IN_APPEAL: "בערעור",
  PENDING_DELETION: "נמחקת",
  DELETED: "נמחקה",
  LIMIT_EXCEEDED: "חריגה ממכסת התבניות",
};
export const BUTTON_LABEL: Record<ButtonKind, string> = { reply: "תשובה מהירה", optout: "הסרה מהרשימה", url: "קישור", phone: "חיוג" };

/** The answer a client's tap on the removal button carries. */
export const OPTOUT_PAYLOAD = "OPTOUT";

/** Quick replies that do something: the client manager is asked to call now, the client picks when, or says it is no longer relevant. */
export const BUTTON_ACTS: Record<ButtonAct, string> = {
  call: "בקשה שנתקשר עכשיו",
  when: "הלקוח בוחר מתי נוח שנחזור",
  lost: "כבר לא רלוונטי (הלקוח בוחר סיבה)",
  confirm: "אישור הגעה לפגישה (הסטטוס מתעדכן)",
  reschedule: "בקשה לשנות את מועד הפגישה",
  noparking: "לא צריך חנייה",
  details: "רוצה פרטים (הלקוח חוזר לטיפול, ונפתחת משימה לנציג)",
  notnow: "לא כרגע (נרשם בכרטיס)",
};
export const isButtonAct = (x: unknown): x is ButtonAct => typeof x === "string" && Object.prototype.hasOwnProperty.call(BUTTON_ACTS, x);
/** The answers taps carry: "ACT:call", and from the choices that follow, "ACT:at:<time>" and "ACT:why:<n>". */
export const ACT_PREFIX = "ACT:";

/** The fields the system fills in by itself, for each client. Any other name is filled in by hand when sending. */
export const LEAD_FIELDS = [
  { key: "לקוח", label: "השם הפרטי של הלקוח", example: "נועה", fallback: "" },
  { key: "מנהל הלקוח", label: "השם הפרטי של מנהל הלקוח", example: "אורנה", fallback: "הצוות שלנו" },
  { key: "נציג", label: "השם הפרטי של מי ששולח", example: "אורנה", fallback: "" },
  { key: "פרויקט", label: "הפרויקט של הלקוח", example: "מטרו רעננה", fallback: "הפרויקטים שלנו" },
  { key: "יום", label: "יום הפגישה הקרובה של הלקוח", example: "שלישי 18.11", fallback: "" },
  { key: "שעה", label: "שעת הפגישה הקרובה של הלקוח", example: "10:00", fallback: "" },
  { key: "רכב", label: "מספר הרכב שנרשם לפגישה הקרובה", example: "12-345-67", fallback: "" },
] as const;
export type LeadFieldKey = (typeof LEAD_FIELDS)[number]["key"];
export const leadField = (k: string) => LEAD_FIELDS.find((f) => f.key === k);
export const isLeadField = (k: string): k is LeadFieldKey => !!leadField(k);

const FIELD_RE = /\{([^{}\n]{1,30})\}/g;
const FIELD_ONE = /\{[^{}\n]{1,30}\}/;

/** The fields a text uses, each once, in the order they first appear. */
export function fieldsOf(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(FIELD_RE)) {
    const k = m[1].trim();
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/** The field in each of Meta's places, in order: {{1}} is the first. */
export const slotsOf = (body: string): string[] => [...body.matchAll(FIELD_RE)].map((m) => m[1].trim());

/** The body as Meta gets it. */
export function metaBody(body: string): string {
  let i = 0;
  return body.replace(FIELD_RE, () => `{{${++i}}}`);
}

/** Quick replies first, then links and calls: Meta wants each kind together. */
export function orderButtons(buttons: TplButton[]): TplButton[] {
  const quick = (b: TplButton) => b.kind === "reply" || b.kind === "optout";
  return [...buttons.filter(quick), ...buttons.filter((b) => !quick(b))];
}

const hasEmoji = (s: string) => /\p{Extended_Pictographic}/u.test(s);
const oneLine = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** What a screen sent, cleaned up. Too-long texts are kept long enough for the checks to point them out. */
export function cleanContent(raw: unknown): TplContent {
  const r = (raw ?? {}) as Record<string, unknown>;
  const body =
    typeof r.body === "string"
      ? r.body
          .replace(/\r\n?/g, "\n")
          .replace(/[ \t]+\n/g, "\n")
          .replace(/\n{3,}/g, "\n\n")
          .trim()
          .slice(0, 2000)
      : "";
  const buttons: TplButton[] = [];
  for (const x of Array.isArray(r.buttons) ? r.buttons.slice(0, 12) : []) {
    const b = (x ?? {}) as Record<string, unknown>;
    const kind = (["reply", "optout", "url", "phone"] as const).find((k) => k === b.kind);
    if (!kind) continue;
    buttons.push({
      kind,
      text: oneLine(b.text, 40),
      ...(kind === "url" ? { url: oneLine(b.url, 2000) } : {}),
      ...(kind === "phone" ? { phone: oneLine(b.phone, 30) } : {}),
      ...(kind === "reply" && isButtonAct(b.act) ? { act: b.act } : {}),
    });
  }
  const examples: Record<string, string> = {};
  const ex = (r.examples ?? {}) as Record<string, unknown>;
  for (const f of fieldsOf(body)) {
    const v = typeof ex[f] === "string" ? oneLine(ex[f], LIMITS.param) : "";
    examples[f] = v || leadField(f)?.example || "";
  }
  return {
    title: oneLine(r.title, 80),
    category: r.category === "UTILITY" ? "UTILITY" : "MARKETING",
    headerKind: r.headerKind === "text" ? "text" : "none",
    header: typeof r.header === "string" ? r.header.trim().slice(0, 100) : "",
    body,
    footer: typeof r.footer === "string" ? r.footer.trim().slice(0, 100) : "",
    buttons: orderButtons(buttons),
    examples,
  };
}

export type Check = { ok: boolean; text: string };
export type Problem = { field: "title" | "header" | "body" | "footer" | "buttons" | "examples"; text: string };

const n = (x: number) => x.toLocaleString("en-US");

/** Meta's rules and the law's, as a list a person can read: what is fine, and what keeps the template from going out. */
export function checkTemplate(t: TplContent): { problems: Problem[]; checks: Check[] } {
  const problems: Problem[] = [];
  const checks: Check[] = [];
  const marketing = t.category === "MARKETING";
  const body = t.body.trim();
  const fields = fieldsOf(body);

  if (!t.title) problems.push({ field: "title", text: "צריך לתת לתבנית שם" });
  else if (t.title.length > LIMITS.title) problems.push({ field: "title", text: `השם ארוך מדי: עד ${LIMITS.title} תווים` });

  if (t.headerKind === "text") {
    if (!t.header) problems.push({ field: "header", text: "הכותרת ריקה. אפשר לכתוב כותרת או לבחור ״בלי״" });
    else if (t.header.length > LIMITS.header) problems.push({ field: "header", text: `הכותרת ארוכה מדי: עד ${LIMITS.header} תווים` });
    else if (/\n/.test(t.header)) problems.push({ field: "header", text: "הכותרת צריכה להיות בשורה אחת" });
    else if (hasEmoji(t.header)) problems.push({ field: "header", text: "Meta לא מאשרת אימוג׳י בכותרת" });
    else if (/[{}]/.test(t.header)) problems.push({ field: "header", text: "אי אפשר לשים שדות בכותרת" });
  }

  if (!body) problems.push({ field: "body", text: "צריך לכתוב את תוכן ההודעה" });
  const length = metaBody(body).length;
  if (length > LIMITS.body) problems.push({ field: "body", text: `ההודעה ארוכה מדי: ${n(length)} תווים מתוך ${n(LIMITS.body)}` });
  if (/[{}]/.test(body.replace(FIELD_RE, ""))) problems.push({ field: "body", text: "יש סוגריים מסולסלים שאינם שדה. שדה נכתב כך: {לקוח}" });

  if (marketing) {
    const ad = body.startsWith("פרסומת");
    checks.push({ ok: ad, text: "מתחילה במילה ״פרסומת״, כמו שהחוק מחייב בהודעה שיווקית" });
    if (!ad && body) problems.push({ field: "body", text: "הודעה שיווקית צריכה להתחיל במילה ״פרסומת״" });
    const button = t.buttons.some((b) => b.kind === "optout");
    const words = /הסר|stop/i.test(t.footer) || /הסר|stop/i.test(body);
    checks.push({ ok: button || words, text: button && words ? "יש דרך להסרה: כפתור ״הסרה מהרשימה״ ושורה שמסבירה איך להסיר" : "יש דרך להסרה: כפתור ״הסרה מהרשימה״, או שורה שמסבירה איך להסיר" });
    if (!button && !words) problems.push({ field: "buttons", text: "בהודעה שיווקית צריך דרך להסרה: כפתור ״הסרה מהרשימה״, או שורה תחתונה כמו ״להסרה השיבו הסר״" });
  }

  const edge = !!body && (/^\{[^{}\n]{1,30}\}/.test(body) || /\{[^{}\n]{1,30}\}[\s.,!?…:;)"'״׳-]*$/.test(body));
  const adjacent = /\{[^{}\n]{1,30}\}[\s.,:;-]*\{[^{}\n]{1,30}\}/.test(body);
  checks.push({ ok: !edge && !adjacent, text: "אין שדה בתחילת ההודעה או בסופה, ואין שני שדות צמודים" });
  if (edge) problems.push({ field: "body", text: "Meta לא מאשרת שדה בתחילת ההודעה או בסופה. אפשר להוסיף מילה לפניו או אחריו" });
  if (adjacent) problems.push({ field: "body", text: "Meta לא מאשרת שני שדות צמודים. צריך מילה ביניהם" });
  if (fields.some((f) => f.length > LIMITS.field)) problems.push({ field: "body", text: `שם של שדה ארוך מדי: עד ${LIMITS.field} תווים` });

  if (fields.length) {
    const missing = fields.filter((f) => !t.examples[f]?.trim());
    checks.push({ ok: !missing.length, text: "יש דוגמה לכל שדה, כדי ש-Meta תוכל לבדוק את התבנית" });
    if (missing.length) problems.push({ field: "examples", text: `חסרה דוגמה לשדה ${missing.map((f) => `{${f}}`).join(", ")}` });
  }
  checks.push({ ok: length <= LIMITS.body && !!body, text: `${n(length)} תווים מתוך ${n(LIMITS.body)}` });

  if (t.footer.length > LIMITS.footer) problems.push({ field: "footer", text: `השורה התחתונה ארוכה מדי: עד ${LIMITS.footer} תווים` });
  if (/[{}]/.test(t.footer)) problems.push({ field: "footer", text: "אי אפשר לשים שדות בשורה התחתונה" });
  if (/\n/.test(t.footer)) problems.push({ field: "footer", text: "השורה התחתונה צריכה להיות בשורה אחת" });

  const b = t.buttons;
  if (b.length > LIMITS.buttons) problems.push({ field: "buttons", text: `אפשר עד ${LIMITS.buttons} כפתורים` });
  if (b.some((x) => !x.text)) problems.push({ field: "buttons", text: "לכל כפתור צריך טקסט" });
  if (b.some((x) => x.text.length > LIMITS.button)) problems.push({ field: "buttons", text: `הטקסט על כפתור יכול להיות עד ${LIMITS.button} תווים` });
  if (new Set(b.map((x) => x.text)).size !== b.length) problems.push({ field: "buttons", text: "שני כפתורים עם אותו טקסט" });
  if (b.filter((x) => x.kind === "url").length > LIMITS.url) problems.push({ field: "buttons", text: "אפשר עד שני כפתורי קישור" });
  if (b.filter((x) => x.kind === "phone").length > LIMITS.phone) problems.push({ field: "buttons", text: "אפשר כפתור חיוג אחד" });
  if (b.filter((x) => x.kind === "optout").length > 1) problems.push({ field: "buttons", text: "מספיק כפתור הסרה אחד" });
  if (b.some((x) => x.kind === "url" && !/^https:\/\/[^\s/]+\.[^\s]+$/.test(x.url ?? ""))) problems.push({ field: "buttons", text: "קישור בכפתור צריך להתחיל ב-https:// ולהיות כתובת מלאה" });
  if (b.some((x) => x.kind === "phone" && !normalizePhone(x.phone))) problems.push({ field: "buttons", text: "מספר הטלפון בכפתור החיוג לא תקין" });

  return { problems, checks };
}

/** What goes to Meta for a new template, or for an edit (name and language then stay as they were). */
export function metaPayload(t: TplContent, name: string, language = "he") {
  const body = t.body.trim();
  const slots = slotsOf(body);
  const components: Record<string, unknown>[] = [];
  if (t.headerKind === "text" && t.header) components.push({ type: "HEADER", format: "TEXT", text: t.header });
  components.push({ type: "BODY", text: metaBody(body), ...(slots.length ? { example: { body_text: [slots.map((s) => t.examples[s] || leadField(s)?.example || s)] } } : {}) });
  if (t.footer) components.push({ type: "FOOTER", text: t.footer });
  if (t.buttons.length)
    components.push({
      type: "BUTTONS",
      buttons: orderButtons(t.buttons).map((b) =>
        b.kind === "url" ? { type: "URL", text: b.text, url: b.url } : b.kind === "phone" ? { type: "PHONE_NUMBER", text: b.text, phone_number: normalizePhone(b.phone) ?? b.phone } : { type: "QUICK_REPLY", text: b.text },
      ),
    });
  return { name, language, category: t.category, components };
}

/** A template as Meta lists it. */
export type MetaTemplate = {
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  previous_category?: string;
  rejected_reason?: string;
  components?: { type: string; format?: string; text?: string; example?: { body_text?: string[][] }; buttons?: { type: string; text: string; url?: string; phone_number?: string }[] }[];
};

/** A template made in Meta's own screens, in the system's words: {{1}} becomes {שדה 1}. */
export function fromMeta(m: MetaTemplate): Omit<TplContent, "title"> | null {
  if (m.category !== "MARKETING" && m.category !== "UTILITY") return null;
  const c = (type: string) => m.components?.find((x) => x.type === type);
  const bodyC = c("BODY");
  if (!bodyC?.text) return null;
  const body = bodyC.text.replace(/\{\{\s*(\d+)\s*\}\}/g, (_a, d: string) => `{שדה ${d}}`);
  const examples: Record<string, string> = {};
  const ex = bodyC.example?.body_text?.[0] ?? [];
  slotsOf(body).forEach((s, i) => {
    if (!examples[s] && ex[i]) examples[s] = String(ex[i]);
  });
  const head = c("HEADER");
  const buttons: TplButton[] = (c("BUTTONS")?.buttons ?? []).map((b) =>
    b.type === "URL"
      ? { kind: "url" as const, text: b.text, url: b.url }
      : b.type === "PHONE_NUMBER"
        ? { kind: "phone" as const, text: b.text, phone: b.phone_number }
        : { kind: /הסר|stop|unsubscribe/i.test(b.text) ? ("optout" as const) : ("reply" as const), text: b.text },
  );
  return {
    category: m.category,
    headerKind: head?.format === "TEXT" && head.text ? "text" : "none",
    header: head?.format === "TEXT" ? (head.text ?? "") : "",
    body,
    footer: c("FOOTER")?.text ?? "",
    buttons,
    examples,
  };
}

/** Why Meta said no, in words a person can act on. */
export function rejectionText(reason: string | null | undefined): string {
  switch ((reason ?? "").toUpperCase()) {
    case "ABUSIVE_CONTENT":
      return "Meta חושבת שהתוכן פוגעני או מטעה. כדאי לנסח מחדש ולהגיש שוב.";
    case "INVALID_FORMAT":
      return "המבנה של התבנית לא תקין, למשל שדה בתחילת ההודעה או בסופה. כדאי לתקן ולהגיש שוב.";
    case "PROMOTIONAL":
      return "התבנית הוגשה כ״שירות״ אבל יש בה תוכן שיווקי. אפשר להגיש אותה כ״שיווק״.";
    case "INCORRECT_CATEGORY":
      return "הסוג שנבחר לא מתאים לתוכן. אפשר לבחור סוג אחר ולהגיש שוב.";
    case "TAG_CONTENT_MISMATCH":
      return "הסוג או השפה שנבחרו לא מתאימים לתוכן.";
    case "SCAM":
      return "Meta חושדת שהתוכן מטעה. כדאי לנסח מחדש, בלי הבטחות לרווח, ולהגיש שוב.";
    default:
      return "Meta לא אישרה את התבנית. כדאי לנסח מחדש ולהגיש שוב.";
  }
}

/** A name for Meta: only lowercase English, digits and _. The name people see stays in the system. */
export function newTemplateName(now = new Date()): string {
  const d = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  return `meitar_${d}_${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
}

// ---------------------------------------------------------------- filling in the fields

/** How a broadcast fills one field: each client's own value, or the same words for everyone; and what to write when a client has none. */
export type FieldFill = { from: "lead" | "fixed"; value?: string; fallback?: string };
export type Fill = Record<string, FieldFill>;

/** Words that may go into a field: one line, no long runs of spaces (Meta refuses them). */
export const cleanParam = (v: unknown) =>
  String(v ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim()
    .slice(0, LIMITS.param);

const first = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0] ?? "";

/** A client's own value for each of the system's fields. */
export function leadValues(x: { name: string; owner?: string | null; project?: string | null; sender?: string | null; meetingAt?: Date | null; car?: string | null }): Record<LeadFieldKey, string> {
  const m = x.meetingAt ?? null;
  return {
    לקוח: /\p{L}/u.test(first(x.name)) ? first(x.name) : "",
    "מנהל הלקוח": first(x.owner),
    נציג: first(x.sender),
    פרויקט: (x.project ?? "").trim(),
    יום: m ? `${WD[m.getDay()]} ${fD(m)}` : "",
    שעה: m ? fT(m) : "",
    רכב: (x.car ?? "").trim(),
  };
}

/** The words for each of the template's places, or the fields nothing could be found for. */
export function resolveParams(body: string, own: Partial<Record<string, string>>, fill: Fill = {}): { params: string[]; values: Record<string, string>; missing: string[] } {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const f of fieldsOf(body)) {
    const how = fill[f];
    let v = how?.from === "fixed" ? cleanParam(how.value) : cleanParam(own[f]);
    if (!v) v = cleanParam(how?.fallback ?? leadField(f)?.fallback ?? "");
    if (v) values[f] = v;
    else missing.push(f);
  }
  return { params: slotsOf(body).map((s) => values[s] ?? ""), values, missing };
}

/** The text with its fields filled in, as the client reads it. */
export function fillBody(body: string, values: Record<string, string>): string {
  return body.replace(FIELD_RE, (all, raw: string) => values[raw.trim()] ?? all);
}

/** What is sent with a template: the words for its places, and the answers the removal button and the acting quick replies carry. */
export function sendComponents(t: { buttons: TplButton[] }, params: string[]) {
  const components: Record<string, unknown>[] = [];
  if (params.length) components.push({ type: "body", parameters: params.map((text) => ({ type: "text", text })) });
  orderButtons(t.buttons).forEach((b, i) => {
    const payload = b.kind === "optout" ? OPTOUT_PAYLOAD : b.kind === "reply" && b.act ? ACT_PREFIX + b.act : null;
    if (payload) components.push({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload }] });
  });
  return components;
}

export const parseButtons = (raw: unknown): TplButton[] => cleanContent({ buttons: raw }).buttons;

/** Whether a field appears in a text, e.g. to tell a person what will be written. */
export const usesField = (body: string, f: string) => new RegExp(`\\{\\s*${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\}`).test(body);
export const hasFields = (s: string) => FIELD_ONE.test(s);
