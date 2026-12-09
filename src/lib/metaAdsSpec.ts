// Building a lead campaign on Meta from the campaign wizard: what the wizard sends, checked, and the Marketing API
// requests made from it (lead form, campaign, ad set, creatives, ads). Pure: no database and no network, so the
// tests can check every request exactly. src/lib/metaAds.ts sends them.
import { z } from "zod";

// ---------------------------------------------------------------- money

/** Currencies Meta counts in whole units; every other currency is counted in hundredths (agorot for shekels). */
const WHOLE_UNITS = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
export const currencyOffset = (currency: string) => (WHOLE_UNITS.has(currency.toUpperCase()) ? 1 : 100);
/** ₪120 → 12000: how Meta wants a budget. */
export const toMinor = (major: number, currency: string) => Math.round(major * currencyOffset(currency));
export const fromMinor = (minor: number, currency: string) => minor / currencyOffset(currency);
/** Meta's spend ("123.45", in the account currency) → the smallest unit. */
export const spendToMinor = (spend: string | number | undefined | null, currency: string) => {
  const n = typeof spend === "number" ? spend : Number(spend ?? 0);
  return Number.isFinite(n) ? Math.round(n * currencyOffset(currency)) : 0;
};

/** ₪1,234 or ₪12.50: whole amounts without the agorot. */
export function money(minor: number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined) return "—";
  const v = fromMinor(minor, currency);
  try {
    return new Intl.NumberFormat("he-IL", { style: "currency", currency, maximumFractionDigits: Number.isInteger(v) || Math.abs(v) >= 100 ? 0 : 2, minimumFractionDigits: 0 }).format(v);
  } catch {
    return `${v.toFixed(0)} ${currency}`;
  }
}

/** Cost per result in the smallest unit, or null when there is nothing to divide by. */
export const per = (spend: number, count: number) => (count > 0 ? Math.round(spend / count) : null);

// ---------------------------------------------------------------- what the wizard sends

export const CTA_TYPES = ["SIGN_UP", "LEARN_MORE", "GET_QUOTE", "APPLY_NOW", "SUBSCRIBE", "DOWNLOAD"] as const;
export type Cta = (typeof CTA_TYPES)[number];
/** How the button reads on the ad (Meta writes it in the viewer's language). */
export const CTA_LABELS: Record<Cta, string> = {
  SIGN_UP: "הרשמה",
  LEARN_MORE: "לפרטים נוספים",
  GET_QUOTE: "קבלת הצעת מחיר",
  APPLY_NOW: "הגשת בקשה",
  SUBSCRIBE: "הרשמה לעדכונים",
  DOWNLOAD: "הורדה",
};

export const GOALS = ["LEAD_GENERATION", "QUALITY_LEAD"] as const;
export type Goal = (typeof GOALS)[number];
export const GOAL_LABELS: Record<Goal, string> = {
  LEAD_GENERATION: "כמה שיותר לידים",
  QUALITY_LEAD: "לידים שמגיעים לפגישות (Conversion leads)",
};

/**
 * Meta's special ad categories. Housing must be declared for ads shown in the US, Canada and parts of Europe; in Israel
 * it is not required. With a category, age, gender and small radiuses can't be targeted.
 */
export const SPECIAL = ["NONE", "HOUSING", "FINANCIAL_PRODUCTS_SERVICES"] as const;
export type Special = (typeof SPECIAL)[number];
export const SPECIAL_LABELS: Record<Special, string> = { NONE: "ללא", HOUSING: "דיור (Housing)", FINANCIAL_PRODUCTS_SERVICES: "מוצרים ושירותים פיננסיים" };
/** Around a city Meta takes a radius of 17 to 80 km (10 to 50 miles). */
export const CITY_MIN_RADIUS_KM = 17;
export const CITY_MAX_RADIUS_KM = 80;
/** With a special category, a city radius can't be smaller than 15 miles. */
export const SPECIAL_MIN_RADIUS_KM = 25;

const text = (min: number, max: number, msg: string) => z.string().trim().min(min, msg).max(max, `${msg}: עד ${max} תווים`);
const url = z
  .string()
  .trim()
  .url("כתובת לא תקינה")
  .refine((u) => /^https?:\/\//i.test(u), "כתובת לא תקינה");
const numericId = z.string().regex(/^\d{1,30}$/, "מזהה לא תקין");

const media = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), hash: z.string().regex(/^[A-Za-z0-9_:-]{8,80}$/, "התמונה לא עלתה"), url: z.string().url().nullable().optional() }),
  z.object({ kind: z.literal("video"), videoId: numericId, thumb: z.string().url().nullable().optional() }),
]);
export type Media = z.infer<typeof media>;

