// Tax refunds: Google Sheets the system reads by itself, with no script in the sheet and no Make. A sheet shared as
// "anyone with the link can view" is read as CSV every few minutes (and when the tax refunds open); every row not
// taken yet becomes a lead. Columns of money (salary, prices) and of other systems (Planado) are left out, and so are
// the platform's test leads. The sheet's address is kept in the database only, never in the code.
import { createHash } from "node:crypto";
import { prisma } from "./db";
import { parseCsv } from "./fireberry";
import { normalizePhone } from "./phone";
import { rowTime, takeTaxLead } from "./tax";
import { topicOf, type TaxTopic } from "./taxStatus";

const KEY = "tax.sheets";
const SEEN = (id: string) => `tax.sheet.seen:${id}`;
/** How often the sheets are read again. */
export const TAX_SHEETS_EVERY_MS = 5 * 60_000;
export const MAX_SHEETS = 10;

export type TaxSheet = {
  /** our own id for the link */
  id: string;
  /** the sheet in Google: its id and the tab (gid) */
  doc: string;
  gid: string;
  label: string;
  /** where these leads come from, on every lead: "פייסבוק" */
  platform: string;
  addedAt: string;
  syncedAt?: string | null;
  triedAt?: string | null;
  error?: string | null;
  /** rows in the sheet at the last read, and leads it brought in so far */
  rows?: number;
  taken?: number;
};

export class TaxSheetError extends Error {}

/** Money and other systems' bookkeeping: never kept with the lead. */
const DROP = /משכורת|שכר|ברוטו|נטו|מחיר|סכום|עלות|תשלום|₪|פלנדו|planado|salary|price|cost/i;
/** A platform's test lead ("<test lead: dummy data ...>", "ליד בדיקה של פייסבוק"). */
const TEST = /<test lead|dummy data|ליד בדיקה/i;
/** The column that names a lead uniquely in the sheet, when there is one. */
const ROW_ID = /^(מזהה ליד|מזהה|lead_?id|leadgen_?id|id)$/i;

async function list(): Promise<TaxSheet[]> {
  const r = await prisma.setting.findUnique({ where: { key: KEY } });
  const v = r?.value as { sheets?: TaxSheet[] } | undefined;
  return Array.isArray(v?.sheets) ? v.sheets : [];
}
async function saveList(sheets: TaxSheet[]) {
  await prisma.setting.upsert({ where: { key: KEY }, update: { value: { sheets } }, create: { key: KEY, value: { sheets } } });
}
async function patch(id: string, p: Partial<TaxSheet>) {
  const all = await list();
  await saveList(all.map((s) => (s.id === id ? { ...s, ...p } : s)));
}

export async function taxSheets(): Promise<TaxSheet[]> {
  return list();
}

