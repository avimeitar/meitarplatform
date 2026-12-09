// Meta campaigns: the requests the campaign wizard makes, and the stages that go back to Meta (conversion leads).
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  adParams,
  adsetParams,
  campaignParams,
  creativeParams,
  formParams,
  fromMinor,
  leadsOf,
  spendToMinor,
  targetingSpec,
  toMinor,
  wizardSchema,
  type NewForm,
  type Wizard,
} from "@/lib/metaAdsSpec";
import { emailHash, eventsJson, LEAD_EVENT_SOURCE, phoneHash } from "@/lib/metaCapi";
import { stageOf, stagesFor } from "@/lib/metaStages";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

type Input = z.input<typeof wizardSchema>;

/** What the wizard sends, as the person filled it in. */
const input = (): Input => ({
  accountId: "act_1234567890",
  projectId: "proj-1",
  pageId: "111222333",
  name: "מטרו רעננה | לידים",
  form: {
    mode: "new",
    name: "טופס רעננה",
    introTitle: "דירות ברעננה",
    introPoints: ["מפרט עשיר", "קרוב לרכבת"],
    email: true,
    city: false,
    questions: [{ label: "כמה חדרים מחפשים?", options: ["4 חדרים", "5 חדרים"] }],
    quality: true,
    privacyUrl: "https://crm.example.co.il/privacy",
    privacyText: "מדיניות הפרטיות",
    thanksTitle: "תודה!",
    thanksBody: "",
    website: null,
  },
  audience: { where: { kind: "cities", cities: [{ key: "2456789", name: "רעננה", radius: 17 }] }, ageMin: 30, ageMax: 60, gender: "all", advantage: true, special: "NONE" },
  budget: { daily: 150.5, start: null, end: null, goal: "QUALITY_LEAD" },
  ads: [{ media: { kind: "image", hash: "abcdef0123456789abcdef0123456789", url: null }, text: "4 חדרים ברעננה", title: "מטרו רעננה", description: "" }],
  cta: "SIGN_UP",
});
const wizard = (patch: (w: Input) => void = () => {}): Wizard => {
  const w = input();
  patch(w);
  return wizardSchema.parse(w);
};
/** Whether the wizard's choices pass, after a change. */
const passes = (patch: (w: Input) => void) => {
  const w = input();
  patch(w);
  return wizardSchema.safeParse(w).success;
};

describe("the wizard's choices", () => {
  it("are checked before anything is sent to Facebook", () => {
    expect(() => wizard()).not.toThrow();
    expect(passes((w) => (w.accountId = "1234567890"))).toBe(false);
    expect(passes((w) => Object.assign(w.audience, { ageMin: 50, ageMax: 40 }))).toBe(false);
    expect(passes((w) => (w.ads = Array.from({ length: 7 }, () => input().ads[0])))).toBe(false);
    expect(passes((w) => (w.ads[0].media = { kind: "image", hash: "", url: null }))).toBe(false);
    expect(passes((w) => (w.audience.where = { kind: "cities", cities: [] }))).toBe(false);
    // around a city Meta takes 17 to 80 km
    expect(passes((w) => (w.audience.where = { kind: "cities", cities: [{ key: "2456789", name: "רעננה", radius: 10 }] }))).toBe(false);
    expect(passes((w) => (w.audience.where = { kind: "cities", cities: [{ key: "2456789", name: "רעננה", radius: 81 }] }))).toBe(false);
    expect(passes((w) => (w.budget.daily = 0.5))).toBe(false);
    // the end at least an hour after the start
    expect(passes((w) => Object.assign(w.budget, { start: "2027-01-10T10:00:00+02:00", end: "2027-01-10T10:30:00+02:00" }))).toBe(false);
    expect(passes((w) => Object.assign(w.budget, { start: "2027-01-10T10:00:00+02:00", end: "2027-01-12T10:00:00+02:00" }))).toBe(true);
    // an existing form needs only its id
    expect(passes((w) => (w.form = { mode: "existing", formId: "123456" }))).toBe(true);
  });
});

describe("the campaign", () => {
  it("is built paused, with the whole budget on the campaign, in agorot", () => {
    const p = campaignParams(wizard(), "ILS");
    expect(p).toMatchObject({ objective: "OUTCOME_LEADS", status: "PAUSED", buying_type: "AUCTION", daily_budget: 15050, bid_strategy: "LOWEST_COST_WITHOUT_CAP", special_ad_categories: [] });
    expect(p.special_ad_category_country).toBeUndefined();
    const housing = campaignParams(wizard((w) => (w.audience.special = "HOUSING")), "ILS");
    expect(housing).toMatchObject({ special_ad_categories: ["HOUSING"], special_ad_category_country: ["IL"] });
  });

  it("money: agorot for shekels, whole units where Meta counts them so", () => {
    expect(toMinor(120, "ILS")).toBe(12000);
    expect(toMinor(1500.4, "JPY")).toBe(1500);
    expect(fromMinor(12050, "ILS")).toBe(120.5);
    expect(spendToMinor("12.34", "ILS")).toBe(1234);
    expect(spendToMinor(undefined, "ILS")).toBe(0);
    expect(spendToMinor("not a number", "USD")).toBe(0);
  });
});