const newForm = z.object({
  mode: z.literal("new"),
  name: text(2, 120, "שם הטופס"),
  introTitle: z.string().trim().max(60, "כותרת הפתיחה: עד 60 תווים").default(""),
  introPoints: z.array(z.string().trim().min(1).max(80, "כל שורה בפתיחה: עד 80 תווים")).max(5).default([]),
  email: z.boolean().default(false),
  city: z.boolean().default(false),
  questions: z
    .array(z.object({ label: text(2, 80, "השאלה"), options: z.array(z.string().trim().min(1).max(60)).max(10).default([]) }))
    .max(3, "עד 3 שאלות משלכם")
    .default([]),
  quality: z.boolean().default(false),
  privacyUrl: url,
  privacyText: text(2, 70, "שם הקישור למדיניות הפרטיות"),
  thanksTitle: text(2, 60, "כותרת התודה"),
  thanksBody: z.string().trim().max(160, "טקסט התודה: עד 160 תווים").default(""),
  website: url.nullable().default(null),
});
export type NewForm = z.infer<typeof newForm>;

const city = z.object({
  key: z.string().regex(/^\d{1,20}$/),
  name: z.string().trim().min(1).max(80),
  radius: z.number().int().min(CITY_MIN_RADIUS_KM, `הרדיוס סביב עיר הוא לפחות ${CITY_MIN_RADIUS_KM} ק״מ`).max(CITY_MAX_RADIUS_KM, `הרדיוס סביב עיר הוא עד ${CITY_MAX_RADIUS_KM} ק״מ`),
});

export const wizardSchema = z
  .object({
    accountId: z.string().regex(/^act_\d{1,30}$/, "צריך לבחור חשבון מודעות"),
    projectId: z.string().trim().min(1, "צריך לבחור פרויקט"),
    pageId: numericId,
    name: text(2, 200, "שם הקמפיין"),
    form: z.discriminatedUnion("mode", [z.object({ mode: z.literal("existing"), formId: numericId }), newForm]),
    audience: z.object({
      where: z.discriminatedUnion("kind", [z.object({ kind: z.literal("country") }), z.object({ kind: z.literal("cities"), cities: z.array(city).min(1, "צריך לבחור לפחות עיר אחת").max(25) })]),
      ageMin: z.number().int().min(18).max(65),
      ageMax: z.number().int().min(18).max(65),
      gender: z.enum(["all", "men", "women"]),
      advantage: z.boolean(),
      special: z.enum(SPECIAL),
    }),
    budget: z.object({
      daily: z.number().min(1, "התקציב היומי קטן מדי").max(1_000_000, "התקציב היומי גדול מדי"),
      start: z.iso.datetime({ offset: true }).nullable(),
      end: z.iso.datetime({ offset: true }).nullable(),
      goal: z.enum(GOALS),
    }),
    ads: z
      .array(z.object({ media, text: text(1, 2000, "הטקסט של המודעה"), title: text(1, 120, "הכותרת של המודעה"), description: z.string().trim().max(120, "התיאור: עד 120 תווים").default("") }))
      .min(1, "צריך לפחות מודעה אחת")
      .max(6, "עד 6 מודעות בקמפיין"),
    cta: z.enum(CTA_TYPES),
  })
  .superRefine((w, ctx) => {
    if (w.audience.ageMin > w.audience.ageMax) ctx.addIssue({ code: "custom", path: ["audience"], message: "הגיל המינימלי גדול מהמקסימלי" });
    const { start, end } = w.budget;
    if (end && new Date(end).getTime() <= (start ? new Date(start).getTime() : Date.now()) + 3600_000)
      ctx.addIssue({ code: "custom", path: ["budget"], message: "תאריך הסיום צריך להיות לפחות שעה אחרי ההתחלה" });
  });
export type Wizard = z.infer<typeof wizardSchema>;

// ---------------------------------------------------------------- the requests

/** A request's parameters as the Graph API helper sends them (objects and lists go as JSON). */
export type Params = Record<string, string | number | boolean | object | null | undefined>;

