// End-to-end check of the campaign screens in a real browser, against a stand-in for Facebook's Graph API.
//   1. npx tsx scripts/seed-demo.ts --yes                       (empty database only)
//   2. META_APP_ID=1234 META_APP_SECRET=... META_GRAPH_URL=http://localhost:4599 npm run dev > /tmp/dev.log 2>&1 &
//   3. DEVLOG=/tmp/dev.log ADMIN_PHONE=... ADMIN_PASS=... META_APP_ID=1234 npm run e2e:campaigns
// The stand-in answers on GRAPH_PORT (4599) for as long as this runs, and keeps every request, so the checks can
// look at exactly what was asked of Facebook: the lead form, the paused campaign, the ad set, the ads, publishing.
import fs from "node:fs";
import { createRequire } from "node:module";
import { PNG, startGraph } from "./graph-standin.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const BASE = process.env.BASE_URL || "http://localhost:3000";
const LOG = process.env.DEVLOG;
const ADMIN = [process.env.ADMIN_PHONE || "050-0000001", process.env.ADMIN_PASS || "test-pass-1234"];
const APP_ID = process.env.META_APP_ID || "1234";
const GRAPH_PORT = Number(process.env.GRAPH_PORT || 4599);
if (!LOG) throw new Error("Set DEVLOG to the dev server's log file");

const results = [];
const ok = (name, cond, info) => results.push(`${cond ? "PASS" : "FAIL"} ${name}${info !== undefined ? `  [${String(info).slice(0, 160)}]` : ""}`);
const lastCode = () => {
  const m = [...fs.readFileSync(LOG, "utf8").matchAll(/\[otp\] (?:login|reset) code for \S+ by \w+: (\d{6})/g)];
  return m.length ? m[m.length - 1][1] : null;
};
const toast = async (p) => {
  await p.waitForTimeout(900);
  return (await p.locator(".toast span").first().textContent().catch(() => "")) || "";
};
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function login(p, [phone, pass]) {
  await p.goto(`${BASE}/login`);
  await p.fill("input[name=username]", phone);
  await p.fill("input[name=password]", pass);
  await p.click("button[type=submit]");
  await Promise.race([p.waitForURL("**/dashboard", { timeout: 20000 }), p.waitForSelector('h1:has-text("לאן לשלוח"), h1:has-text("מקלידים")', { timeout: 20000 })]).catch(() => {});
  if (p.url().endsWith("/dashboard")) return;
  if (await p.locator('h1:has-text("לאן לשלוח")').count()) await p.click(".opt >> nth=0");
  await p.waitForSelector(".code-input");
  await p.waitForTimeout(400);
  await p.fill(".code-input", lastCode());
  await p.waitForURL("**/dashboard", { timeout: 20000 });
}

const { asked, camp, ids, RUN, close: closeGraph } = await startGraph(GRAPH_PORT, APP_ID);
const json = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