describe("the ad set", () => {
  it("optimizes for conversion leads with the CRM's dataset, for leads without it", () => {
    const q = adsetParams(wizard(), { campaignId: "c1", datasetId: "999000111" });
    expect(q).toMatchObject({ campaign_id: "c1", status: "ACTIVE", billing_event: "IMPRESSIONS", optimization_goal: "QUALITY_LEAD", destination_type: "ON_AD" });
    expect(q.promoted_object).toEqual({ page_id: "111222333", pixel_id: "999000111" });
    expect(q.start_time).toBeUndefined();
    const l = adsetParams(
      wizard((w) => (w.budget.goal = "LEAD_GENERATION")),
      { campaignId: "c1", datasetId: "999000111" },
    );
    expect(l.optimization_goal).toBe("LEAD_GENERATION");
    expect(l.promoted_object).toEqual({ page_id: "111222333" });
  });

  it("starts and ends when chosen", () => {
    const p = adsetParams(
      wizard((w) => Object.assign(w.budget, { start: "2027-01-10T09:00:00+02:00", end: "2027-02-10T09:00:00+02:00" })),
      { campaignId: "c1", datasetId: null },
    );
    expect(p.start_time).toBe("2027-01-10T07:00:00.000Z");
    expect(p.end_time).toBe("2027-02-10T07:00:00.000Z");
  });
});

describe("who sees the ads", () => {
  it("with Advantage+ audience, age is a suggestion and the minimum is at most 25", () => {
    const t = targetingSpec(wizard().audience);
    expect(t).toEqual({
      geo_locations: { cities: [{ key: "2456789", radius: 17, distance_unit: "kilometer" }] },
      age_min: 25,
      age_range: [30, 60],
      targeting_automation: { advantage_audience: 1 },
    });
  });

  it("without it, age and gender are hard limits", () => {
    const t = targetingSpec(
      wizard((w) => {
        w.audience.advantage = false;
        w.audience.gender = "women";
        w.audience.where = { kind: "country" };
      }).audience,
    );
    expect(t).toEqual({ geo_locations: { countries: ["IL"] }, age_min: 30, age_max: 60, genders: [2], targeting_automation: { advantage_audience: 0 } });
  });

  it("with a special ad category: everyone from 18, no gender, and a radius of at least 25 km", () => {
    const t = targetingSpec(
      wizard((w) => {
        w.audience.special = "HOUSING";
        w.audience.gender = "men";
      }).audience,
    );
    expect(t).toEqual({ geo_locations: { cities: [{ key: "2456789", radius: 25, distance_unit: "kilometer" }] }, age_min: 18, age_max: 65, targeting_automation: { advantage_audience: 0 } });
  });
});

