// The tax refunds' ad account on Facebook: what each campaign spent, month by month, pulled into TaxCost.
// Connected with an access token that can read the account (ads_read): a system user's token from Business
// settings never expires. The token is kept sealed, and never leaves the server.
import { monthOf, monthRange, shiftMonth } from "./crm/campaigns";
import { prisma } from "./db";
import { metaConfig, openToken, sealToken } from "./meta";
import { createHmac } from "node:crypto";

const KEY = "tax.meta";
const PUSH_KEY = "tax.meta.pushedAt";
const GRAPH = "v23.0";
/** Opening the tax refunds pulls again when the last pull is older than this. */
export const TAX_META_STALE_MS = 30 * 60_000;

type Stored = { token: string; account?: string; accountName?: string; currency?: string; syncedAt?: string; triedAt?: string; error?: string | null };
export type TaxMetaState = { connected: boolean; account: string | null; accountName: string | null; currency: string | null; syncedAt: Date | null; error: string | null };
export type AdAccount = { id: string; name: string; currency: string; active: boolean };

async function stored(): Promise<Stored | null> {
  const r = await prisma.setting.findUnique({ where: { key: KEY } });
  const v = r?.value as Stored | undefined;
  return v && typeof v.token === "string" ? v : null;
}
async function save(v: Stored | null) {
  if (!v) await prisma.setting.deleteMany({ where: { key: KEY } });
  else await prisma.setting.upsert({ where: { key: KEY }, update: { value: v }, create: { key: KEY, value: v } });
}

export async function taxMetaState(): Promise<TaxMetaState> {
  const s = await stored();
  return {
    connected: !!s?.account,
    account: s?.account ?? null,
    accountName: s?.accountName ?? null,
    currency: s?.currency ?? null,
    syncedAt: s?.syncedAt ? new Date(s.syncedAt) : null,
    error: s?.error ?? null,
  };
}

export class TaxMetaError extends Error {}

type Page<T> = { data: T[]; paging?: { next?: string } };

/** A Graph API call. Without appsecret_proof first; if the app asks for one, again with it (when it is the system's own app). */
async function call<T>(path: string, token: string, params: Record<string, string> = {}): Promise<T> {
  const go = async (proof: string | null) => {
    const url = new URL(path.startsWith("https://") ? path : `https://graph.facebook.com/${GRAPH}/${path}`);
    if (!path.startsWith("https://")) {
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
      url.searchParams.set("access_token", token);
    }
    if (proof) url.searchParams.set("appsecret_proof", proof);
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    const data = (await res.json().catch(() => null)) as (T & { error?: { message?: string; code?: number } }) | null;
    if (!res.ok || !data || data.error) throw new TaxMetaError(explain(data?.error?.message, data?.error?.code));
    return data;
  };
  try {
    return await go(null);
  } catch (e) {
    const cfg = metaConfig();
    if (cfg && e instanceof TaxMetaError && /appsecret_proof/i.test(e.message)) return go(createHmac("sha256", cfg.appSecret).update(token).digest("hex"));
    throw e;
  }
}

function explain(msg?: string, code?: number): string {
  if (code === 190) return "פייסבוק לא מכיר את המפתח, או שפג תוקפו. צריך ליצור מפתח חדש ולהדביק אותו שוב";
  if (code === 200 || code === 10 || /permission/i.test(msg ?? "")) return "למפתח אין הרשאה לקרוא את חשבון המודעות (ads_read), או שהחשבון לא שויך למשתמש המערכת";
  if (code === 17 || code === 4 || code === 80004) return "פייסבוק ביקש להאט. ננסה שוב בעוד כמה דקות";
  return msg ? `פייסבוק ענה: ${msg}` : "פייסבוק לא ענה";
}

async function all<T>(path: string, token: string, params: Record<string, string>): Promise<T[]> {
  const out: T[] = [];
  let page = await call<Page<T>>(path, token, params);
  for (let i = 0; i < 50; i++) {
    out.push(...page.data);
    if (!page.paging?.next) break;
    page = await call<Page<T>>(page.paging.next, token);
  }
  return out;
}

/** The ad accounts the token can read. */
export async function listAdAccounts(token: string): Promise<AdAccount[]> {
  const rows = await all<{ account_id: string; name: string; currency: string; account_status: number }>("me/adaccounts", token, { fields: "account_id,name,currency,account_status", limit: "200" });
  return rows.map((a) => ({ id: a.account_id, name: a.name, currency: a.currency, active: a.account_status === 1 }));
}

/** Keep the token; the account is chosen after. */
export async function setTaxMetaToken(token: string): Promise<AdAccount[]> {
  const t = token.trim();
  if (t.length < 20 || /\s/.test(t)) throw new TaxMetaError("זה לא נראה כמו מפתח גישה של פייסבוק. מעתיקים את כל המפתח, בלי רווחים");
  const accounts = await listAdAccounts(t);
  if (!accounts.length) throw new TaxMetaError("המפתח עובד, אבל אין לו גישה לאף חשבון מודעות. בהגדרות העסק משייכים את חשבון המודעות של החזרי המס למשתמש המערכת");
  await save({ token: sealToken(t) });
  return accounts;
}