/** Facebook Lead Ads, Instagram included: the ad's link is always this address; the form opens instead. */
export const LEAD_AD_LINK = "https://fb.me/";

export function formParams(f: NewForm): Params {
  const questions: Record<string, unknown>[] = [
    { type: "FULL_NAME", key: "full_name" },
    { type: "PHONE", key: "phone_number" },
  ];
  if (f.email) questions.push({ type: "EMAIL", key: "email" });
  if (f.city) questions.push({ type: "CITY", key: "city" });
  f.questions.forEach((q, i) => {
    const key = `question_${i + 1}`;
    questions.push({ type: "CUSTOM", key, label: q.label, ...(q.options.length ? { options: q.options.map((o, j) => ({ key: `${key}_${j + 1}`, value: o })) } : {}) });
  });
  const intro = f.introTitle
    ? { context_card: { title: f.introTitle, style: f.introPoints.length ? "LIST_STYLE" : "PARAGRAPH_STYLE", content: f.introPoints.length ? f.introPoints : [f.introTitle], button_text: "המשך" } }
    : {};
  return {
    name: f.name,
    locale: "HE_IL",
    questions,
    privacy_policy: { url: f.privacyUrl, link_text: f.privacyText.slice(0, 70) },
    ...intro,
    thank_you_page: f.website
      ? { title: f.thanksTitle, body: f.thanksBody || f.thanksTitle, button_type: "VIEW_WEBSITE", button_text: "לאתר שלנו", website_url: f.website }
      : { title: f.thanksTitle, body: f.thanksBody || f.thanksTitle, button_type: "NONE" },
    ...(f.website ? { follow_up_action_url: f.website } : {}),
    is_optimized_for_quality: f.quality,
    // the form is seen only through the ads, not as a post on the page
    block_display_for_non_targeted_viewer: true,
  };
}

export function campaignParams(w: Wizard, currency: string): Params {
  const special = w.audience.special !== "NONE";
  return {
    name: w.name,
    objective: "OUTCOME_LEADS",
    // nothing runs and nothing is spent until someone publishes it from the campaign's screen
    status: "PAUSED",
    buying_type: "AUCTION",
    special_ad_categories: special ? [w.audience.special] : [],
    ...(special ? { special_ad_category_country: ["IL"] } : {}),
    // the budget is the campaign's (Advantage campaign budget), so the ad set has none
    daily_budget: toMinor(w.budget.daily, currency),
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
  };
}

/**
 * Who sees the ads. With Advantage+ audience (Meta's recommendation) age and gender are suggestions: Meta may go
 * beyond them, the minimum age may only be 18 to 25, and the maximum is always 65+. Without it they are hard limits.
 * With a special ad category: everyone 18 and up, and no gender.
 */
export function targetingSpec(a: Wizard["audience"]): Params {
  const special = a.special !== "NONE";
  const geo =
    a.where.kind === "country"
      ? { countries: ["IL"] }
      : { cities: a.where.cities.map((c) => ({ key: c.key, radius: special ? Math.max(c.radius, SPECIAL_MIN_RADIUS_KM) : c.radius, distance_unit: "kilometer" })) };
  const t: Params = { geo_locations: geo };
  if (special) {
    t.age_min = 18;
    t.age_max = 65;
    t.targeting_automation = { advantage_audience: 0 };
    return t;
  }
  const narrowed = a.ageMin > 18 || a.ageMax < 65;
  if (a.advantage) {
    t.age_min = Math.min(Math.max(a.ageMin, 18), 25);
    if (narrowed) t.age_range = [a.ageMin, a.ageMax];
  } else {
    t.age_min = a.ageMin;
    t.age_max = a.ageMax;
  }
  if (a.gender !== "all") t.genders = [a.gender === "men" ? 1 : 2];
  t.targeting_automation = { advantage_audience: a.advantage ? 1 : 0 };
  return t;
}

export function adsetParams(w: Wizard, ids: { campaignId: string; datasetId: string | null }): Params {
  const quality = w.budget.goal === "QUALITY_LEAD";
  return {
    name: `${w.name} | קהל`,
    campaign_id: ids.campaignId,
    // on, under a paused campaign: Meta reviews the ads now, and publishing is switching the campaign on
    status: "ACTIVE",
    billing_event: "IMPRESSIONS",
    optimization_goal: w.budget.goal,
    destination_type: "ON_AD",
    // the page the form belongs to; with conversion leads, also the dataset the CRM stages are sent to
    promoted_object: { page_id: w.pageId, ...(quality && ids.datasetId ? { pixel_id: ids.datasetId } : {}) },
    targeting: targetingSpec(w.audience),
    ...(w.budget.start ? { start_time: new Date(w.budget.start).toISOString() } : {}),
    ...(w.budget.end ? { end_time: new Date(w.budget.end).toISOString() } : {}),
  };
}

