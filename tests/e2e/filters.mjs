// Every filter in the platform, checked in a real browser against the database: each choice a person can
// make, the rows it shows and the counts next to it. Run it like run.mjs, with the server's database as well:
//   DATABASE_URL=<the server's database> DEVLOG=/tmp/dev.log ADMIN_PHONE=... ADMIN_PASS=... npm run e2e:filters
// It adds a few rows the demo data lacks (a closed project, a former employee, sources from Fireberry,
// an imported meeting), all with "fx-" ids, and leaves them in place for the next run.
import fs from "node:fs";
import { createRequire } from "node:module";

// the server counts days in Israel time, and so does this check
process.env.TZ = "Asia/Jerusalem";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { Client } = require("pg");
const BASE = process.env.BASE_URL || "http://localhost:3000";
const LOG = process.env.DEVLOG;
const ADMIN = [process.env.ADMIN_PHONE || "050-0000001", process.env.ADMIN_PASS || "test-pass-1234"];
const AGENT = [process.env.AGENT_PHONE || "050-0000011", process.env.AGENT_PASS || "demo-pass-1234"];
if (!LOG || !process.env.DATABASE_URL) throw new Error("Set DEVLOG (the server's log) and DATABASE_URL (the server's database)");

const results = [];
const ok = (name, cond, info) => results.push(`${cond ? "PASS" : "FAIL"} ${name}${info !== undefined ? `  [${String(info).slice(0, 160)}]` : ""}`);
const same = (name, shown, expected) => ok(name, shown === expected, `shown ${shown}, expected ${expected}`);
const lastCode = () => {
  const m = [...fs.readFileSync(LOG, "utf8").matchAll(/\[otp\] (?:login|reset) code for \S+ by \w+: (\d{6})/g)];
  return m.length ? m[m.length - 1][1] : null;
};

// ---- the database: what each filter should show ----
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const count = async (from, params = []) => Number((await rows(`SELECT count(*)::int AS n FROM ${from}`, params))[0].n);
// the columns hold UTC times without a zone
const ts = (d) => d.toISOString();
const sod = (d) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};
const addDays = (d, n) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const weekStart = (d) => addDays(sod(d), -sod(d).getDay());
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const isWorkday = (d) => d.getDay() !== 5 && d.getDay() !== 6;
const nextWorkday = (now) => {
  let x = addDays(sod(now), 1);
  while (!isWorkday(x)) x = addDays(x, 1);
  return x;
};

async function fixtures() {
  const agentRole = (await rows(`SELECT id FROM "Role" WHERE key = 'agent'`))[0].id;
  const utcNow = `(now() AT TIME ZONE 'UTC')`;
  await db.query(`INSERT INTO "Project" (id, name, "fullName", place, active, "sortOrder") VALUES ('fx-proj-closed', 'פרויקט שנסגר', 'פרויקט שנסגר (בדיקה)', '', false, 99) ON CONFLICT DO NOTHING`);
  await db.query(
    `INSERT INTO "user" (id, name, email, "createdAt", "updatedAt", "roleId", active, "phoneNumber") VALUES ('fx-user-gone', 'עובדת לשעבר', 'fx-gone@example.invalid', ${utcNow}, ${utcNow}, $1, false, '+972500000099') ON CONFLICT DO NOTHING`,
    [agentRole],
  );
  const open = (await rows(`SELECT id FROM "Project" WHERE active ORDER BY "sortOrder" LIMIT 1`))[0].id;
  const leads = [
    ["fx-lead-1", "לקוח מפיירברי אחד", "+972509990001", "פייסבוק - אתונה", "fx-proj-closed", "fx-user-gone", "process", null, 3],
    ["fx-lead-2", "לקוח מפיירברי שניים", "+972509990002", "פייסבוק - אתונה", null, null, "new", null, 2],
    ["fx-lead-3", "לקוח מפיירברי שלושה", "+972509990003", "צביקה- מטרו 190", open, "fx-user-gone", "lost", "הכחשת פנייה", 1],
  ];
  for (const [id, name, phone, source, projectId, ownerId, status, lostReason, ago] of leads)
    await db.query(
      `INSERT INTO "Lead" (id, name, phone, source, "projectId", "ownerId", status, "lostReason", "createdAt", "updatedAt", "lastActivityAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${utcNow} - make_interval(days => $9), ${utcNow}, ${utcNow}) ON CONFLICT DO NOTHING`,
      [id, name, phone, source, projectId, ownerId, status, lostReason, ago],
    );
  // this week: a meeting imported from Fireberry (its rep has no user here, its project closed since),
  // and one that is waiting to be booked again
  const monday = addDays(weekStart(new Date()), 1);
  const orna = (await rows(`SELECT id FROM "user" WHERE "phoneNumber" = '+972500000011'`))[0]?.id ?? null;
  const meetings = [
    ["fx-meet-1", "לקוח מיובא", "אתונה", "נציג מפיירברי", "fx-proj-closed", new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 11, 0), "set", null],
    ["fx-meet-2", "לקוח לתיאום מחדש", null, null, open, new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 13, 0), "resched", orna],
  ];
  for (const [id, client, subject, rep, projectId, at, status, setById] of meetings)
    await db.query(
      `INSERT INTO "Meeting" (id, "clientName", subject, "repName", "projectId", "startAt", place, status, "setById", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 'משרד, פתח תקווה', $7, $8, ${utcNow}, ${utcNow}) ON CONFLICT DO NOTHING`,
      [id, client, subject, rep, projectId, ts(at), status, setById],
    );
}

// ---- the browser ----
async function login(p, [phone, pass]) {
  await p.goto(`${BASE}/login`);
  await p.fill("input[name=username]", phone);
  await p.fill("input[name=password]", pass);
  await p.click("button[type=submit]");
  await Promise.race([p.waitForURL("**/dashboard", { timeout: 15000 }), p.waitForSelector('h1:has-text("לאן לשלוח"), h1:has-text("מקלידים")', { timeout: 15000 })]).catch(() => {});
  if (p.url().endsWith("/dashboard")) return;
  if (await p.locator('h1:has-text("לאן לשלוח")').count()) await p.click(".opt >> nth=0");
  await p.waitForSelector(".code-input");
  await p.waitForTimeout(400);
  await p.fill(".code-input", lastCode());
  await p.waitForURL("**/dashboard", { timeout: 20000 });
}
const settle = async (p) => {
  await p.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(150);
};
/** A saved view's kept filters. */
const cleanRow = (r) => (r?.params && typeof r.params === "object" ? r.params : {});
const param = (p, name) => new URL(p.url()).searchParams.get(name) ?? "";
/**
 * A filter by the name it shows ("פרויקט", "מקור הגעה"...): a list with one choice (a select), or one that takes
 * several (MultiPick: chips, and a list with check boxes that opens).
 */
const sel = (p, label) => p.locator(`label:has(> span:text-is("${label}")) select, .fmulti:has(> span:text-is("${label}"))`).first();
const isMulti = (s) => s.evaluate((el) => el.classList.contains("fmulti"));
/** The clients list keeps its filters in a box that opens with "סינון". */
async function openFilters(p, s) {
  if (!(await s.isVisible()) && (await p.locator("details.fbox:not([open]) > summary").count())) await p.click("details.fbox > summary");
}
/** Its choices, as { value, label }; "" is "all". */
async function options(s) {
  if (!(await isMulti(s))) return s.evaluate((el) => [...el.options].map((o) => ({ value: o.value, label: o.textContent.trim() })));
  const p = s.page();
  await openFilters(p, s);
  await s.locator(".fmulti-btn").click();
  const out = await s.locator(".fmulti-list input[type=checkbox]").evaluateAll((els) => els.map((e) => ({ value: e.value, label: e.parentElement.textContent.trim() })));
  await p.keyboard.press("Escape");
  return [{ value: "", label: "הכול" }, ...out];
}
/** What is chosen now ("a,b" for several). */
const valueOf = async (s) => ((await isMulti(s)) ? s.locator("input[type=hidden]").inputValue() : s.inputValue());
/** Pick one option the way a person does (or "" for all), and wait for the screen to follow. */
async function choose(p, s, value, name) {
  await openFilters(p, s);
  if (await isMulti(s)) {
    await s.locator(".fmulti-btn").click();
    const pop = s.locator(".fmulti-pop");
    if (await pop.locator("footer button.link:not([disabled])").count()) await pop.locator("footer button.link").click();
    if (value) await pop.locator(`input[type=checkbox][value="${value}"]`).check();
    await pop.locator("footer .btn").click();
  } else await s.selectOption(value);
  await p.waitForURL((u) => (u.searchParams.get(name) ?? "") === value, { timeout: 15000 }).catch(() => {});
  await settle(p);
}
const num = async (loc) => Number(((await loc.first().textContent({ timeout: 5000 }).catch(() => "")) || "").replace(/[^\d]/g, "") || NaN);