/** "https://docs.google.com/spreadsheets/d/<id>/edit#gid=<gid>" → the id and the tab. */
export function parseSheetUrl(url: string): { doc: string; gid: string } | null {
  const m = /docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/.exec(String(url ?? ""));
  if (!m) return null;
  const g = /[#&?]gid=(\d+)/.exec(url);
  return { doc: m[1], gid: g ? g[1] : "0" };
}

/** The sheet's rows, read as CSV. Throws in words people can act on. */
export async function readSheet(doc: string, gid: string): Promise<string[][]> {
  let res: Response;
  try {
    res = await fetch(`https://docs.google.com/spreadsheets/d/${doc}/export?format=csv&gid=${gid}`, { cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new TaxSheetError("גוגל לא ענה. ננסה שוב בעוד כמה דקות");
  }
  const type = res.headers.get("content-type") ?? "";
  if (res.status === 404) throw new TaxSheetError("הגיליון לא נמצא. אולי הוא נמחק, או שהקישור השתנה");
  // a sheet that isn't shared answers with Google's sign-in page
  if (!res.ok || !/text\/csv/.test(type)) throw new TaxSheetError("אין גישה לגיליון. בגוגל: שיתוף ← כל מי שיש לו את הקישור ← צופה");
  const text = await res.text();
  return parseCsv(text).filter((r) => r.some((c) => c.trim()));
}

const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

/** One row as a lead: the columns that stay, and a key that names the row. */
export function sheetRow(head: string[], r: string[], platform: string): { body: Record<string, string>; key: string; topic: TaxTopic } | null {
  if (r.some((c) => TEST.test(c))) return null;
  // capital gains tax or an income tax refund, by any column of the row (also one not kept with the lead)
  const topic = topicOf(r);
  const body: Record<string, string> = {};
  let id = "";
  head.forEach((h, i) => {
    const name = h.trim();
    const v = (r[i] ?? "").trim();
    if (!name || !v || DROP.test(name)) return;
    // answers from Facebook's forms come with underscores ("כן,_שכיר/ה")
    body[name] = v.replace(/_/g, " ");
    if (ROW_ID.test(name)) id = v;
  });
  if (platform && !Object.keys(body).some((k) => /^(platform|פלטפורמה)$/i.test(k))) body["פלטפורמה"] = platform;
  const phone = Object.entries(body).find(([k]) => /טלפון|phone/i.test(k))?.[1] ?? "";
  const date = Object.entries(body).find(([k]) => /תאריך|date|created/i.test(k))?.[1] ?? "";
  return { body, key: hash(id || `${phone.replace(/\D/g, "")}|${date}`), topic };
}

export type SheetSync = { rows: number; created: number; again: number; skipped: number; failed: number };

/** Reads one sheet and brings in every row not taken yet. A row that was already brought in some other way (the
 *  file import, the script in the sheet) is recognised by phone and time, and isn't counted twice. */
export async function syncTaxSheet(s: TaxSheet, now = new Date()): Promise<SheetSync> {
  // the minute round and a page opening can come together: one read of a sheet at a time
  const g = globalThis as { __taxSheetBusy?: Set<string> };
  const busy = (g.__taxSheetBusy ??= new Set());
  if (busy.has(s.id)) throw new TaxSheetError("הגיליון נקרא ממש עכשיו. עוד רגע זה יופיע");
  busy.add(s.id);
  try {
    const rows = await readSheet(s.doc, s.gid);
    const head = rows[0] ?? [];
    if (!head.some((h) => /טלפון|phone/i.test(h))) throw new TaxSheetError("לא מצאנו בגיליון עמודת טלפון. השורה הראשונה צריכה להיות שמות העמודות");
    const seenRow = await prisma.setting.findUnique({ where: { key: SEEN(s.id) } });
    const seen = new Set<string>(Array.isArray((seenRow?.value as { keys?: string[] })?.keys) ? (seenRow!.value as { keys: string[] }).keys : []);
    const out: SheetSync = { rows: rows.length - 1, created: 0, again: 0, skipped: 0, failed: 0 };
    for (const r of rows.slice(1)) {
      const row = sheetRow(head, r, s.platform);
      if (!row) {
        out.skipped++;
        continue;
      }
      if (seen.has(row.key)) continue;
      seen.add(row.key);
      const at = rowTime(row.body, now);
      // brought in already (same phone, same moment): nothing to add
      const phone = normalizePhone(Object.entries(row.body).find(([k]) => /טלפון|phone/i.test(k))?.[1]);
      if (phone && at) {
        const found = await prisma.taxLead.findUnique({ where: { phone }, select: { id: true, createdAt: true } });
        const near = (d: Date) => Math.abs(d.getTime() - at.getTime()) < 90_000;
        if (found && (near(found.createdAt) || (await prisma.taxNote.count({ where: { leadId: found.id, kind: "in", createdAt: { gte: new Date(at.getTime() - 90_000), lte: new Date(at.getTime() + 90_000) } } })) > 0)) {
          out.skipped++;
          continue;
        }
      }
      const res = await takeTaxLead(row.body, { at, by: s.label, topic: row.topic });
      if (!res.ok) out.failed++;
      else if (res.created) out.created++;
      else out.again++;
    }
    await prisma.setting.upsert({ where: { key: SEEN(s.id) }, update: { value: { keys: [...seen] } }, create: { key: SEEN(s.id), value: { keys: [...seen] } } });
    await patch(s.id, { syncedAt: now.toISOString(), triedAt: now.toISOString(), error: null, rows: out.rows, taken: (s.taken ?? 0) + out.created });
    return out;
  } catch (e) {
    if (!(e instanceof TaxSheetError && /ממש עכשיו/.test(e.message))) await patch(s.id, { triedAt: now.toISOString(), error: e instanceof Error ? e.message : String(e) });
    throw e;
  } finally {
    busy.delete(s.id);
  }
}

export async function addTaxSheet(url: string, label: string, platform: string): Promise<TaxSheet> {
  const p = parseSheetUrl(url);
  if (!p) throw new TaxSheetError("זה לא נראה כמו קישור לגיליון של Google Sheets");
  const all = await list();
  if (all.some((s) => s.doc === p.doc && s.gid === p.gid)) throw new TaxSheetError("הגיליון הזה כבר מחובר");
  if (all.length >= MAX_SHEETS) throw new TaxSheetError(`אפשר לחבר עד ${MAX_SHEETS} גיליונות`);
  // read it once now: a sheet that can't be read is said so here, not later
  const rows = await readSheet(p.doc, p.gid);
  if (!(rows[0] ?? []).some((h) => /טלפון|phone/i.test(h))) throw new TaxSheetError("לא מצאנו בגיליון עמודת טלפון. השורה הראשונה צריכה להיות שמות העמודות");
  const s: TaxSheet = {
    id: hash(`${p.doc}:${p.gid}:${Date.now()}`).slice(0, 10),
    doc: p.doc,
    gid: p.gid,
    label: label.trim().slice(0, 60) || "גיליון לידים",
    platform: platform.trim().slice(0, 40),
    addedAt: new Date().toISOString(),
    rows: rows.length - 1,
    taken: 0,
  };
  await saveList([...all, s]);
  return s;
}

export async function removeTaxSheet(id: string): Promise<void> {
  await saveList((await list()).filter((s) => s.id !== id));
  await prisma.setting.deleteMany({ where: { key: SEEN(id) } });
}

/** Every sheet, now. Errors are kept on the sheet and shown on the connect screen. */
export async function syncTaxSheets(now = new Date()): Promise<SheetSync> {
  const sum: SheetSync = { rows: 0, created: 0, again: 0, skipped: 0, failed: 0 };
  for (const s of await list()) {
    const r = await syncTaxSheet(s, now).catch(() => null);
    if (r) for (const k of Object.keys(sum) as (keyof SheetSync)[]) sum[k] += r[k];
  }
  return sum;
}

/** From the server's minute round and on opening the tax refunds: the sheets not read for a while. Never throws. */
export async function syncTaxSheetsIfStale(now = new Date()): Promise<void> {
  for (const s of await list()) {
    const last = s.triedAt ?? s.syncedAt;
    if (last && now.getTime() - new Date(last).getTime() < TAX_SHEETS_EVERY_MS) continue;
    await syncTaxSheet(s, now).catch(() => undefined);
  }
}