/** One ad's look: a picture or a video, the texts, and the button that opens the lead form. */
export function creativeParams(ad: Wizard["ads"][number], ctx: { name: string; pageId: string; formId: string; cta: Cta; instagramId: string | null }): Params {
  const story: Record<string, unknown> = { page_id: ctx.pageId };
  if (ctx.instagramId) story.instagram_user_id = ctx.instagramId;
  if (ad.media.kind === "image") {
    story.link_data = {
      image_hash: ad.media.hash,
      link: LEAD_AD_LINK,
      message: ad.text,
      name: ad.title,
      ...(ad.description ? { description: ad.description } : {}),
      call_to_action: { type: ctx.cta, value: { lead_gen_form_id: ctx.formId } },
    };
  } else {
    story.video_data = {
      video_id: ad.media.videoId,
      ...(ad.media.thumb ? { image_url: ad.media.thumb } : {}),
      message: ad.text,
      title: ad.title,
      ...(ad.description ? { link_description: ad.description } : {}),
      call_to_action: { type: ctx.cta, value: { link: LEAD_AD_LINK, lead_gen_form_id: ctx.formId } },
    };
  }
  return { name: ctx.name, object_story_spec: story };
}

export function adParams(ctx: { name: string; adsetId: string; creativeId: string }): Params {
  return { name: ctx.name, adset_id: ctx.adsetId, creative: { creative_id: ctx.creativeId }, status: "ACTIVE" };
}

/** "מטרו רעננה | לידים | 9.12": a name nobody has to type. */
export function suggestName(project: string, now = new Date()): string {
  return `${project} | לידים | ${now.getDate()}.${now.getMonth() + 1}`;
}

// ---------------------------------------------------------------- what comes back

/** Leads in an insights row: Instant Form leads ("lead"), or the grouped count Meta uses in some accounts. */
export function leadsOf(actions: { action_type?: string; value?: string | number }[] | undefined): number {
  const get = (t: string) => {
    const v = Number(actions?.find((a) => a.action_type === t)?.value ?? 0);
    return Number.isFinite(v) ? v : 0;
  };
  return get("lead") || get("onsite_conversion.lead_grouped") || get("leadgen_grouped") || get("onsite_conversion.lead") || 0;
}

/** effective_status as people read it. */
export const EFFECTIVE: Record<string, { l: string; c: string }> = {
  ACTIVE: { l: "פעיל", c: "s-won" },
  PAUSED: { l: "מושהה", c: "s-noans" },
  CAMPAIGN_PAUSED: { l: "מושהה", c: "s-noans" },
  ADSET_PAUSED: { l: "מושהה", c: "s-noans" },
  PENDING_REVIEW: { l: "בבדיקה של מטא", c: "s-meet" },
  IN_PROCESS: { l: "בעיבוד", c: "s-meet" },
  PREAPPROVED: { l: "אושר מראש", c: "s-meet" },
  WITH_ISSUES: { l: "יש בעיה", c: "s-lost" },
  DISAPPROVED: { l: "נדחה", c: "s-lost" },
  PENDING_BILLING_INFO: { l: "חסרים פרטי תשלום", c: "s-lost" },
  ARCHIVED: { l: "בארכיון", c: "s-new" },
  DELETED: { l: "נמחק", c: "s-new" },
};
export const effectiveOf = (s: string | null | undefined) => EFFECTIVE[s ?? ""] ?? { l: s || "לא ידוע", c: "s-new" };

/** Ads Manager, on one campaign. */
export function adsManagerUrl(accountId: string, campaignId?: string): string {
  const q = new URLSearchParams({ act: accountId.replace(/^act_/, "") });
  if (campaignId) q.set("selected_campaign_ids", campaignId);
  return `https://adsmanager.facebook.com/adsmanager/manage/campaigns?${q}`;
}

/** A day in a time zone, as Meta's insights write it: "2026-12-09". */
export function dayIn(tz: string | null | undefined, d: Date): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
}