const browser = await chromium.launch();
const errors = [];
const desk = { viewport: { width: 1400, height: 900 }, timezoneId: "Asia/Jerusalem", locale: "he-IL" };
try {
  await fixtures();
  const adminId = (await rows(`SELECT id FROM "user" WHERE "phoneNumber" = $1`, ["+972" + ADMIN[0].replace(/\D/g, "").slice(1)]))[0].id;
  const agentId = (await rows(`SELECT id FROM "user" WHERE "phoneNumber" = $1`, ["+972" + AGENT[0].replace(/\D/g, "").slice(1)]))[0].id;
  const a = await (await browser.newContext(desk)).newPage();
  a.on("pageerror", (e) => errors.push("admin: " + e.message));
  await login(a, ADMIN);

  // =============================================================== clients, as a manager
  const total = (p) => num(p.locator("h1 .count-lg"));
  const L = (where = "true", params = []) => count(`"Lead" WHERE ${where}`, params);
  // the built-in views, as SQL on the same day (an agent sees each one on the clients they manage)
  const OPEN_LEAD = `status IN ('new','process','noans','meet','resched','held','follow')`;
  const d0 = sod(new Date());
  const d1 = addDays(d0, 1);
  const BUILT_IN = {
    today: [`(status = 'new' OR (status IN ('process','noans','resched','held','follow') AND ("nextAt" < $1 OR "nextAt" IS NULL)))`, [ts(d1)]],
    missed: [`${OPEN_LEAD} AND attempts >= 1`, []],
    untouched: [`status = 'new' AND attempts = 0 AND NOT EXISTS (SELECT 1 FROM "Activity" x WHERE x."leadId" = "Lead".id AND x.kind IN ('call','miss'))`, []],
    late: [`${OPEN_LEAD} AND "nextAt" < $1`, [ts(d0)]],
    calltoday: [`${OPEN_LEAD} AND "nextAt" >= $1 AND "nextAt" < $2`, [ts(d0), ts(d1)]],
    calltomorrow: [`${OPEN_LEAD} AND "nextAt" >= $1 AND "nextAt" < $2`, [ts(d1), ts(addDays(d1, 1))]],
    meet: [`EXISTS (SELECT 1 FROM "Meeting" m WHERE m."leadId" = "Lead".id AND m.status = 'set' AND m."startAt" >= now())`, []],
    follow: [`status IN ('held', 'follow')`, []],
    resched: [`status = 'resched'`, []],
    won: [`status = 'won'`, []],
    lost: [`status = 'lost'`, []],
  };
  const VIEWS = { all: ["true", []], unassigned: [`"ownerId" IS NULL`, []], ...BUILT_IN, mine: [`"ownerId" = $1`, [adminId]] };
  const viewLink = (p, key) => p.locator(`.vpanel a.vitem[href="/leads?view=${key}"]`).first();
  await a.goto(`${BASE}/leads`);
  ok("clients: the views panel is on the side", await a.waitForSelector(".vpanel", { state: "visible", timeout: 8000 }).then(() => true).catch(() => false));
  for (const [key, [where, params]] of Object.entries(VIEWS)) {
    const tab = viewLink(a, key);
    if (!(await tab.count())) {
      ok(`clients: the "${key}" view is there`, false);
      continue;
    }
    const badge = await num(tab.locator("b"));
    await tab.click();
    await a.waitForURL((u) => u.searchParams.get("view") === key).catch(() => {});
    await settle(a);
    const want = await L(where, params);
    same(`clients: the "${key}" view lists its clients`, await total(a), want);
    same(`clients: the "${key}" view counts its clients`, badge, want);
    ok(`clients: the "${key}" view is marked as open`, (await viewLink(a, key).getAttribute("aria-current")) === "page");
  }
  // old addresses keep working
  await a.goto(`${BASE}/leads?view=noans`);
  same('clients: an old link to "noans" opens the missed calls', await total(a), await L(...VIEWS.missed));
  await a.goto(`${BASE}/leads?view=new`);
  same('clients: an old link to "new" opens the untouched ones', await total(a), await L(...VIEWS.untouched));

  await a.goto(`${BASE}/leads?view=all`);
  const all = await L();
  // project
  const projOpts = await options(sel(a, "פרויקט"));
  const withLeads = await rows(`SELECT DISTINCT p.id, p.name FROM "Lead" l JOIN "Project" p ON p.id = l."projectId"`);
  const missingProj = withLeads.filter((x) => !projOpts.some((o) => o.value === x.id)).map((x) => x.name);
  ok("clients: every project that has clients can be chosen, closed ones too", !missingProj.length, missingProj.join(", "));
  // "בלי פרויקט" has its own check below
  for (const o of projOpts.filter((o) => o.value && o.value !== "none")) {
    await choose(a, sel(a, "פרויקט"), o.value, "project");
    const want = await L(`"projectId" = $1`, [o.value]);
    same(`clients: project "${o.label}"`, await total(a), want);
    const shown = await a.locator("table.leads tbody td.c-proj").allTextContents();
    const name = withLeads.find((x) => x.id === o.value)?.name ?? o.label;
    ok(`clients: project "${o.label}" shows only its clients`, shown.every((t) => t.trim() === name), shown.find((t) => t.trim() !== name));
    ok(`clients: project "${o.label}" stays chosen`, (await valueOf(sel(a, "פרויקט"))) === o.value);
  }
  await choose(a, sel(a, "פרויקט"), "", "project");
  same("clients: back to all projects", await total(a), all);
  // source
  const srcOpts = await options(sel(a, "מקור הגעה"));
  const sources = (await rows(`SELECT DISTINCT source FROM "Lead"`)).map((r) => r.source);
  const missingSrc = sources.filter((s) => !srcOpts.some((o) => o.value === s));
  ok("clients: every source that clients came from can be chosen", !missingSrc.length, missingSrc.join(", "));
  for (const o of srcOpts.filter((o) => o.value)) {
    await choose(a, sel(a, "מקור הגעה"), o.value, "source");
    same(`clients: source "${o.value}"`, await total(a), await L(`source = $1`, [o.value]));
    const shown = await a.locator("table.leads tbody td.c-src").allTextContents();
    ok(`clients: source "${o.value}" shows only its clients`, shown.every((t) => t.trim() === o.value), shown.find((t) => t.trim() !== o.value));
  }
  await choose(a, sel(a, "מקור הגעה"), "", "source");
  // status
  for (const o of (await options(sel(a, "סטטוס"))).filter((o) => o.value)) {
    await choose(a, sel(a, "סטטוס"), o.value, "status");
    same(`clients: status "${o.label}"`, await total(a), await L(`status = $1`, [o.value]));
  }
  await choose(a, sel(a, "סטטוס"), "", "status");
  // client manager
  const ownerOpts = await options(sel(a, "מנהל לקוח"));
  const owners = await rows(`SELECT DISTINCT u.id, u.name FROM "Lead" l JOIN "user" u ON u.id = l."ownerId"`);
  const missingOwner = owners.filter((x) => !ownerOpts.some((o) => o.value === x.id)).map((x) => x.name);
  ok("clients: everyone who has clients can be chosen, former employees too", !missingOwner.length, missingOwner.join(", "));
  for (const o of ownerOpts.filter((o) => o.value)) {
    await choose(a, sel(a, "מנהל לקוח"), o.value, "owner");
    same(`clients: client manager "${o.label}"`, await total(a), o.value === "none" ? await L(`"ownerId" IS NULL`) : await L(`"ownerId" = $1`, [o.value]));
  }
  await choose(a, sel(a, "מנהל לקוח"), "", "owner");
  // two filters together, on a view; then a built-in view starts again without them
  const big = (await rows(`SELECT "projectId" AS id FROM "Lead" WHERE "projectId" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`))[0].id;
  await a.goto(`${BASE}/leads?view=unassigned`);
  await choose(a, sel(a, "פרויקט"), big, "project");
  await choose(a, sel(a, "סטטוס"), "new", "status");
  ok("clients: a filter keeps the view", param(a, "view") === "unassigned");
  same("clients: view, project and status together", await total(a), await L(`"projectId" = $1 AND status = 'new' AND "ownerId" IS NULL`, [big]));
  ok("clients: the export follows the filters", /project=.*status=new/.test((await a.locator('a:has-text("ייצוא לאקסל")').getAttribute("href")) ?? ""));
  await viewLink(a, "all").click();
  await a.waitForURL((u) => u.searchParams.get("view") === "all").catch(() => {});
  await settle(a);
  ok("clients: a built-in view starts without the filters", !param(a, "project") && !param(a, "status"));
  same("clients: back to every client", await total(a), await L());
  await choose(a, sel(a, "פרויקט"), big, "project");
  await choose(a, sel(a, "סטטוס"), "new", "status");
  same("clients: project and status together", await total(a), await L(`"projectId" = $1 AND status = 'new'`, [big]));
  // the days they came in (the links from the performance screen)
  const from = addDays(sod(new Date()), -6);
  const to = sod(new Date());
  await a.goto(`${BASE}/leads?view=all&from=${iso(from)}&to=${iso(to)}`);
  same("clients: the days they came in", await total(a), await L(`"createdAt" >= $1 AND "createdAt" < $2`, [ts(from), ts(addDays(to, 1))]));
  await choose(a, sel(a, "סטטוס"), "new", "status");
  ok("clients: a filter keeps the days", param(a, "from") === iso(from) && param(a, "to") === iso(to));
  same("clients: the days and a status together", await total(a), await L(`"createdAt" >= $1 AND "createdAt" < $2 AND status = 'new'`, [ts(from), ts(addDays(to, 1))]));
  await a.click(".toolbar a.filter.on:has-text('נכנסו')");
  await a.waitForURL((u) => !u.searchParams.get("from")).catch(() => {});
  await settle(a);
  same("clients: removing the days", await total(a), await L(`status = 'new'`));
  // search: by name and by phone, across every client
  const someone = (await rows(`SELECT name, phone FROM "Lead" WHERE id NOT LIKE 'fx-%' ORDER BY "createdAt" LIMIT 1`))[0];
  const word = someone.name.split(/\s+/).pop();
  await a.fill('input[aria-label="חיפוש לקוחות"]', word);
  await a.press('input[aria-label="חיפוש לקוחות"]', "Enter");
  await a.waitForURL((u) => u.searchParams.get("q") === word).catch(() => {});
  await settle(a);
  same(`clients: search "${word}"`, await total(a), await L(`(name ILIKE $1 OR email ILIKE $1)`, [`%${word}%`]));
  const local = "0" + someone.phone.slice(4);
  const typed = `${local.slice(0, 3)}-${local.slice(3)}`;
  await a.fill('input[aria-label="חיפוש לקוחות"]', typed);
  await a.press('input[aria-label="חיפוש לקוחות"]', "Enter");
  await a.waitForURL((u) => u.searchParams.get("q") === typed).catch(() => {});
  await settle(a);
  same(`clients: search by phone ${typed}`, await total(a), await L(`phone LIKE $1`, [`%${local.slice(1)}%`]));
  // more rows
  await a.goto(`${BASE}/leads?view=all`);
  await a.click('.more-row a:has-text("הצגת עוד")');
  await a.waitForURL((u) => u.searchParams.get("limit") === "100").catch(() => {});
  await settle(a);
  same("clients: showing more", await a.locator("table.leads tbody tr").count(), Math.min(100, all));

  // =============================================================== clients, as an agent
  const g = await (await browser.newContext(desk)).newPage();
  g.on("pageerror", (e) => errors.push("agent: " + e.message));
  await login(g, AGENT);
  // every built-in view, on the clients this agent manages
  const mineOnly = ([where, params]) => [`"ownerId" = $${params.length + 1} AND ${where}`, [...params, agentId]];
  await g.goto(`${BASE}/leads`);
  same("agent clients: opens on their own clients", await total(g), await L(`"ownerId" = $1`, [agentId]));
  ok("agent clients: no view of every client or of the unassigned", !(await viewLink(g, "all").count()) && !(await viewLink(g, "unassigned").count()));
  for (const [key, view] of Object.entries({ ...BUILT_IN, mine: ["true", []] })) {
    const tab = viewLink(g, key);
    if (!(await tab.count())) {
      ok(`agent clients: the "${key}" view is there`, false);
      continue;
    }
    const badge = await num(tab.locator("b"));
    await tab.click();
    await g.waitForURL((u) => u.searchParams.get("view") === key).catch(() => {});
    await settle(g);
    const want = await L(...mineOnly(view));
    same(`agent clients: the "${key}" view`, await total(g), want);
    same(`agent clients: the "${key}" view counts their clients`, badge, want);
  }
  await viewLink(g, "mine").click();
  await settle(g);
  ok("agent clients: no filter by client manager", (await sel(g, "מנהל לקוח").count()) === 0);
  await choose(g, sel(g, "סטטוס"), "process", "status");
  same(`agent clients: "mine" with a status`, await total(g), await L(`"ownerId" = $1 AND status = 'process'`, [agentId]));
  ok("agent clients: the filters stay open after a choice", await sel(g, "סטטוס").isVisible());
  const agentProj = (await options(sel(g, "פרויקט"))).filter((o) => o.value)[0];
  await choose(g, sel(g, "פרויקט"), agentProj.value, "project");
  same(`agent clients: "mine" with a status and a project`, await total(g), await L(`"ownerId" = $1 AND status = 'process' AND "projectId" = $2`, [agentId, agentProj.value]));

  // an agent's filter shows only the clients they manage, also from an old link to "כל הלקוחות"
  await g.goto(`${BASE}/leads?view=all&status=new`);
  same(`agent clients: a filter on "all" shows their own`, await total(g), await L(`"ownerId" = $1 AND status = 'new'`, [agentId]));

  // =============================================================== saved views
  await db.query(`DELETE FROM "SavedView" WHERE name LIKE 'בדיקה:%'`);
  const repName = (await rows(`SELECT name FROM "user" WHERE id = $1`, [agentId]))[0].name;
  const drawer = (p) => p.locator("aside.drawer");
  /** "שמירה כתצוגה" from the filter box, the way a person does it. */
  async function saveAs(p, name, share, forName) {
    if (await p.locator("details.fbox:not([open]) > summary").count()) await p.click("details.fbox > summary");
    await p.click('.fgrid-foot button:has-text("שמירה כתצוגה")');
    await drawer(p).locator('input[placeholder^="למשל"]').fill(name);
    if (share) await drawer(p).locator(`label.check:has-text("${share}") input`).check();
    if (forName) await drawer(p).locator(".vshare select").selectOption({ label: forName });
    await drawer(p).locator('button[type=submit]:has-text("שמירה")').click();
    await p.waitForURL((u) => !!u.searchParams.get("sv"), { timeout: 15000 }).catch(() => {});
    await settle(p);
    return param(p, "sv");
  }
  const savedLink = (p, id) => p.locator(`.vpanel a.vitem[href^="/leads?sv=${id}"]`).first();
  const viewRow = async (id) => (await rows(`SELECT * FROM "SavedView" WHERE id = $1`, [id]))[0];

  // a manager saves what is on screen, for themselves
  await a.goto(`${BASE}/leads?view=all&project=${big}&status=new`);
  const mineId = await saveAs(a, "בדיקה: חדשים בפרויקט הגדול");
  ok("views: saving opens the new view", !!mineId && (await viewRow(mineId))?.shareWith === "me");
  same("views: the saved view lists its clients", await total(a), await L(`"projectId" = $1 AND status = 'new'`, [big]));
  ok("views: it is under \"התצוגות שלי\"", (await a.locator('.vpanel .vsec:has(h3:text-is("התצוגות שלי")) a.vitem:has-text("בדיקה: חדשים בפרויקט הגדול")').count()) === 1);
  same("views: the panel counts it", await num(savedLink(a, mineId).locator("b")), await L(`"projectId" = $1 AND status = 'new'`, [big]));
  ok("views: it is marked as open", (await savedLink(a, mineId).getAttribute("aria-current")) === "page");
  ok("views: it is in the side menu under clients", (await a.locator('.nav .nav-sub a:has-text("בדיקה: חדשים בפרויקט הגדול")').count()) === 1);
  ok("views: nothing to update yet", !(await a.locator('.svbar button:has-text("עדכון התצוגה")').count()));
  // change a filter on it, then update it
  await choose(a, sel(a, "סטטוס"), "process", "status");
  ok("views: a filter keeps the view open", param(a, "sv") === mineId);
  await a.click('.svbar button:has-text("עדכון התצוגה")');
  await a.waitForURL((u) => u.searchParams.get("status") === "process" && u.searchParams.get("sv") === mineId).catch(() => {});
  await settle(a);
  ok("views: updating keeps what is on screen", cleanRow(await viewRow(mineId)).status === "process");
  ok("views: after updating, nothing to update", !(await a.locator('.svbar button:has-text("עדכון התצוגה")').count()));
  // rename
  await a.click('.svbar button:has-text("שינוי שם")');
  await drawer(a).locator("input").fill("בדיקה: בטיפול בפרויקט הגדול");
  await drawer(a).locator('button[type=submit]').click();
  await settle(a);
  await a.reload();
  await settle(a);
  ok("views: renaming", (await savedLink(a, mineId).textContent())?.includes("בדיקה: בטיפול בפרויקט הגדול"));

  // a manager makes a view for one agent, and one for the whole team
  await a.goto(`${BASE}/leads?view=all&status=process`);
  const forAgentId = await saveAs(a, "בדיקה: בטיפול של הנציג", "נציג אחד", repName);
  const forAgent = await viewRow(forAgentId);
  ok("views: made for one agent", forAgent?.shareWith === "user" && forAgent?.forUserId === agentId && cleanRow(forAgent).owner === agentId);
  same("views: a manager sees it on that agent's clients", await total(a), await L(`"ownerId" = $1 AND status = 'process'`, [agentId]));
  ok("views: a manager finds it in the agent's folder", (await a.locator(`.vpanel details.vfolder:has(summary:has-text("${repName}")) a.vitem:has-text("בדיקה: בטיפול של הנציג")`).count()) === 1);
  await a.goto(`${BASE}/leads?view=all&status=lost`);
  const teamId = await saveAs(a, "בדיקה: לא רלוונטיים של הצוות", "כל הצוות");
  ok("views: shared with the team", (await viewRow(teamId))?.shareWith === "team");
  same("views: the team view, for a manager", await total(a), await L(`status = 'lost'`));

  // the agent sees what was made for them and for the team, on their own clients, and cannot change them
  await g.goto(`${BASE}/leads`);
  await settle(g);
  ok("views: the agent has the view made for them", (await g.locator('.vpanel .vsec:has(h3:text-is("התצוגות שלי")) a.vitem:has-text("בדיקה: בטיפול של הנציג")').count()) === 1);
  ok("views: the agent has the team view", (await g.locator('.vpanel .vsec:has(h3:text-is("של הצוות")) a.vitem:has-text("בדיקה: לא רלוונטיים של הצוות")').count()) === 1);
  ok("views: the agent does not see the manager's own view", !(await savedLink(g, mineId).count()));
  ok("views: the agent has no folders of other people", !(await g.locator(".vpanel details.vfolder").count()));
  same("views: the agent's count of the view made for them", await num(savedLink(g, forAgentId).locator("b")), await L(`"ownerId" = $1 AND status = 'process'`, [agentId]));
  await savedLink(g, forAgentId).click();
  await g.waitForURL((u) => u.searchParams.get("sv") === forAgentId).catch(() => {});
  await settle(g);
  same("views: the agent opens the view made for them", await total(g), await L(`"ownerId" = $1 AND status = 'process'`, [agentId]));
  ok("views: the agent cannot change a manager's view", !(await g.locator('.svbar button:has-text("מחיקה"), .svbar button:has-text("שינוי שם")').count()));
  await savedLink(g, teamId).click();
  await g.waitForURL((u) => u.searchParams.get("sv") === teamId).catch(() => {});
  await settle(g);
  same("views: the team view, on the agent's own clients", await total(g), await L(`"ownerId" = $1 AND status = 'lost'`, [agentId]));
  await g.goto(`${BASE}/leads?sv=${mineId}`);
  ok("views: another person's private view does not open", !(await g.locator(".svbar").count()));

  // the agent makes their own view, on "הלקוחות שלי"
  await g.goto(`${BASE}/leads?view=mine&status=new`);
  if (await g.locator("details.fbox:not([open]) > summary").count()) await g.click("details.fbox > summary");
  await g.click('.fgrid-foot button:has-text("שמירה כתצוגה")');
  ok("views: an agent saves only for themselves", !(await drawer(g).locator(".vshare").count()));
  await g.click("aside.drawer .ib[aria-label='סגירה']");
  const agentViewId = await saveAs(g, "בדיקה: החדשים שלי");
  const agentView = await viewRow(agentViewId);
  ok("views: the agent's view is kept on them", agentView?.createdById === agentId && agentView?.shareWith === "me" && cleanRow(agentView).owner === agentId);
  same("views: the agent's view lists their clients", await total(g), await L(`"ownerId" = $1 AND status = 'new'`, [agentId]));
  ok("views: the agent can change their own view", (await g.locator('.svbar button:has-text("מחיקה")').count()) === 1);
  ok("views: nothing to update on the agent's new view", !(await g.locator('.svbar button:has-text("עדכון התצוגה")').count()));
  ok("views: the agent's view is in their side menu", (await g.locator('.nav .nav-sub a:has-text("בדיקה: החדשים שלי")').count()) === 1);

  // the manager sees the agent's view in the agent's folder, on the agent's clients
  await a.goto(`${BASE}/leads`);
  const inFolder = a.locator(`.vpanel details.vfolder:has(summary:has-text("${repName}")) a.vitem:has-text("בדיקה: החדשים שלי")`);
  ok("views: a manager finds an agent's own view in the agent's folder", (await inFolder.count()) === 1);
  same("views: a manager counts it on the agent's clients", await num(inFolder.locator("b")), await L(`"ownerId" = $1 AND status = 'new'`, [agentId]));
  await a.locator(`.vpanel details.vfolder:has(summary:has-text("${repName}")) > summary`).click();
  await inFolder.click();
  await a.waitForURL((u) => u.searchParams.get("sv") === agentViewId).catch(() => {});
  await settle(a);
  same("views: a manager opens an agent's view", await total(a), await L(`"ownerId" = $1 AND status = 'new'`, [agentId]));
  ok("views: an agent's view opened by a manager has nothing to update", !(await a.locator('.svbar button:has-text("עדכון התצוגה")').count()));

  // deleting
  await g.goto(`${BASE}/leads?sv=${agentViewId}`);
  await g.click('.svbar button:has-text("מחיקה")');
  await drawer(g).locator('button:has-text("כן, למחוק")').click();
  await g.waitForURL((u) => !u.searchParams.get("sv")).catch(() => {});
  await settle(g);
  ok("views: an agent deletes their own view", !(await viewRow(agentViewId)));
  for (const id of [mineId, forAgentId, teamId]) {
    await a.goto(`${BASE}/leads?sv=${id}`);
    await a.click('.svbar button:has-text("מחיקה")');
    await drawer(a).locator('button:has-text("כן, למחוק")').click();
    await a.waitForURL((u) => !u.searchParams.get("sv")).catch(() => {});
    await settle(a);
  }
  same("views: a manager deletes views", await count(`"SavedView" WHERE name LIKE 'בדיקה:%'`), 0);

  // =============================================================== clients: the other filters, as a manager
  const today0 = sod(new Date());
  const OTHER = [
    ["when=d7", `"createdAt" >= $1`, [ts(addDays(today0, -6))]],
    ["when=today", `"createdAt" >= $1 AND "createdAt" < $2`, [ts(today0), ts(addDays(today0, 1))]],
    ["next=late", `status IN ('new','process','noans','meet','resched','held','follow') AND "nextAt" < $1`, [ts(today0)]],
    ["next=none", `status IN ('new','process','noans','meet','resched','held','follow') AND "nextAt" IS NULL`, []],
    ["tries=3", `attempts >= 3`, []],
    ["meeting=upcoming", `EXISTS (SELECT 1 FROM "Meeting" m WHERE m."leadId" = "Lead".id AND m.status = 'set' AND m."startAt" >= $1)`, [ts(new Date())]],
    ["meeting=none", `NOT EXISTS (SELECT 1 FROM "Meeting" m WHERE m."leadId" = "Lead".id)`, []],
    ["consent=yes", `consent`, []],
    ["email=yes", `email IS NOT NULL`, []],
    ["project=none", `"projectId" IS NULL`, []],
  ];
  for (const [q, where, params] of OTHER) {
    await a.goto(`${BASE}/leads?view=all&${q}`);
    same(`clients: ${q}`, await total(a), await L(where, params));
  }
  const reason = (await rows(`SELECT "lostReason" AS r FROM "Lead" WHERE status = 'lost' AND "lostReason" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`))[0]?.r;
  if (reason) {
    await a.goto(`${BASE}/leads?view=all`);
    await choose(a, sel(a, "סיבה ל״לא רלוונטי״"), reason, "reason");
    same(`clients: reason "${reason}"`, await total(a), await L(`status = 'lost' AND "lostReason" = $1`, [reason]));
  }
  await a.goto(`${BASE}/leads?view=all`);
  await choose(a, sel(a, "מתי לחזור"), "late", "next");
  await choose(a, sel(a, "שיחות בלי מענה"), "1", "tries");
  ok("clients: the filter button counts what is on", ((await a.locator("details.fbox > summary").textContent()) || "").includes("(2)"));
  same("clients: two of the new filters together", await total(a), await L(`status IN ('new','process','noans','meet','resched','held','follow') AND "nextAt" < $1 AND attempts >= 1`, [ts(today0)]));
  await a.click('.fgrid-foot a:has-text("ניקוי הכול")');
  await a.waitForURL((u) => !u.searchParams.get("next")).catch(() => {});
  await settle(a);
  same("clients: clearing every filter", await total(a), await L());

  // =============================================================== meetings: the list
  const now = new Date();
  const today = sod(now);
  const next = nextWorkday(now);
  const M = (where, params = []) => count(`"Meeting" m LEFT JOIN "Lead" l ON l.id = m."leadId" WHERE ${where}`, params);
  const RANGES = {
    today: [`m."startAt" >= $1 AND m."startAt" < $2`, [ts(today), ts(addDays(today, 1))]],
    next: [`m."startAt" >= $1 AND m."startAt" < $2`, [ts(next), ts(addDays(next, 1))]],
    week: [`m."startAt" >= $1 AND m."startAt" < $2`, [ts(weekStart(now)), ts(addDays(weekStart(now), 7))]],
    upcoming: [`m."startAt" >= $1`, [ts(now)]],
    past: [`m."startAt" < $1`, [ts(now)]],
    stale: [`m."startAt" < $1 AND m.status = 'set'`, [ts(now)]],
  };
  const listRows = (p) => p.locator("table.mtable tbody tr:not(.grp)");
  const allTab = (p) => num(p.locator('.mviews a:has-text("הכול") b'));
  await a.goto(`${BASE}/meetings?view=list&who=all`);
  for (const [key, [where, params]] of Object.entries(RANGES)) {
    await a.click(`.toolbar .seg a[href*="range=${key}"]`);
    await a.waitForURL((u) => u.searchParams.get("range") === key).catch(() => {});
    await settle(a);
    const want = await M(where, params);
    same(`meetings list: "${key}" counts its meetings`, await allTab(a), want);
    same(`meetings list: "${key}" lists its meetings`, await listRows(a).count(), Math.min(100, want));
  }
  const STATES = { set: "m.status = 'set' AND NOT m.confirmed", confirmed: "m.status = 'set' AND m.confirmed", held: "m.status = 'held'", noshow: "m.status = 'noshow'", cancel: "m.status = 'cancel'", resched: "m.status = 'resched'" };
  await a.goto(`${BASE}/meetings?view=list&who=all&range=past`);
  for (const [st, where] of Object.entries(STATES)) {
    const tab = a.locator(`.mviews a[href*="st=${st}"]`).first();
    const badge = await num(tab.locator("b"));
    await tab.click();
    await a.waitForURL((u) => u.searchParams.get("st") === st).catch(() => {});
    await settle(a);
    const want = await M(`${RANGES.past[0]} AND ${where}`, RANGES.past[1]);
    same(`meetings list: past "${st}" tab counts`, badge, want);
    same(`meetings list: past "${st}" tab lists`, await listRows(a).count(), Math.min(100, want));
  }
  await a.goto(`${BASE}/meetings?view=list&who=mine&range=past`);
  same(`meetings list: "mine"`, await allTab(a), await M(`${RANGES.past[0]} AND (m."setById" = $2 OR m."hostId" = $2 OR l."ownerId" = $2)`, [...RANGES.past[1], adminId]));
  // person and project, like in the calendar
  await a.goto(`${BASE}/meetings?view=list&who=all&range=week`);
  const listPerson = sel(a, "של מי");
  if (await listPerson.count()) {
    await choose(a, listPerson, agentId, "person");
    same("meetings list: one person's meetings", await allTab(a), await M(`${RANGES.week[0]} AND (m."setById" = $3 OR m."hostId" = $3)`, [...RANGES.week[1], agentId]));
    await choose(a, sel(a, "של מי"), "", "person");
  } else ok("meetings list: can show one person's meetings", false, "no person filter on the list");
  const listProject = sel(a, "פרויקט");
  if (await listProject.count()) {
    await choose(a, listProject, "fx-proj-closed", "project").catch(() => ok("meetings list: a closed project can be chosen", false));
    same("meetings list: one project's meetings", await allTab(a), await M(`${RANGES.week[0]} AND m."projectId" = 'fx-proj-closed'`, RANGES.week[1]));
  } else ok("meetings list: can show one project's meetings", false, "no project filter on the list");
  // search, by name or subject, at any date
  const client = (await rows(`SELECT l.name FROM "Meeting" m JOIN "Lead" l ON l.id = m."leadId" ORDER BY m."startAt" LIMIT 1`))[0].name.split(/\s+/)[0];
  await a.goto(`${BASE}/meetings?view=list&who=all`);
  await a.fill('input[aria-label="חיפוש פגישות"]', client);
  await a.press('input[aria-label="חיפוש פגישות"]', "Enter");
  await a.waitForURL((u) => u.searchParams.get("q") === client).catch(() => {});
  await settle(a);
  const found = await M(`(m."clientName" ILIKE $1 OR l.name ILIKE $1 OR m.subject ILIKE $1)`, [`%${client}%`]);
  same(`meetings list: search "${client}"`, await listRows(a).count(), Math.min(100, found));
  await a.goto(`${BASE}/meetings?view=list&who=all&q=${encodeURIComponent("אתונה")}`);
  same(`meetings list: search by subject`, await listRows(a).count(), Math.min(100, await M(`(m."clientName" ILIKE $1 OR l.name ILIKE $1 OR m.subject ILIKE $1)`, ["%אתונה%"])));

  // =============================================================== meetings: the calendar
  const ws = weekStart(now);
  const WEEK = [`m."startAt" >= $1 AND m."startAt" < $2`, [ts(ws), ts(addDays(ws, 7))]];
  const HIDDEN = `m.status NOT IN ('cancel', 'resched')`;
  const events = (p) => p.locator(".cev").count();
  await a.goto(`${BASE}/calendar?mode=week&who=all&date=${iso(today)}`);
  same("calendar: the week", await events(a), await M(`${WEEK[0]} AND ${HIDDEN}`, WEEK[1]));
  const calPeople = (await options(sel(a, "של מי"))).filter((o) => o.value);
  for (const o of calPeople) {
    await choose(a, sel(a, "של מי"), o.value, "person");
    same(`calendar: ${o.label}'s week`, await events(a), await M(`${WEEK[0]} AND ${HIDDEN} AND (m."setById" = $3 OR m."hostId" = $3)`, [...WEEK[1], o.value]));
    ok(`calendar: ${o.label} stays chosen`, (await valueOf(sel(a, "של מי"))) === o.value);
  }
  await choose(a, sel(a, "של מי"), "", "person");
  const calProjects = await options(sel(a, "פרויקט"));
  ok("calendar: a closed project with meetings can be chosen", calProjects.some((o) => o.value === "fx-proj-closed"));
  for (const o of calProjects.filter((o) => o.value)) {
    await choose(a, sel(a, "פרויקט"), o.value, "project");
    same(`calendar: project "${o.label}"`, await events(a), await M(`${WEEK[0]} AND ${HIDDEN} AND m."projectId" = $3`, [...WEEK[1], o.value]));
  }
  await choose(a, sel(a, "פרויקט"), "", "project");
  // a click, as a person would: the box shows the choice once the calendar has it
  await a.click(".cal-cancel input");
  await a.waitForURL((u) => u.searchParams.get("cancelled") === "1").catch(() => {});
  await settle(a);
  same("calendar: with cancelled meetings", await events(a), await M(WEEK[0], WEEK[1]));
  await a.click('.cal-nav a[aria-label="השבוע הבא"]');
  await a.waitForURL((u) => u.searchParams.get("date") === iso(addDays(today, 7))).catch(() => {});
  await settle(a);
  ok("calendar: the next week keeps the filters", param(a, "cancelled") === "1" && param(a, "who") === "all");
  same("calendar: the next week", await events(a), await M(`m."startAt" >= $1 AND m."startAt" < $2`, [ts(addDays(ws, 7)), ts(addDays(ws, 14))]));
  await a.goto(`${BASE}/calendar?mode=week&who=mine&date=${iso(today)}`);
  same(`calendar: "mine"`, await events(a), await M(`${WEEK[0]} AND ${HIDDEN} AND (m."setById" = $3 OR m."hostId" = $3 OR l."ownerId" = $3)`, [...WEEK[1], adminId]));
  // an old link to the calendar on the meetings screen leads to the calendar, filters and all
  await a.goto(`${BASE}/meetings?view=cal&mode=week&who=all&person=${agentId}`);
  await a.waitForURL("**/calendar**", { timeout: 10000 }).catch(() => {});
  ok("meetings: an old calendar link opens the calendar with its filters", new URL(a.url()).pathname === "/calendar" && param(a, "person") === agentId);

  // =============================================================== tasks
  const RECENT = new Date(Date.now() - 15 * 60_000);
  const OPEN = `(t.done = false OR (t.done AND NOT t.voided AND t."doneAt" >= $1))`;
  const TASKS = {
    open: [OPEN, [ts(RECENT)]],
    late: [`${OPEN} AND t."dueAt" < $2`, [ts(RECENT), ts(today)]],
    today: [`${OPEN} AND t."dueAt" >= $2 AND t."dueAt" < $3`, [ts(RECENT), ts(today), ts(addDays(today, 1))]],
    done: [`t.done AND NOT t.voided AND t."doneAt" >= $1`, [ts(weekStart(now))]],
  };
  const T = (where, params) => count(`"Task" t WHERE ${where}`, params);
  await a.goto(`${BASE}/tasks`);
  const taskPeople = (await options(sel(a, "של מי"))).filter((o) => o.value);
  for (const [f, [where, params]] of Object.entries(TASKS)) {
    await a.click(`.toolbar .seg a[href*="f=${f}"]`);
    await a.waitForURL((u) => u.searchParams.get("f") === f).catch(() => {});
    await settle(a);
    same(`tasks: "${f}" for the whole team`, await a.locator(".tlist .trow").count(), Math.min(300, await T(where, params)));
    for (const o of taskPeople) {
      await choose(a, sel(a, "של מי"), o.value, "user");
      ok(`tasks: "${f}" keeps its tab for ${o.label}`, param(a, "f") === f);
      same(`tasks: "${f}" for ${o.label}`, await a.locator(".tlist .trow").count(), Math.min(300, await T(`${where} AND t."userId" = $${params.length + 1}`, [...params, o.value])));
    }
    await choose(a, sel(a, "של מי"), "", "user");
  }

  // =============================================================== closed deals
  const dealsSince = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  const dealsUntil = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const DEALS = [`status = 'won' AND "closedAt" IS NOT NULL AND "closedAt" >= $1 AND "closedAt" < $2`, [ts(dealsSince), ts(dealsUntil)]];
  const dealsKpi = (p) => num(p.locator('.kpi:has(> span:text-is("ב-6 חודשים")) > b'));
  const waitDeals = async (p) => {
    await p.waitForSelector(".toolbar[aria-busy]", { state: "detached", timeout: 10000 }).catch(() => {});
    await settle(p);
  };
  await a.goto(`${BASE}/deals`);
  same("deals: everyone", await dealsKpi(a), await L(DEALS[0], DEALS[1]));
  for (const o of (await options(sel(a, "מנהל לקוח"))).filter((o) => o.value)) {
    await choose(a, sel(a, "מנהל לקוח"), o.value, "agent");
    await waitDeals(a);
    same(`deals: ${o.label}`, await dealsKpi(a), await L(`${DEALS[0]} AND "ownerId" = $3`, [...DEALS[1], o.value]));
    ok(`deals: ${o.label} stays chosen`, (await valueOf(sel(a, "מנהל לקוח"))) === o.value);
  }
  await choose(a, sel(a, "מנהל לקוח"), "", "agent");
  for (const o of (await options(sel(a, "פרויקט"))).filter((o) => o.value)) {
    await choose(a, sel(a, "פרויקט"), o.value, "project");
    await waitDeals(a);
    same(`deals: project "${o.label}"`, await dealsKpi(a), await L(`${DEALS[0]} AND "projectId" = $3`, [...DEALS[1], o.value]));
  }

  // =============================================================== performance
  const tile = (p) => num(p.locator('.perf-kpis .kpi:has(> span:text-is("לקוחות חדשים")) > b'));
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const PERF = [`"createdAt" >= $1 AND "createdAt" < $2`, [ts(monthStart), ts(new Date())]];
  await a.goto(`${BASE}/performance`);
  same("performance: new clients this month", await tile(a), await L(PERF[0], PERF[1]));
  for (const o of (await options(sel(a, "פרויקט"))).filter((o) => o.value)) {
    await choose(a, sel(a, "פרויקט"), o.value, "project");
    await waitDeals(a);
    same(`performance: project "${o.label}"`, await tile(a), await L(`${PERF[0]} AND "projectId" = $3`, [...PERF[1], o.value]));
  }
  await choose(a, sel(a, "פרויקט"), "", "project");
  const perfSources = (await options(sel(a, "מקור הגעה"))).filter((o) => o.value);
  const missingPerfSrc = sources.filter((s) => !perfSources.some((o) => o.value === s));
  ok("performance: every source can be chosen", !missingPerfSrc.length, missingPerfSrc.join(", "));
  for (const o of perfSources) {
    await choose(a, sel(a, "מקור הגעה"), o.value, "source");
    await waitDeals(a);
    same(`performance: source "${o.value}"`, await tile(a), await L(`${PERF[0]} AND source = $3`, [...PERF[1], o.value]));
  }
  await choose(a, sel(a, "מקור הגעה"), "", "source");
  for (const o of (await options(sel(a, "נציג"))).filter((o) => o.value)) {
    await choose(a, sel(a, "נציג"), o.value, "rep");
    await waitDeals(a);
    same(`performance: rep ${o.label}`, await tile(a), await L(`${PERF[0]} AND "ownerId" = $3`, [...PERF[1], o.value]));
  }
  await choose(a, sel(a, "נציג"), "", "rep");
  await a.click('.perf-tools .seg button:has-text("3 חודשים")');
  await a.waitForURL((u) => u.searchParams.get("p") === "3m").catch(() => {});
  await waitDeals(a);
  same("performance: three months", await tile(a), await L(`"createdAt" >= $1 AND "createdAt" < $2`, [ts(new Date(now.getFullYear(), now.getMonth() - 2, 1)), ts(new Date())]));
  // a rare source, straight from the address (the source table links like this)
  const rare = (await rows(`SELECT source FROM "Lead" GROUP BY 1 ORDER BY count(*), source LIMIT 1`))[0].source;
  await a.goto(`${BASE}/performance?p=3m&source=${encodeURIComponent(rare)}`);
  same(`performance: a rare source from a link ("${rare}")`, await tile(a), await L(`"createdAt" >= $1 AND "createdAt" < $2 AND source = $3`, [ts(new Date(now.getFullYear(), now.getMonth() - 2, 1)), ts(new Date()), rare]));
  ok("performance: the rare source shows as chosen", (await valueOf(sel(a, "מקור הגעה"))) === rare);

  // =============================================================== audit log
  await a.goto(`${BASE}/audit`);
  const tabs = await a.locator(".toolbar .seg a").evaluateAll((els) => els.map((e) => ({ href: e.getAttribute("href"), label: e.textContent.trim() })));
  const sig = (p) => p.locator("table.audit tbody tr:not(:has(td.empty))").evaluateAll((trs) => trs.map((tr) => [...tr.children].slice(0, 4).map((td) => td.textContent.trim()).join("|")));
  const newest = await sig(a);
  const covered = new Set();
  for (const t of tabs.filter((x) => x.href.includes("g="))) {
    const key = new URL(t.href, BASE).searchParams.get("g");
    await a.click(`.toolbar .seg a[href="${t.href}"]`);
    await a.waitForURL((u) => u.searchParams.get("g") === key).catch(() => {});
    await settle(a);
    const shown = await sig(a);
    const want = await count(`"AuditLog" WHERE action LIKE $1`, [`${key}.%`]);
    same(`audit: "${t.label}"`, shown.length, Math.min(100, want));
    for (const x of shown) covered.add(x);
  }
  // the newest actions under "הכול" each show under one of the tabs
  const left = newest.filter((x) => !covered.has(x));
  ok("audit: every kind of action has a tab", !left.length, left.slice(0, 3).join(" ; "));

  // =============================================================== work hours, dashboard, projects
  await a.goto(`${BASE}/hours?user=${agentId}`);
  const agentName = (await rows(`SELECT name FROM "user" WHERE id = $1`, [agentId]))[0].name;
  ok("hours: a manager opens one person's month", ((await a.locator("h2").allTextContents()).join("|")).includes(`המשמרות של ${agentName}`));
  const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastKey = `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, "0")}`;
  await a.goto(`${BASE}/hours?user=${agentId}&month=${lastKey}`);
  ok("hours: last month", ((await a.locator("h2.cal-title").textContent()) ?? "").includes(String(lastMonth.getFullYear())) && param(a, "month") === lastKey);
  for (const d of ["1", "30"]) {
    await a.goto(`${BASE}/dashboard?d=${d}`);
    const on = await a.locator(".seg a.on, .seg a[aria-current]").first().getAttribute("href").catch(() => null);
    ok(`dashboard: ${d} days`, !on || on.includes(`d=${d}`), on);
  }
  const proj = (await rows(`SELECT id, name FROM "Project" WHERE active ORDER BY "sortOrder" LIMIT 1`))[0];
  await a.goto(`${BASE}/projects?project=${proj.id}`);
  ok("projects: one project opens", (await a.content()).includes(proj.name) && param(a, "project") === proj.id);

  // =============================================================== changes to many clients at once
  const SRC = "בדיקת פעולות";
  await db.query(`DELETE FROM "Lead" WHERE id LIKE 'fx-bulk-%'`);
  for (const i of [1, 2, 3])
    await db.query(
      `INSERT INTO "Lead" (id, name, phone, source, status, "createdAt", "updatedAt", "lastActivityAt") VALUES ($1, $2, $3, $4, 'new', now(), now(), now())`,
      [`fx-bulk-${i}`, `לקוח לפעולות ${i}`, `+97250999100${i}`, SRC],
    );
  const B = (where, params = []) => count(`"Lead" WHERE id LIKE 'fx-bulk-%' AND ${where}`, params);
  const bulkPage = `${BASE}/leads?view=all&source=${encodeURIComponent(SRC)}`;
  /** Chooses the three clients and one change from the "פעולה" menu. */
  async function bulkOpen(title) {
    await a.goto(bulkPage);
    await settle(a);
    await a.check('th.c-cb input[type=checkbox]');
    await a.locator(".bulk select").selectOption({ label: title });
    await a.waitForSelector("aside.drawer");
  }
  async function bulkSubmit() {
    await a.locator('aside.drawer button[type=submit]').click();
    await a.waitForSelector("aside.drawer", { state: "detached", timeout: 30000 }).catch(() => {});
    await settle(a);
  }
  await a.goto(bulkPage);
  await settle(a);
  await a.check('th.c-cb input[type=checkbox]');
  ok("bulk: the bar counts the chosen clients", ((await a.locator(".bulk b").textContent()) ?? "").includes("3 לקוחות נבחרו"));
  const kinds = (await options(a.locator(".bulk select"))).map((o) => o.label);
  ok("bulk: every change is offered, the archive too for an administrator", ["שינוי סטטוס", "שינוי מנהל לקוח", "שינוי פרויקט", "שינוי מקור הגעה", "מתי לחזור", "הוספת הערה", "שינוי קמפיין", "אישור דיוור", "שליחת וואטסאפ", "העברה לארכיון"].every((k) => kinds.includes(k)), kinds.join(","));
  ok("bulk: no choice of the whole filter when it is all on screen", !(await a.locator(".bulk .linkish").count()));

  // status, with a reason; then one undo
  await bulkOpen("שינוי סטטוס");
  ok("bulk: the sheet says how many", ((await a.locator("#drawerTitle").textContent()) ?? "").includes("3 לקוחות"));
  await a.locator('aside.drawer label.check:has-text("לא רלוונטי") input').check();
  await a.locator('aside.drawer button[type=submit]').click();
  ok("bulk: not relevant asks for a reason", (await a.locator("aside.drawer .form-error").count()) === 1);
  const reasonOpt = (await options(a.locator("aside.drawer select")))[1];
  await a.locator("aside.drawer select").selectOption(reasonOpt.value);
  await bulkSubmit();
  same("bulk: all three are not relevant, with the reason", await B(`status = 'lost' AND "lostReason" = $1`, [reasonOpt.value]), 3);
  same("bulk: each one has it in its history", await count(`"Activity" WHERE "leadId" LIKE 'fx-bulk-%' AND text LIKE '%ל״לא רלוונטי״%'`), 3);
  await a.click('.toast button:has-text("ביטול הפעולה")');
  await settle(a);
  await a.waitForTimeout(500);
  same("bulk: one undo brings all three back", await B(`status = 'new'`), 3);

  // client manager
  await bulkOpen("שינוי מנהל לקוח");
  await a.locator("aside.drawer select").selectOption(agentId);
  await bulkSubmit();
  same("bulk: a new client manager for all three", await B(`"ownerId" = $1`, [agentId]), 3);
  // project
  const someProj = (await rows(`SELECT id FROM "Project" WHERE active ORDER BY "sortOrder" DESC LIMIT 1`))[0].id;
  await bulkOpen("שינוי פרויקט");
  await a.locator("aside.drawer select").selectOption(someProj);
  await bulkSubmit();
  same("bulk: a project for all three", await B(`"projectId" = $1`, [someProj]), 3);
  // a note
  await bulkOpen("הוספת הערה");
  await a.fill("aside.drawer textarea", "הערה מבדיקת פעולות");
  await bulkSubmit();
  same("bulk: the note is on each one", await count(`"Activity" WHERE "leadId" LIKE 'fx-bulk-%' AND kind = 'note' AND text = 'הערה מבדיקת פעולות'`), 3);
  // campaign (the clients have no inquiry yet)
  await bulkOpen("שינוי קמפיין");
  await a.fill("aside.drawer input[list]", "קמפיין בדיקה");
  await bulkSubmit();
  same("bulk: the campaign is on each one", await B(`EXISTS (SELECT 1 FROM "Inquiry" i WHERE i."leadId" = "Lead".id AND i.campaign = 'קמפיין בדיקה')`), 3);
  // consent
  await bulkOpen("אישור דיוור");
  await a.locator('aside.drawer label.check:has-text("כן") input').check();
  await bulkSubmit();
  same("bulk: consent for all three", await B(`consent`), 3);
  // when to call back
  const cb = addDays(sod(new Date()), 2);
  await bulkOpen("מתי לחזור");
  await a.fill('aside.drawer input[type=date]', iso(cb));
  await a.fill('aside.drawer input[type=time]', "11:15");
  await bulkSubmit();
  same("bulk: when to call back, for all three", await B(`"nextAt" = $1`, [ts(new Date(cb.getFullYear(), cb.getMonth(), cb.getDate(), 11, 15))]), 3);
  // source last: the page is filtered by it
  await bulkOpen("שינוי מקור הגעה");
  const otherSrc = (await options(a.locator("aside.drawer select"))).find((o) => o.value && o.value !== SRC).value;
  await a.locator("aside.drawer select").selectOption(otherSrc);
  await bulkSubmit();
  same("bulk: a source for all three", await B(`source = $1`, [otherSrc]), 3);
  await db.query(`UPDATE "Lead" SET source = $1 WHERE id LIKE 'fx-bulk-%'`, [SRC]);

  // WhatsApp, one client at a time from the person's own WhatsApp
  await bulkOpen("שליחת וואטסאפ");
  // with the business number too, the sheet first asks which WhatsApp
  const ownWa = a.locator('aside.drawer .opt:has-text("מהוואטסאפ שלי")');
  if (await ownWa.count()) await ownWa.click();
  await a.locator("aside.drawer .opt").first().click();
  const waLinks = a.locator("aside.drawer .wa-list a");
  same("bulk: a WhatsApp button for each client", await waLinks.count(), 3);
  ok("bulk: each WhatsApp goes to that client", (await waLinks.first().getAttribute("href"))?.startsWith("https://wa.me/97250999100"));
  const [popup] = await Promise.all([a.waitForEvent("popup", { timeout: 10000 }).catch(() => null), waLinks.first().click()]);
  await popup?.close();
  await a.waitForTimeout(800);
  ok("bulk: a sent one is marked", (await a.locator("aside.drawer .wa-list li.done").count()) === 1);
  same("bulk: the message is in the client's history", await count(`"Activity" WHERE "leadId" LIKE 'fx-bulk-%' AND kind = 'wa'`), 1);
  await a.click("aside.drawer .ib[aria-label='סגירה']");

  // every client in the filter, beyond the page
  await a.goto(`${BASE}/leads?view=all`);
  await settle(a);
  const everyone = await total(a);
  await a.check('th.c-cb input[type=checkbox]');
  ok("bulk: the whole filter can be chosen", (await a.locator(".bulk .linkish").textContent())?.includes(`${everyone.toLocaleString("he-IL")}`));
  await a.click(".bulk .linkish");
  ok("bulk: the bar says the whole filter is chosen", ((await a.locator(".bulk b").textContent()) ?? "").includes(`כל ${everyone.toLocaleString("he-IL")}`));
  // for the whole filter, WhatsApp goes only from the business number, not one by one from a phone
  await a.locator(".bulk select").selectOption({ label: "שליחת וואטסאפ" });
  await a.waitForSelector("aside.drawer");
  ok("bulk: the whole filter gets WhatsApp only from the business number", (await a.locator('aside.drawer .opt:has-text("דיוור מהמספר העסקי")').count()) === 1 && (await a.locator('aside.drawer .opt:has-text("מהוואטסאפ שלי")').isDisabled()));
  await a.click("aside.drawer .ib[aria-label='סגירה']");
  await a.waitForSelector("aside.drawer", { state: "detached" }).catch(() => {});
  await a.locator(".bulk select").selectOption({ label: "הוספת הערה" });
  await a.fill("aside.drawer textarea", "הערה לכל הסינון");
  await bulkSubmit();
  same("bulk: the note reached every client in the filter", await count(`"Activity" WHERE kind = 'note' AND text = 'הערה לכל הסינון'`), await L());
  await a.click('.toast button:has-text("ביטול הפעולה")');
  await a.waitForTimeout(1500);
  same("bulk: and one undo takes it off all of them", await count(`"Activity" WHERE kind = 'note' AND text = 'הערה לכל הסינון'`), 0);

  // the archive, for an administrator
  const archivedBefore = await count(`"ArchiveRecord" r JOIN "ArchiveBatch" b ON b.id = r."batchId" WHERE b.what = 'selected' AND r.kind = 'lead' AND r."originalId" LIKE 'fx-bulk-%'`);
  await a.goto(bulkPage);
  await settle(a);
  await a.check('td.c-cb input[type=checkbox] >> nth=0');
  await a.locator(".bulk select").selectOption({ label: "העברה לארכיון" });
  await a.waitForSelector("aside.drawer");
  await bulkSubmit();
  same("bulk: one client moved to the archive", await B("true"), 2);
  same("bulk: it is in the archive", (await count(`"ArchiveRecord" r JOIN "ArchiveBatch" b ON b.id = r."batchId" WHERE b.what = 'selected' AND r.kind = 'lead' AND r."originalId" LIKE 'fx-bulk-%'`)) - archivedBefore, 1);

  // the agent's list has no choosing at all
  await g.goto(`${BASE}/leads`);
  ok("bulk: agents do not choose clients", !(await g.locator('th.c-cb input[type=checkbox]').count()));
} catch (e) {
  results.push(`CRASH ${e.message.split("\n")[0]}`);
} finally {
  await browser.close();
  await db.end();
}
for (const r of results) console.log(r);
if (errors.length) console.log("Page errors:\n" + [...new Set(errors)].join("\n"));
const failed = results.filter((r) => !r.startsWith("PASS")).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed || errors.length ? 1 : 0);