const browser = await chromium.launch();
const errors = [];
try {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Jerusalem", locale: "he-IL" })).newPage();
  p.on("pageerror", (e) => errors.push(e.message));
  await login(p, ADMIN);

  // ---- a connection left by an earlier run is taken away first (nothing changes on Facebook) ----
  await p.goto(`${BASE}/campaigns/settings`);
  if (await p.locator("table.cp-accounts").count()) {
    await p.click('.panel-head button:has-text("ניתוק")');
    await p.click('.drawer button:has-text("לנתק")');
    await p.waitForSelector('.cp-way button:has-text("חיבור")', { timeout: 15000 });
  }

  // ---- before anything is connected ----
  await p.goto(`${BASE}/campaigns`);
  ok("the menu has campaigns", (await p.locator('nav a[href="/campaigns"]').count()) > 0);
  ok("first, connect the ad account", (await p.locator(".cp-start h2").first().textContent()).includes("לחבר את חשבון המודעות"));
  await p.goto(`${BASE}/campaigns/new`);
  await p.waitForURL("**/campaigns/settings", { timeout: 15000 });
  ok("the wizard waits for a connection", p.url().endsWith("/campaigns/settings"));

  // ---- connecting with a system user's token ----
  await p.fill('.cp-way input[type="password"]', "short");
  await p.click('.cp-way button:has-text("חיבור")');
  ok("a token that isn't one is refused", ((await p.locator(".cp-way .form-error").textContent().catch(() => "")) || "").includes("להדביק"));
  await p.fill('.cp-way input[type="password"]', "EAAB" + "e2e".repeat(20));
  await p.click('.cp-way button:has-text("חיבור")');
  await p.waitForSelector("table.cp-accounts", { timeout: 20000 });
  ok("the ad account appears after connecting", (await p.locator("table.cp-accounts").textContent()).includes("מיתר - מודעות"));
  ok("the connection shows whose token it is", (await p.locator(".cp-kv").first().textContent()).includes("משתמש מערכת מיתר"));
  ok("debug_token is asked with the app's token", asked("GET", "debug_token").every((s) => s.params.access_token === `${APP_ID}|${process.env.META_APP_SECRET || "app-secret-e2e"}` || s.params.access_token?.startsWith(`${APP_ID}|`)));

  // ---- sending the stages: the CRM dataset, and a test event ----
  await p.fill('.cp-capi-form input[inputmode="numeric"]', "9900001");
  await p.check(".cp-capi-form .sw input", { force: true });
  await p.click('.cp-capi-form button:has-text("שמירה")');
  await p.waitForSelector('.cp-capi .panel-head .st-pill:has-text("פעילה")', { timeout: 15000 });
  ok("sending the stages is on", true);
  ok("the dataset's name is shown", (await p.locator(".cp-capi-form").textContent()).includes("מיתר CRM"));
  await p.fill('.cp-test input[placeholder="TEST12345"]', "TEST42");
  await p.click('.cp-test button:has-text("שליחת אירוע בדיקה")');
  const testToast = await toast(p);
  const testEvent = asked("POST", "9900001/events").at(-1);
  ok("a test event goes with the code", testEvent?.params.test_event_code === "TEST42", testToast);
  ok("the test event is a CRM event", json(testEvent?.params.data)?.[0]?.custom_data?.event_source === "crm");

  // ---- the wizard ----
  await p.goto(`${BASE}/campaigns/new`);
  await p.waitForSelector(".cp-wiz");
  await p.evaluate(() => sessionStorage.removeItem("cp-wizard"));
  await p.reload();
  await p.waitForSelector(".cp-wiz");
  ok("six steps", (await p.locator(".cp-wsteps li").count()) === 6);
  await p.click('.cp-wfoot button:has-text("המשך")');
  ok("a step can't be skipped", ((await p.locator(".cp-wpanel .form-error").textContent().catch(() => "")) || "").includes("צריך"));
  const selects = p.locator(".cp-fields select");
  const projectName = (await selects.nth(0).locator("option").nth(1).textContent()).trim();
  await selects.nth(0).selectOption({ index: 1 });
  await selects.nth(1).selectOption("7001");
  await p.waitForSelector(".cp-pageinfo", { timeout: 15000 });
  ok("the page's Instagram account is found", (await p.locator(".cp-pageinfo").textContent()).includes("@meitar.nadlan"));
  // an earlier run already connected the page for leads
  const pageConnected = (await p.locator(".cp-pageinfo").textContent()).includes("כבר נכנסים");
  ok("the campaign's name is suggested from the project", (await p.locator('.cp-fields input[maxlength="200"]').inputValue()).startsWith(projectName));
  await p.fill('.cp-fields input[maxlength="200"]', `${projectName} | בדיקה ${RUN}`);
  await p.click('.cp-wfoot button:has-text("המשך")');

  // the lead form: a new one, with a question of our own
  await p.waitForSelector('.cp-step h2:has-text("טופס לידים")');
  ok("an existing form can be chosen too", await p.locator('.cp-opt:has-text("טופס קיים")').isEnabled());
  await p.click('.cp-fields button:has-text("שאלה משלכם")');
  await p.fill('.cp-q input[maxlength="80"]', "כמה חדרים מחפשים?");
  await p.fill(".cp-q textarea", "4 חדרים\n5 חדרים");
  await p.check('.cp-fields .check:has-text("מייל") input');
  await p.click('.cp-wfoot button:has-text("המשך")');

  // who: Ra'anana and 10 km around it
  await p.waitForSelector('.cp-step h2:has-text("קהל")');
  await p.click('.cp-opt:has-text("ערים מסוימות")');
  await p.fill('.cp-cities input[placeholder="למשל: רעננה"]', "רענ");
  await p.waitForSelector('.cp-found button:has-text("רעננה")', { timeout: 15000 });
  await p.click('.cp-found button:has-text("רעננה")');
  ok("a city is chosen with a radius", (await p.locator(".cp-chosen li").count()) === 1);
  await p.click('.cp-wfoot button:has-text("המשך")');

  // the budget, and conversion leads (the stages are being sent, so it can be chosen)
  await p.waitForSelector('.cp-step h2:has-text("תקציב")');
  await p.fill(".cp-money input", "120");
  ok("a monthly estimate", ((await p.locator(".cp-money small").textContent()) || "").includes("בחודש"));
  ok("conversion leads can be chosen", await p.locator('.cp-opt:has-text("פגישות")').isEnabled());
  await p.click('.cp-opt:has-text("פגישות")');
  await p.click('.cp-wfoot button:has-text("המשך")');

  // the ad: a picture goes to the ad account's library first
  await p.waitForSelector('.cp-step h2:has-text("מודעות")');
  await p.click('.cp-wfoot button:has-text("המשך")');
  ok("an ad needs a picture", ((await p.locator(".cp-wpanel .form-error").textContent().catch(() => "")) || "").includes("תמונה"));
  await p.setInputFiles('.cp-upload input[type="file"]', { name: "pic.png", mimeType: "image/png", buffer: PNG });
  await p.waitForSelector('.cp-upload .btn:has-text("החלפת")', { timeout: 20000 });
  const upload = asked("POST", "act_101/adimages").at(-1);
  ok("the picture went to the ad account", !!upload?.params.multipart && upload.params.proof);
  await p.fill(".cp-ad-fields textarea", "דירות 4-5 חדרים ברעננה\nמ-2.9 מיליון");
  await p.fill('.cp-ad-fields input[maxlength="120"] >> nth=0', "מטרו רעננה");
  ok("the preview shows the ad", (await p.locator(".cp-preview").textContent()).includes("מטרו רעננה"));
  await p.click('.cp-wfoot button:has-text("המשך")');

  // the summary, and building it on Facebook
  await p.waitForSelector('.cp-step h2:has-text("סיכום")');
  ok("the summary says what will be built", (await p.locator(".cp-summary").textContent()).includes("רעננה (+17 ק״מ)"));
  await p.click('.cp-wfoot button:has-text("בניית הקמפיין")');
  await p.waitForURL(new RegExp(`/campaigns/${camp.id}`), { timeout: 60000 });
  await p.waitForSelector(".cp-ready", { timeout: 20000 });
  ok("the campaign waits to be published", (await p.locator(".cp-ready h2").textContent()).includes("מחכה לפרסום"));
  ok("the Instagram fallback is explained", (await p.locator(".cp-line").allTextContents()).some((t) => t.includes("אינסטגרם")));

  const form = asked("POST", "7001/leadgen_forms").at(-1)?.params ?? {};
  const qs = json(form.questions) ?? [];
  ok("the lead form: name, phone, email and the question", qs.map((q) => q.type).join(",") === "FULL_NAME,PHONE,EMAIL,CUSTOM", qs.map((q) => q.type));
  ok("the lead form is in Hebrew, with the privacy policy", form.locale === "HE_IL" && (json(form.privacy_policy)?.url ?? "").endsWith("/privacy"));
  ok("the form is made with the page's token", form.access_token === "PAGE-7001-TOKEN");
  const c = asked("POST", "act_101/campaigns").at(-1)?.params ?? {};
  ok("the campaign is built paused, for leads, ₪120 a day", c.status === "PAUSED" && c.objective === "OUTCOME_LEADS" && c.daily_budget === "12000", JSON.stringify(c).slice(0, 160));
  const s = asked("POST", "act_101/adsets").at(-1)?.params ?? {};
  ok("the ad set optimizes for conversion leads with the CRM dataset", s.optimization_goal === "QUALITY_LEAD" && json(s.promoted_object)?.pixel_id === "9900001" && json(s.promoted_object)?.page_id === "7001");
  ok("the ad set targets Ra'anana", json(s.targeting)?.geo_locations?.cities?.[0]?.key === "2459133");
  const creatives = asked("POST", "act_101/adcreatives");
  ok("the ad is made again without Instagram when Instagram is refused", creatives.length === 2 && !creatives[1].params.object_story_spec.includes("instagram_user_id"));
  ok("the ad opens the new form", json(creatives[1]?.params.object_story_spec)?.link_data?.call_to_action?.value?.lead_gen_form_id === ids.form);
  ok("the page is subscribed for its leads (once)", asked("POST", "7001/subscribed_apps").length === (pageConnected ? 0 : 1));

  // ---- publishing, the budget ----
  await p.click('.cp-ready button:has-text("פרסום")');
  await p.waitForSelector(".drawer");
  await p.click('.drawer button.primary:has-text("לפרסם")');
  const pub = await toast(p);
  ok("publishing switches the campaign on", camp.status === "ACTIVE", pub);
  await p.waitForTimeout(800);
  ok("published: no more waiting", (await p.locator(".cp-ready").count()) === 0);
  await p.click('.head-actions button:has-text("תקציב")');
  await p.waitForSelector(".drawer input");
  await p.fill(".drawer input", "150");
  await p.click('.drawer button[type="submit"]');
  await toast(p);
  ok("the budget changes on Facebook", camp.daily_budget === "15000", camp.daily_budget);

  // ---- the list, and the numbers from Facebook ----
  await p.goto(`${BASE}/campaigns`);
  await p.waitForSelector("table.cp-table");
  ok("the campaign is on the list", (await p.locator("table.cp-table").textContent()).includes(camp.name));
  await p.click('button:has-text("עדכון מפייסבוק")');
  await toast(p);
  await p.reload();
  await p.waitForSelector("table.cp-table");
  const row = p.locator(`table.cp-table tr:has-text("${camp.name}")`);
  ok("the spend comes from Facebook", (await row.textContent()).includes("123"), await row.textContent());
  await p.click(`table.cp-table a:has-text("${camp.name}")`);
  await p.waitForSelector(".cp-ads");
  ok("the ad shows with its picture", (await p.locator(".cp-ad img.cp-thumb").count()) === 1);

  // ---- on a phone ----
  const m = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Jerusalem", locale: "he-IL", storageState: await p.context().storageState() })).newPage();
  m.on("pageerror", (e) => errors.push("phone: " + e.message));
  for (const path of ["/campaigns", `/campaigns/${camp.id}`, "/campaigns/new", "/campaigns/settings"]) {
    await m.goto(`${BASE}${path}`);
    await m.waitForTimeout(1200);
    // the stages table too
    if (path.endsWith("/settings")) await m.click(".cp-capi summary");
    ok(`nothing sticks out sideways on a phone: ${path}`, (await overflow(m)) <= 1, await overflow(m));
  }
} catch (e) {
  ok("the run finished", false, e instanceof Error ? e.stack : e);
} finally {
  await browser.close();
  closeGraph();
}

ok("no errors in the browser", errors.length === 0, errors.join(" | "));
console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