describe("the lead form and the ads", () => {
  it("the form asks for name and phone, then what was chosen, in Hebrew", () => {
    const f = formParams(wizard().form as NewForm);
    expect(f.locale).toBe("HE_IL");
    expect(f.questions).toEqual([
      { type: "FULL_NAME", key: "full_name" },
      { type: "PHONE", key: "phone_number" },
      { type: "EMAIL", key: "email" },
      {
        type: "CUSTOM",
        key: "question_1",
        label: "כמה חדרים מחפשים?",
        options: [
          { key: "question_1_1", value: "4 חדרים" },
          { key: "question_1_2", value: "5 חדרים" },
        ],
      },
    ]);
    expect(f.privacy_policy).toEqual({ url: "https://crm.example.co.il/privacy", link_text: "מדיניות הפרטיות" });
    expect(f.context_card).toMatchObject({ title: "דירות ברעננה", style: "LIST_STYLE", content: ["מפרט עשיר", "קרוב לרכבת"] });
    expect(f.thank_you_page).toEqual({ title: "תודה!", body: "תודה!", button_type: "NONE" });
    expect(f.is_optimized_for_quality).toBe(true);
  });

  it("a picture ad opens the form, on Instagram too when the page has an account", () => {
    const w = wizard();
    const c = creativeParams(w.ads[0], { name: "מודעה 1", pageId: w.pageId, formId: "777", cta: w.cta, instagramId: "17840000000000001" });
    expect(c.object_story_spec).toEqual({
      page_id: "111222333",
      instagram_user_id: "17840000000000001",
      link_data: {
        image_hash: "abcdef0123456789abcdef0123456789",
        link: "https://fb.me/",
        message: "4 חדרים ברעננה",
        name: "מטרו רעננה",
        call_to_action: { type: "SIGN_UP", value: { lead_gen_form_id: "777" } },
      },
    });
  });

  it("a video ad has its picture and the form's button", () => {
    const w = wizard((x) => (x.ads[0] = { ...x.ads[0], media: { kind: "video", videoId: "555666", thumb: "https://scontent.example/t.jpg" }, description: "מ-2.9 מיליון" }));
    const c = creativeParams(w.ads[0], { name: "מודעה 1", pageId: w.pageId, formId: "777", cta: "LEARN_MORE", instagramId: null });
    expect(c.object_story_spec).toEqual({
      page_id: "111222333",
      video_data: {
        video_id: "555666",
        image_url: "https://scontent.example/t.jpg",
        message: "4 חדרים ברעננה",
        title: "מטרו רעננה",
        link_description: "מ-2.9 מיליון",
        call_to_action: { type: "LEARN_MORE", value: { link: "https://fb.me/", lead_gen_form_id: "777" } },
      },
    });
    expect(adParams({ name: "מודעה 1", adsetId: "a1", creativeId: "cr1" })).toEqual({ name: "מודעה 1", adset_id: "a1", creative: { creative_id: "cr1" }, status: "ACTIVE" });
  });

  it("leads in Meta's numbers: the form's leads, or the grouped count", () => {
    expect(
      leadsOf([
        { action_type: "link_click", value: "40" },
        { action_type: "lead", value: "3" },
      ]),
    ).toBe(3);
    expect(leadsOf([{ action_type: "onsite_conversion.lead_grouped", value: "2" }])).toBe(2);
    expect(leadsOf(undefined)).toBe(0);
  });
});

describe("the stages that go back to Meta", () => {
  it("each status is a stage; ״not relevant״ is junk when its reason says the lead was never real", () => {
    const junk = ["מספר שגוי", "ליד כפול"];
    expect(stageOf("new", null, junk)).toBeNull();
    expect(stageOf("process", null, junk)).toBe("process");
    expect(stageOf("resched", null, junk)).toBe("meet");
    expect(stageOf("held", null, junk)).toBe("held");
    expect(stageOf("won", null, junk)).toBe("won");
    expect(stageOf("lost", "מספר שגוי", junk)).toBe("junk");
    expect(stageOf("lost", "לא מעוניין", junk)).toBe("lost");
  });

  it("a stage brings the ones below it, but not what the client had reached before this lead", () => {
    expect(stagesFor("process")).toEqual(["process"]);
    expect(stagesFor("held")).toEqual(["process", "meet", "held"]);
    // a deal can skip the follow-up stage
    expect(stagesFor("won")).toEqual(["process", "meet", "held", "won"]);
    expect(stagesFor("follow")).toEqual(["process", "meet", "held", "follow"]);
    expect(stagesFor("held", "process")).toEqual(["meet", "held"]);
    expect(stagesFor("meet", "held")).toEqual([]);
    expect(stagesFor("lost", "won")).toEqual(["lost"]);
    expect(stagesFor("noans")).toEqual(["noans"]);
  });

  it("what Meta gets: the lead id as a number, hashed phone and email, and the CRM as the source", () => {
    expect(phoneHash("+972 50-123-4567")).toBe(sha("972501234567"));
    expect(phoneHash("123")).toBeNull();
    expect(emailHash("  Dana@Example.COM ")).toBe(sha("dana@example.com"));
    expect(emailHash("not an email")).toBeNull();

    const at = new Date("2026-12-08T10:00:00Z");
    const json = eventsJson([
      { metaLeadId: "1234567890123456789", eventName: "Meeting Scheduled", eventTime: at, phone: "+972501234567", email: null },
      { metaLeadId: "987", eventName: "Lead", eventTime: at, phone: null, email: "a@b.co" },
    ]);
    // longer than a JavaScript number holds: written as digits, not as a string and not rounded
    expect(json).toContain('"lead_id":1234567890123456789,');
    expect(json).toContain('"lead_id":987,');
    const [first, second] = JSON.parse(json);
    expect(first).toMatchObject({
      event_name: "Meeting Scheduled",
      event_time: at.getTime() / 1000,
      action_source: "system_generated",
      user_data: { ph: [sha("972501234567")] },
      custom_data: { event_source: "crm", lead_event_source: LEAD_EVENT_SOURCE },
    });
    expect(first.user_data.em).toBeUndefined();
    expect(second.user_data).toEqual({ lead_id: 987, em: [sha("a@b.co")] });
    expect(() => eventsJson([{ metaLeadId: "12a", eventName: "Lead", eventTime: at }])).toThrow();
  });
});
