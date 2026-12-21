// When a task is due: the quick choices, minutes or hours typed by hand, and a day and a time, on the client card
// and on the tasks screen, checked in a real browser against the database. Run it like filters.mjs:
//   DATABASE_URL=<the server's database> DEVLOG=/tmp/dev.log ADMIN_PHONE=... ADMIN_PASS=... npm run e2e:due
import fs from "node:fs";
import { createRequire } from "node:module";

process.env.TZ = "Asia/Jerusalem";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { Client } = require("pg");
const BASE = process.env.BASE_URL || "http://localhost:3000";
const LOG = process.env.DEVLOG;
const ADMIN = [process.env.ADMIN_PHONE || "050-0000001", process.env.ADMIN_PASS || "test-pass-1234"];
if (!LOG || !process.env.DATABASE_URL) throw new Error("Set DEVLOG (the server's log) and DATABASE_URL (the server's database)");

const results = [];
const ok = (name, cond, info) => results.push(`${cond ? "PASS" : "FAIL"} ${name}${info !== undefined ? `  [${String(info).slice(0, 160)}]` : ""}`);
const lastCode = () => {
  const m = [...fs.readFileSync(LOG, "utf8").matchAll(/\[otp\] (?:login|reset) code for \S+ by \w+: (\d{6})/g)];
  return m.length ? m[m.length - 1][1] : null;
};
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const settle = async (p) => {
  await p.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(150);
};
const options = (s) => s.evaluate((el) => [...el.options].map((o) => ({ value: o.value, label: o.textContent.trim() })));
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

const browser = await chromium.launch();
const errors = [];
try {
  const a = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, timezoneId: "Asia/Jerusalem", locale: "he-IL" })).newPage();
  a.on("pageerror", (e) => errors.push(e.message));
  await login(a, ADMIN);
  await db.query(`DELETE FROM "Task" WHERE title LIKE 'בדיקת זמן%'`);
  const dueLead = (await rows(`SELECT id FROM "Lead" WHERE id NOT LIKE 'fx-%' ORDER BY "createdAt" DESC LIMIT 1`))[0].id;
  /** The minutes between now and when the task is due (the column holds UTC without a zone). */
  const dueOf = async (title) => {
    const r = (await rows(`SELECT round(EXTRACT(EPOCH FROM ("dueAt" - (now() AT TIME ZONE 'UTC'))) / 60)::int AS m FROM "Task" WHERE title = $1`, [title]))[0];
    return r ? r.m : NaN;
  };
  const near = (name, m, want) => ok(name, Math.abs(m - want) <= 2, `${m} minutes, expected ${want}`);
  const pane = a.locator(".cpane:has(textarea[aria-label='משימה'])");
  async function addTask(title) {
    await pane.locator("textarea").fill(title);
    await pane.locator('button:has-text("הוספת משימה")').click();
    await a.waitForFunction((t) => !document.querySelector(".cpane textarea[aria-label='משימה']")?.value, title, { timeout: 15000 }).catch(() => {});
    await settle(a);
  }
  await a.goto(`${BASE}/leads/${dueLead}`);
  await a.click('.ctabs button:has-text("משימה")');
  ok("due: half an hour is chosen from the start", (await pane.locator('.due-chip[aria-checked="true"]').textContent())?.includes("בעוד חצי שעה"));
  ok("due: each quick choice shows its time", (await pane.locator(".due-chip small").first().textContent())?.match(/\d{2}:\d{2}/) !== null);
  await addTask("בדיקת זמן חצי שעה");
  near("due: half an hour from now", await dueOf("בדיקת זמן חצי שעה"), 30);
  ok("due: after adding, half an hour is chosen again", (await pane.locator('.due-chip[aria-checked="true"]').textContent())?.includes("בעוד חצי שעה"));
  await pane.locator('.due-chip:has-text("בעוד 4 שעות")').click();
  await addTask("בדיקת זמן ארבע שעות");
  near("due: four hours from now", await dueOf("בדיקת זמן ארבע שעות"), 240);
  // typed by hand
  await pane.locator('.due-chip:has-text("עוד כמה זמן")').click();
  ok("due: nothing typed yet, nothing to add", await pane.locator('button:has-text("הוספת משימה")').isDisabled());
  await pane.locator('.due-more input[type=number]').fill("45");
  ok("due: the time it comes to shows", /יוצא .*\d{2}:\d{2}/.test((await pane.locator(".due-more output").textContent()) ?? ""));
  await addTask("בדיקת זמן 45 דקות");
  near("due: 45 minutes typed by hand", await dueOf("בדיקת זמן 45 דקות"), 45);
  await pane.locator('.due-chip:has-text("עוד כמה זמן")').click();
  await pane.locator('.due-more input[type=number]').fill("3");
  await pane.locator(".due-more select").selectOption("hour");
  await addTask("בדיקת זמן 3 שעות");
  near("due: 3 hours typed by hand", await dueOf("בדיקת זמן 3 שעות"), 180);
  // a day and a time
  await pane.locator('.due-chip:has-text("יום ושעה אחרים")').click();
  const dayPick = (await options(pane.locator(".due select")))[1];
  await pane.locator(".due select").selectOption(dayPick.value);
  await pane.locator('.due input[type=time]').fill("11:20");
  await addTask("בדיקת זמן יום ושעה");
  const [yy, mo, dd] = dayPick.value.split("-").map(Number);
  near("due: a day and a time", await dueOf("בדיקת זמן יום ושעה"), Math.round((new Date(yy, mo - 1, dd, 11, 20).getTime() - Date.now()) / 60_000));
  // the tasks screen
  await a.goto(`${BASE}/tasks`);
  await a.click('button:has-text("משימה חדשה")');
  await a.waitForSelector("aside.drawer .due");
  ok("due: the tasks screen starts on half an hour too", (await a.locator('aside.drawer .due-chip[aria-checked="true"]').textContent())?.includes("בעוד חצי שעה"));
  await a.locator('aside.drawer .due-chip:has-text("בעוד שעתיים")').click();
  await a.fill("aside.drawer textarea", "בדיקת זמן מסך משימות");
  await a.click('aside.drawer button[type=submit]');
  await a.waitForSelector("aside.drawer", { state: "detached", timeout: 15000 }).catch(() => {});
  near("due: two hours from the tasks screen", await dueOf("בדיקת זמן מסך משימות"), 120);
  await db.query(`DELETE FROM "Task" WHERE title LIKE 'בדיקת זמן%'`);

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