export async function taxMetaAccounts(): Promise<AdAccount[]> {
  const s = await stored();
  if (!s) return [];
  return listAdAccounts(openToken(s.token));
}

export async function setTaxMetaAccount(id: string): Promise<void> {
  const s = await stored();
  if (!s) throw new TaxMetaError("קודם מדביקים מפתח גישה");
  const acc = (await listAdAccounts(openToken(s.token))).find((a) => a.id === id);
  if (!acc) throw new TaxMetaError("החשבון הזה לא נמצא בין החשבונות של המפתח");
  await save({ token: s.token, account: acc.id, accountName: acc.name, currency: acc.currency });
}

export async function disconnectTaxMeta(): Promise<void> {
  await save(null);
}

export type SyncResult = { months: string[]; campaigns: number; total: number };

/**
 * What each campaign spent, per month, into TaxCost as "meta". The first pull goes back a year; later ones redo
 * this month and the one before (Facebook still corrects the last days). A campaign typed in by hand stays, unless
 * Facebook has a number for it in that month.
 */
export async function syncTaxMeta(now = new Date()): Promise<SyncResult> {
  const s = await stored();
  if (!s?.account) throw new TaxMetaError("חשבון המודעות עוד לא מחובר");
  const token = openToken(s.token);
  const thisMonth = monthOf(now);
  const first = s.syncedAt ? shiftMonth(thisMonth, -1) : shiftMonth(thisMonth, -11);
  const since = ymd(monthRange(first)[0]);
  const until = ymd(now);
  try {
    const rows = await all<{ campaign_name?: string; spend?: string; date_start: string }>(`act_${s.account}/insights`, token, {
      level: "campaign",
      fields: "campaign_name,spend",
      time_increment: "monthly",
      time_range: JSON.stringify({ since, until }),
      limit: "500",
    });
    const sums = new Map<string, number>(); // month|campaign → spend
    for (const r of rows) {
      const name = r.campaign_name?.trim();
      const spend = Number(r.spend);
      if (!name || !Number.isFinite(spend)) continue;
      const k = `${r.date_start.slice(0, 7)}|${name}`;
      sums.set(k, (sums.get(k) ?? 0) + spend);
    }
    const months: string[] = [];
    for (let m = first; m <= thisMonth; m = shiftMonth(m, 1)) months.push(m);
    const total = await putMetaCosts(months, sums);
    await save({ ...s, syncedAt: now.toISOString(), triedAt: now.toISOString(), error: null });
    return { months, campaigns: new Set([...sums.keys()].map((k) => k.slice(8))).size, total };
  } catch (e) {
    await save({ ...s, triedAt: now.toISOString(), error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

/**
 * Facebook's numbers for whole months into TaxCost: what Facebook no longer reports for those months goes, what was
 * typed by hand stays unless Facebook has a number for it. `sums` is "YYYY-MM|campaign" → spend. Returns the total.
 */
export async function putMetaCosts(months: string[], sums: Map<string, number>): Promise<number> {
  let total = 0;
  await prisma.$transaction(async (tx) => {
    await tx.taxCost.deleteMany({ where: { month: { in: months }, source: "meta" } });
    for (const [k, spend] of sums) {
      const [month, campaign] = [k.slice(0, 7), k.slice(8)];
      if (!months.includes(month)) continue;
      const amount = Math.round(spend);
      total += amount;
      await tx.taxCost.upsert({ where: { campaign_month: { campaign, month } }, update: { amount, source: "meta" }, create: { campaign, month, amount, source: "meta" } });
    }
  });
  return total;
}

/** Costs sent from outside (a daily pull through Claude's Facebook connection): kept as "meta", and said when. */
export async function takeMetaCosts(rows: { campaign: string; month: string; amount: number }[], months: string[], now = new Date()): Promise<{ total: number; campaigns: number }> {
  const sums = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.month}|${r.campaign}`;
    sums.set(k, (sums.get(k) ?? 0) + r.amount);
  }
  const total = await putMetaCosts(months, sums);
  await prisma.setting.upsert({ where: { key: PUSH_KEY }, update: { value: now.toISOString() }, create: { key: PUSH_KEY, value: now.toISOString() } });
  return { total, campaigns: new Set(rows.map((r) => r.campaign)).size };
}

/** When costs were last sent from outside, if ever. */
export async function metaCostsPushedAt(): Promise<Date | null> {
  const r = await prisma.setting.findUnique({ where: { key: PUSH_KEY } });
  return typeof r?.value === "string" ? new Date(r.value) : null;
}

/** On opening the tax refunds: pull again if it has been a while. Never throws; the error is kept and shown. */
export async function syncTaxMetaIfStale(now = new Date()): Promise<void> {
  const s = await stored();
  if (!s?.account) return;
  // after a failure too, not again on every page: the same while
  const last = s.triedAt ?? s.syncedAt;
  if (last && now.getTime() - new Date(last).getTime() < TAX_META_STALE_MS) return;
  await syncTaxMeta(now).catch(() => undefined);
}

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
