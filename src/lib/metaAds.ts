// Campaigns on Meta, run from the system: the ads connection (someone signs in with Facebook, or a system user's
// token is pasted), the ad accounts and pages it reaches, pictures and videos sent to an ad account, building a lead
// campaign from the wizard (lead form → campaign → ad set → ads), publishing, pausing and the daily budget, and the
// numbers, synced every hour. The requests themselves are built (and tested) in metaAdsSpec.ts.
import type { MetaAdAccount } from "@/generated/prisma/client";
import { prisma } from "./db";
import { graph, graphUpload, MetaError, metaConfig, openToken, pageForms, sealToken, subscribePage, tokenInfo, type GraphOptions, type GraphParams, type MetaConfig } from "./meta";
import { adParams, adsetParams, campaignParams, creativeParams, dayIn, formParams, leadsOf, spendToMinor, toMinor, type Wizard } from "./metaAdsSpec";

/** Something people can fix, in words they can read. */
export class AdsError extends Error {}

/** A failure as people read it: ours as it is, Meta's in Meta's own words. */
export function adsErrorText(e: unknown): string {
  if (e instanceof AdsError) return e.message;
  if (e instanceof MetaError) {
    if (e.status === 0) return "אין תשובה מפייסבוק כרגע. כדאי לנסות שוב בעוד דקה";
    if (e.code === 190) return "החיבור לחשבון המודעות פג או בוטל. צריך לחבר אותו מחדש בהגדרות הקמפיינים";
    if (e.code === 4 || e.code === 17 || e.code === 32 || e.code === 613 || e.code === 80004) return "פייסבוק מבקשים להאט. כדאי לנסות שוב בעוד כמה דקות";
    if (e.code === 10 || e.code === 200 || (e.code !== null && e.code > 200 && e.code < 300)) return `לחיבור אין הרשאה לפעולה הזו. פייסבוק: ${e.message}`;
    return `פייסבוק: ${e.title && !e.message.startsWith(e.title) ? `${e.title}. ` : ""}${e.message}`;
  }
  return "משהו השתבש מול פייסבוק";
}

// ---------------------------------------------------------------- the connection

export const ADS_KEY = "meta.ads";

type Stored = {
  /** sealed (see sealToken) */
  token: string;
  /** appsecret_proof goes only with a token of this app */
  proof: boolean;
  /** "login": signed in with Facebook here; "system": a system user's token, pasted */
  kind: "login" | "system";
  /** the person or system user the token belongs to */
  name: string | null;
  userId: string | null;
  appId: string | null;
  expiresAt: string | null;
  scopes: string[];
  byId: string | null;
  byName: string | null;
  at: string;
  /** the last failure that was about the connection itself (an expired token, a missing permission) */
  lastError: string | null;
};
export type AdsConnection = Omit<Stored, "token">;

/** The permissions campaigns are built with. A connection without some of them is kept, with a warning. */
export const ADS_NEEDED = ["ads_management", "pages_manage_ads", "pages_show_list", "pages_read_engagement", "leads_retrieval"];

async function readStored(): Promise<Stored | null> {
  const row = await prisma.setting.findUnique({ where: { key: ADS_KEY } });
  const v = row?.value as Partial<Stored> | null | undefined;
  return v && typeof v === "object" && typeof v.token === "string" ? (v as Stored) : null;
}

export async function adsConnection(): Promise<AdsConnection | null> {
  const s = await readStored();
  if (!s) return null;
  const { token: _sealed, ...rest } = s;
  void _sealed;
  return { ...rest, scopes: Array.isArray(rest.scopes) ? rest.scopes : [] };
}

export type AdsClient = { cfg: MetaConfig; token: string; opts: GraphOptions };

export async function adsClient(): Promise<AdsClient> {
  const cfg = metaConfig();
  if (!cfg) throw new AdsError("החיבור לפייסבוק עוד לא הוגדר במערכת (META_APP_ID ו-META_APP_SECRET)");
  const s = await readStored();
  if (!s) throw new AdsError("חשבון המודעות עוד לא חובר. מחברים אותו בהגדרות הקמפיינים");
  return { cfg, token: openToken(s.token), opts: { proof: s.proof } };
}

/** Keeps (or clears) a failure of the connection itself, for the settings screen. */
export async function noteAdsError(msg: string | null): Promise<void> {
  const s = await readStored();
  if (!s || s.lastError === msg) return;
  await prisma.setting.update({ where: { key: ADS_KEY }, data: { value: { ...s, lastError: msg } as never } });
}

/** Whose token it is, and whether appsecret_proof goes with it (only a token of this app takes it). */
export async function probeToken(cfg: MetaConfig, token: string): Promise<{ proof: boolean; appId: string | null; userId: string | null; expiresAt: Date | null; scopes: string[] }> {
  let info: Awaited<ReturnType<typeof tokenInfo>> | null = null;
  try {
    info = await tokenInfo(cfg, token);
  } catch {
    // a token made for another app can't be read with this app's token; the token itself is asked below
  }
  if (info) {
    if (!info.valid) throw new AdsError("הטוקן לא תקין או שפג תוקפו");
    return { proof: info.appId === cfg.appId, appId: info.appId, userId: info.userId, expiresAt: info.expiresAt, scopes: info.scopes };
  }
  for (const proof of [true, false]) {
    try {
      const me = await graph<{ id: string }>(cfg, "me", token, { fields: "id" }, "GET", { proof });
      return { proof, appId: null, userId: me.id, expiresAt: null, scopes: [] };
    } catch (e) {
      if (e instanceof MetaError && e.code === 190) throw new AdsError("הטוקן לא תקין או שפג תוקפו");
      if (!(e instanceof MetaError) || e.status === 0) throw e;
    }
  }
  throw new AdsError("פייסבוק לא קיבלו את הטוקן הזה");
}

/**
 * Connects the ad accounts a token reaches. `kind` says where the token came from: signing in with Facebook here,
 * or a system user's token pasted from Business Manager (recommended: it does not expire and belongs to no one person).
 */
export async function connectAds(token: string, kind: Stored["kind"], by: { id: string; name: string }): Promise<{ accounts: number; missing: string[]; name: string | null }> {
  const cfg = metaConfig();
  if (!cfg) throw new AdsError("החיבור לפייסבוק עוד לא הוגדר במערכת (META_APP_ID ו-META_APP_SECRET)");
  const t = token.trim();
  if (!/^[A-Za-z0-9|_.-]{20,1000}$/.test(t)) throw new AdsError("זה לא נראה כמו טוקן של פייסבוק");
  const p = await probeToken(cfg, t);
  const c: AdsClient = { cfg, token: t, opts: { proof: p.proof } };
  const me = await graph<{ id: string; name?: string }>(cfg, "me", t, { fields: "id,name" }, "GET", c.opts).catch(() => null);
  const accounts = await listAccounts(c);
  if (!accounts.length)
    throw new AdsError("החיבור הצליח, אבל אין לו גישה לאף חשבון מודעות. צריך לשייך את חשבון המודעות למשתמש (או למשתמש המערכת) ב-Business Manager, ואז לחבר שוב");
  const stored: Stored = {
    token: sealToken(t),
    proof: p.proof,
    kind,
    name: me?.name ?? null,
    userId: me?.id ?? p.userId,
    appId: p.appId,
    expiresAt: p.expiresAt?.toISOString() ?? null,
    scopes: p.scopes,
    byId: by.id,
    byName: by.name,
    at: new Date().toISOString(),
    lastError: null,
  };
  await prisma.setting.upsert({ where: { key: ADS_KEY }, create: { key: ADS_KEY, value: stored as never }, update: { value: stored as never } });
  await saveAccounts(accounts);
  return { accounts: accounts.length, missing: p.scopes.length ? ADS_NEEDED.filter((s) => !p.scopes.includes(s)) : [], name: stored.name };
}

/** Forgets the token. The campaigns and their numbers stay; nothing changes on Facebook. */
export async function disconnectAds(): Promise<void> {
  await prisma.setting.deleteMany({ where: { key: ADS_KEY } });
  await prisma.metaAdAccount.updateMany({ data: { active: false } });
}

// ---------------------------------------------------------------- reading lists

type Paged<T> = { data: T[]; paging?: { cursors?: { after?: string }; next?: string } };

/** Every page of a list, up to `max` pages. `complete` is false when the list was longer than that. */
async function paged<T>(c: AdsClient, path: string, params: GraphParams, max = 25): Promise<{ rows: T[]; complete: boolean }> {
  const rows: T[] = [];
  let after: string | undefined;
  for (let i = 0; i < max; i++) {
    const r = await graph<Paged<T>>(c.cfg, path, c.token, { ...params, ...(after ? { after } : {}) }, "GET", { ...c.opts, timeout: 60_000 });
    rows.push(...(r.data ?? []));
    after = r.paging?.next ? r.paging.cursors?.after : undefined;
    if (!after) return { rows, complete: true };
  }
  return { rows, complete: false };
}

// ---------------------------------------------------------------- ad accounts

type GraphAccount = { id: string; name?: string; currency?: string; timezone_name?: string; account_status?: number; business?: { id: string; name?: string } };

/** Meta's account_status in words. */
export const ACCOUNT_STATUS: Record<number, string> = {
  1: "פעיל",
  2: "מושבת",
  3: "יש חוב פתוח",
  7: "בבדיקה של פייסבוק",
  8: "ממתין לסגירת חשבון",
  9: "בתקופת חסד",
  100: "בסגירה",
  101: "סגור",
};
export const accountUsable = (status: number) => status === 1 || status === 9;

async function listAccounts(c: AdsClient): Promise<GraphAccount[]> {
  const r = await paged<GraphAccount>(c, "me/adaccounts", { fields: "id,name,currency,timezone_name,account_status,business{id,name}", limit: 100 }, 10);
  return r.rows.filter((a) => /^act_\d+$/.test(a.id));
}

async function saveAccounts(list: GraphAccount[]): Promise<void> {
  for (const a of list) {
    const data = { name: a.name || a.id, currency: (a.currency || "ILS").toUpperCase(), timezone: a.timezone_name ?? null, status: a.account_status ?? 1, business: a.business?.name ?? null, active: true };
    await prisma.metaAdAccount.upsert({ where: { id: a.id }, create: { id: a.id, ...data }, update: data });
  }
  await prisma.metaAdAccount.updateMany({ where: { id: { notIn: list.map((a) => a.id) } }, data: { active: false, isDefault: false } });
  // new campaigns are built in the default account: the only one, or the first that can run ads
  if (!(await prisma.metaAdAccount.count({ where: { isDefault: true, active: true } }))) {
    const first = await prisma.metaAdAccount.findFirst({ where: { active: true }, orderBy: [{ status: "asc" }, { name: "asc" }] });
    if (first) await prisma.metaAdAccount.update({ where: { id: first.id }, data: { isDefault: true } });
  }
}

/** Reads the ad accounts again (one was added to the connection, or taken away). */
export async function refreshAccounts(): Promise<number> {
  const list = await listAccounts(await adsClient());
  await saveAccounts(list);
  return list.length;
}

export async function setDefaultAccount(id: string): Promise<void> {
  const a = await prisma.metaAdAccount.findUnique({ where: { id } });
  if (!a || !a.active) throw new AdsError("חשבון המודעות לא נמצא בחיבור");
  await prisma.$transaction([prisma.metaAdAccount.updateMany({ data: { isDefault: false } }), prisma.metaAdAccount.update({ where: { id }, data: { isDefault: true } })]);
}

// ---------------------------------------------------------------- pages

export type AdPage = { id: string; name: string; leads: boolean };

/** The pages ads can run from: those the connection reaches, and the company's pages connected for leads (not suppliers'). */
export async function adPages(): Promise<AdPage[]> {
  const c = await adsClient();
  const connected = await prisma.metaPage.findMany({ where: { active: true, supplier: null }, select: { id: true, name: true } });
  const live = new Set(connected.map((p) => p.id));
  const found = new Map<string, AdPage>();
  const r = await paged<{ id: string; name?: string }>(c, "me/accounts", { fields: "id,name", limit: 100 }, 10);
  for (const p of r.rows) found.set(p.id, { id: p.id, name: p.name || `עמוד ${p.id}`, leads: live.has(p.id) });
  for (const p of connected) if (!found.has(p.id)) found.set(p.id, { id: p.id, name: p.name, leads: true });
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, "he"));
}

type PageAccess = { id: string; name: string; token: string; proof: boolean; instagramId: string | null; instagramName: string | null; tos: boolean | null };

/** The page's own token (forms are made with it), its Instagram account, and whether its Lead Ads terms were accepted. */
async function pageAccess(c: AdsClient, pageId: string): Promise<PageAccess> {
  if (!/^\d{1,30}$/.test(pageId)) throw new AdsError("העמוד לא נמצא");
  let name = "";
  let token: string | null = null;
  let proof = c.opts.proof !== false;
  try {
    const p = await graph<{ id: string; name?: string; access_token?: string }>(c.cfg, pageId, c.token, { fields: "id,name,access_token" }, "GET", c.opts);
    name = p.name ?? "";
    token = p.access_token ?? null;
  } catch (e) {
    if (!(e instanceof MetaError) || e.status === 0) throw e;
  }
  if (!token) {
    // a page connected for leads keeps a token of this app
    const row = await prisma.metaPage.findFirst({ where: { id: pageId, active: true, supplier: null } });
    if (row) {
      token = openToken(row.token);
      name = name || row.name;
      proof = true;
    }
  }
  if (!token) throw new AdsError("לחיבור אין גישה לעמוד הזה. צריך לתת לו גישה לעמוד ב-Business Manager, או לחבר את העמוד ללידים במסך הקליטה");
  const opts = { proof };
  const tos = await graph<{ leadgen_tos_accepted?: boolean }>(c.cfg, pageId, token, { fields: "leadgen_tos_accepted" }, "GET", opts)
    .then((r) => (typeof r.leadgen_tos_accepted === "boolean" ? r.leadgen_tos_accepted : null))
    .catch(() => null);
  const ig = await graph<{ instagram_business_account?: { id: string; username?: string } }>(c.cfg, pageId, token, { fields: "instagram_business_account{id,username}" }, "GET", opts)
    .then((r) => r.instagram_business_account ?? null)
    .catch(() => null);
  return { id: pageId, name: name || `עמוד ${pageId}`, token, proof, instagramId: ig?.id ?? null, instagramName: ig?.username ?? null, tos };
}

/** Where a page's admin accepts Facebook's terms for lead forms (once per page). */
export const leadTosUrl = (pageId: string) => `https://www.facebook.com/ads/leadgen/tos?page_id=${encodeURIComponent(pageId)}`;

export type PageDetails = { id: string; name: string; tos: boolean | null; instagram: string | null; leads: boolean; forms: { id: string; name: string }[] };

/** For the wizard, once a page is chosen: its lead forms, its Instagram account, and what is still missing. */
export async function pageDetails(pageId: string): Promise<PageDetails> {
  const c = await adsClient();
  const p = await pageAccess(c, pageId);
  const forms = await pageForms(c.cfg, p.id, p.token, { proof: p.proof }).catch(() => []);
  const leads = !!(await prisma.metaPage.count({ where: { id: p.id, active: true } }));
  return {
    id: p.id,
    name: p.name,
    tos: p.tos,
    instagram: p.instagramName ? `@${p.instagramName}` : p.instagramId ? "מחובר" : null,
    leads,
    forms: forms.filter((f) => !f.status || f.status === "ACTIVE").map((f) => ({ id: f.id, name: f.name })),
  };
}

/**
 * Leads from the campaign's form come into the system: the page is connected for leads (if it isn't yet) and
 * subscribed to this app's webhook. Possible only with a token of this app; otherwise the page is connected from
 * the intake screen. Returns a warning for the person, or null.
 */
async function ensureLeadPage(c: AdsClient, p: PageAccess, byId: string): Promise<string | null> {
  const row = await prisma.metaPage.findUnique({ where: { id: p.id } });
  if (row?.active) return null;
  if (!p.proof) return `העמוד ״${p.name}״ עוד לא מחובר לקליטת לידים. כדי שהלידים מהקמפיין ייכנסו למערכת, צריך לחבר אותו במסך הקליטה`;
  let lastError: string | null = null;
  try {
    await subscribePage(c.cfg, p.id, p.token, { proof: p.proof });
  } catch (e) {
    lastError = `לא הצלחנו להירשם ללידים של העמוד: ${e instanceof Error ? e.message : ""}`.slice(0, 300);
  }
  await prisma.metaPage.upsert({
    where: { id: p.id },
    create: { id: p.id, name: p.name, token: sealToken(p.token), connectedById: byId, lastError },
    update: { name: p.name, token: sealToken(p.token), active: true, connectedById: byId, connectedAt: new Date(), lastError, supplier: null, source: null, projectId: null, inviteId: null },
  });
  return lastError ? `העמוד חובר לקליטת לידים, אבל ההרשמה ללידים שלו לא הצליחה. אפשר לחבר אותו מחדש במסך הקליטה` : null;
}

// ---------------------------------------------------------------- pictures and videos

export const IMAGE_TYPES = ["image/jpeg", "image/png"];
export const VIDEO_TYPES = ["video/mp4", "video/quicktime"];
export const MAX_IMAGE = 30 * 1024 * 1024;
export const MAX_VIDEO = 200 * 1024 * 1024;

async function usableAccount(accountId: string): Promise<MetaAdAccount> {
  const a = /^act_\d+$/.test(accountId) ? await prisma.metaAdAccount.findUnique({ where: { id: accountId } }) : null;
  if (!a || !a.active) throw new AdsError("חשבון המודעות לא נמצא בחיבור");
  return a;
}

/** A picture to the ad account's library. The hash is what an ad uses; the address is only for showing it here. */
export async function uploadImage(accountId: string, file: Blob, name: string): Promise<{ hash: string; url: string | null }> {
  const c = await adsClient();
  const a = await usableAccount(accountId);
  const r = await graphUpload<{ images?: Record<string, { hash?: string; url?: string }> }>(c.cfg, `${a.id}/adimages`, c.token, {}, { field: "filename", blob: file, name: name || "image.jpg" }, { ...c.opts, timeout: 120_000 });
  const img = Object.values(r.images ?? {})[0];
  if (!img?.hash) throw new AdsError("התמונה לא עלתה לפייסבוק");
  return { hash: img.hash, url: img.url ?? null };
}

/** A video to the ad account. Meta processes it for a while; videoState says when it is ready and gives its picture. */
export async function uploadVideo(accountId: string, file: Blob, name: string): Promise<{ videoId: string }> {
  const c = await adsClient();
  const a = await usableAccount(accountId);
  const r = await graphUpload<{ id?: string }>(c.cfg, `${a.id}/advideos`, c.token, { name: name || "video.mp4" }, { field: "source", blob: file, name: name || "video.mp4" }, { ...c.opts, timeout: 600_000 });
  if (!r.id) throw new AdsError("הסרטון לא עלה לפייסבוק");
  return { videoId: r.id };
}

export type VideoState = { ready: boolean; failed: boolean; thumb: string | null; progress: number | null };

async function videoStateWith(c: AdsClient, videoId: string): Promise<VideoState> {
  if (!/^\d{1,30}$/.test(videoId)) throw new AdsError("הסרטון לא נמצא");
  const r = await graph<{ status?: { video_status?: string; processing_progress?: number }; picture?: string; thumbnails?: { data?: { uri: string; is_preferred?: boolean }[] } }>(
    c.cfg,
    videoId,
    c.token,
    { fields: "status,picture,thumbnails{uri,is_preferred}" },
    "GET",
    c.opts,
  );
  const thumbs = r.thumbnails?.data ?? [];
  const thumb = (thumbs.find((t) => t.is_preferred) ?? thumbs[0])?.uri ?? r.picture ?? null;
  const st = r.status?.video_status;
  return { ready: st === "ready" || (!st && !!thumb), failed: st === "error", thumb, progress: r.status?.processing_progress ?? null };
}

export async function videoState(videoId: string): Promise<VideoState> {
  return videoStateWith(await adsClient(), videoId);
}

// ---------------------------------------------------------------- places

export type City = { key: string; name: string; region: string | null };

/** Cities in Israel by name, as Meta's targeting knows them. */
export async function searchCities(q: string): Promise<City[]> {
  const term = q.trim().slice(0, 60);
  if (term.length < 2) return [];
  const c = await adsClient();
  const r = await graph<{ data?: { key: string; name: string; type?: string; region?: string; country_code?: string }[] }>(
    c.cfg,
    "search",
    c.token,
    { type: "adgeolocation", location_types: ["city"], q: term, country_code: "IL", locale: "he_IL", limit: 12 },
    "GET",
    c.opts,
  );
  return (r.data ?? []).filter((d) => (!d.type || d.type === "city") && (!d.country_code || d.country_code === "IL")).map((d) => ({ key: String(d.key), name: d.name, region: d.region ?? null }));
}

// ---------------------------------------------------------------- building a campaign

export type BuildResult = { campaignId: string; warnings: string[] };

const POST = (c: AdsClient) => ({ ...c.opts, timeout: 60_000 });

/**
 * Builds the whole campaign on Meta from the wizard: the lead form (or an existing one), the campaign (paused), its
 * ad set and its ads. Nothing runs until someone publishes it. If a step fails, what was made is removed again
 * (the campaign, with its ad set and ads; a new form is archived, since forms can't be deleted).
 * `datasetId` is the CRM dataset the stages are sent to; conversion leads need it.
 */
export async function buildCampaign(w: Wizard, by: { id: string; name: string }, opts: { datasetId: string | null }): Promise<BuildResult> {
  const c = await adsClient();
  const account = await usableAccount(w.accountId);
  if (!accountUsable(account.status)) throw new AdsError(`חשבון המודעות ״${account.name}״ לא יכול להריץ מודעות כרגע (${ACCOUNT_STATUS[account.status] ?? account.status})`);
  const project = await prisma.project.findUnique({ where: { id: w.projectId }, select: { id: true, name: true } });
  if (!project) throw new AdsError("הפרויקט לא נמצא");
  if (w.budget.goal === "QUALITY_LEAD" && !opts.datasetId)
    throw new AdsError("כדי לבקש מפייסבוק לידים שמגיעים לפגישות, צריך קודם לחבר את שליחת תוצאות הטיפול לפייסבוק (בהגדרות הקמפיינים)");
  const page = await pageAccess(c, w.pageId);
  if (w.form.mode === "new" && page.tos === false) throw new AdsError(`צריך לאשר פעם אחת את התנאים של פייסבוק לטופסי לידים בעמוד ״${page.name}״ (הקישור מופיע באשף), ואז לנסות שוב`);

  // a video ad shows a picture until it plays; Meta makes one while it processes the video
  const ads: Wizard["ads"] = [];
  for (const ad of w.ads) {
    if (ad.media.kind === "video" && !ad.media.thumb) {
      const v = await videoStateWith(c, ad.media.videoId);
      if (v.failed) throw new AdsError("פייסבוק לא הצליחו לעבד את אחד הסרטונים. כדאי להעלות אותו שוב");
      if (!v.thumb) throw new AdsError("אחד הסרטונים עוד בעיבוד אצל פייסבוק. כדאי לחכות דקה ולנסות שוב");
      ads.push({ ...ad, media: { ...ad.media, thumb: v.thumb } });
    } else ads.push(ad);
  }

  const warnings: string[] = [];
  let formId: string | null = null;
  let formName: string | null = null;
  let newForm = false;
  let campaignId: string | null = null;
  try {
    if (w.form.mode === "existing") {
      formId = w.form.formId;
      const f = await graph<{ id: string; name?: string; status?: string; page?: { id: string } }>(c.cfg, formId, page.token, { fields: "id,name,status,page" }, "GET", { proof: page.proof }).catch(() => null);
      if (f?.page?.id && f.page.id !== page.id) throw new AdsError("הטופס שנבחר שייך לעמוד אחר");
      if (f?.status && f.status !== "ACTIVE") throw new AdsError("הטופס שנבחר לא פעיל (אולי הועבר לארכיון)");
      formName = f?.name ?? null;
    } else {
      formId = (await graph<{ id: string }>(c.cfg, `${page.id}/leadgen_forms`, page.token, formParams(w.form), "POST", { proof: page.proof, timeout: 60_000 })).id;
      formName = w.form.name;
      newForm = true;
    }
    campaignId = (await graph<{ id: string }>(c.cfg, `${account.id}/campaigns`, c.token, campaignParams(w, account.currency), "POST", POST(c))).id;
    const adsetId = (await graph<{ id: string }>(c.cfg, `${account.id}/adsets`, c.token, adsetParams(w, { campaignId, datasetId: opts.datasetId }), "POST", POST(c))).id;

    let instagramId = page.instagramId;
    const made: { id: string; creativeId: string; name: string; ad: Wizard["ads"][number] }[] = [];
    for (const [i, ad] of ads.entries()) {
      const name = ads.length > 1 ? `${w.name} | מודעה ${i + 1}` : `${w.name} | מודעה`;
      const creative = async (ig: string | null) =>
        (await graph<{ id: string }>(c.cfg, `${account.id}/adcreatives`, c.token, creativeParams(ad, { name, pageId: page.id, formId: formId as string, cta: w.cta, instagramId: ig }), "POST", POST(c))).id;
      let creativeId: string;
      try {
        creativeId = await creative(instagramId);
      } catch (e) {
        if (!instagramId || !(e instanceof MetaError) || e.status === 0) throw e;
        // the page's Instagram account isn't open to this ad account: on Instagram the ads show with the page's name and picture
        creativeId = await creative(null);
        instagramId = null;
        warnings.push("חשבון האינסטגרם של העמוד לא משויך לחשבון המודעות, ולכן באינסטגרם המודעות יופיעו בשם ובתמונה של עמוד הפייסבוק");
      }
      const id = (await graph<{ id: string }>(c.cfg, `${account.id}/ads`, c.token, adParams({ name, adsetId, creativeId }), "POST", POST(c))).id;
      made.push({ id, creativeId, name, ad });
    }

    const leadWarning = await ensureLeadPage(c, page, by.id).catch((e) => {
      console.error("[meta-ads] connecting the page for leads failed", e);
      return `העמוד ״${page.name}״ לא חובר לקליטת לידים. כדאי לחבר אותו במסך הקליטה`;
    });
    if (leadWarning) warnings.push(leadWarning);
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      // the form's leads come to the campaign's project (an existing form keeps a project it already has)
      if (await tx.metaPage.count({ where: { id: page.id } })) {
        await tx.metaForm.upsert({ where: { id: formId as string }, create: { id: formId as string, pageId: page.id, name: formName || `טופס ${formId}`, projectId: project.id }, update: {} });
        await tx.metaForm.updateMany({ where: { id: formId as string, projectId: null }, data: { projectId: project.id } });
      }
      // what only the system knows about the campaign. The hourly sync may have found the campaign (and its ads)
      // on Meta while it was being built: then these are added to what it saved
      const own = { projectId: project.id, builtById: by.id, adsetId, formId, pageId: page.id, goal: w.budget.goal };
      await tx.metaCampaign.upsert({
        where: { id: campaignId as string },
        create: {
          id: campaignId as string,
          accountId: account.id,
          name: w.name,
          objective: "OUTCOME_LEADS",
          status: "PAUSED",
          effective: "PAUSED",
          dailyBudget: toMinor(w.budget.daily, account.currency),
          startAt: w.budget.start ? new Date(w.budget.start) : null,
          endAt: w.budget.end ? new Date(w.budget.end) : null,
          metaCreatedAt: now,
          syncedAt: now,
          ...own,
        },
        update: own,
      });
      for (const m of made) {
        await tx.metaAd.upsert({
          where: { id: m.id },
          create: {
            id: m.id,
            campaignId: campaignId as string,
            adsetId,
            name: m.name,
            status: "ACTIVE",
            effective: "CAMPAIGN_PAUSED",
            creativeId: m.creativeId,
            thumb: m.ad.media.kind === "image" ? (m.ad.media.url ?? null) : (m.ad.media.thumb ?? null),
            body: m.ad.text,
            title: m.ad.title,
            syncedAt: now,
          },
          update: {},
        });
      }
    });
    return { campaignId, warnings };
  } catch (e) {
    if (campaignId) await graph(c.cfg, campaignId, c.token, {}, "DELETE", c.opts).catch((err) => console.error("[meta-ads] could not remove a half-built campaign", campaignId, err));
    if (newForm && formId) await graph(c.cfg, formId, page.token, { status: "ARCHIVED" }, "POST", { proof: page.proof }).catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------- running it

async function knownCampaign(id: string) {
  const row = /^\d{1,30}$/.test(id) ? await prisma.metaCampaign.findUnique({ where: { id }, include: { account: true } }) : null;
  if (!row) throw new AdsError("הקמפיין לא נמצא");
  return row;
}

/** Publishes (ACTIVE) or pauses a campaign. Its ad set and ads, when built here, are already on. */
export async function setCampaignStatus(id: string, status: "ACTIVE" | "PAUSED", by: { id: string }): Promise<{ effective: string }> {
  const c = await adsClient();
  const row = await knownCampaign(id);
  if (status === "ACTIVE" && !accountUsable(row.account.status)) throw new AdsError(`חשבון המודעות ״${row.account.name}״ לא יכול להריץ מודעות כרגע (${ACCOUNT_STATUS[row.account.status] ?? row.account.status})`);
  await graph(c.cfg, id, c.token, { status }, "POST", POST(c));
  const now = await graph<{ status?: string; effective_status?: string }>(c.cfg, id, c.token, { fields: "status,effective_status" }, "GET", c.opts).catch(() => null);
  const effective = now?.effective_status ?? status;
  await prisma.metaCampaign.update({
    where: { id },
    data: { status, effective, syncedAt: new Date(), ...(status === "ACTIVE" && !row.publishedAt ? { publishedAt: new Date(), publishedById: by.id } : {}) },
  });
  if (status === "ACTIVE") await prisma.metaAd.updateMany({ where: { campaignId: id, effective: "CAMPAIGN_PAUSED" }, data: { effective: "PENDING_REVIEW" } });
  return { effective };
}

/** The campaign's daily budget, in the account's currency (₪120, not 12000). */
export async function setCampaignBudget(id: string, daily: number): Promise<number> {
  const c = await adsClient();
  const row = await knownCampaign(id);
  if (row.dailyBudget === null) throw new AdsError("התקציב של הקמפיין הזה מוגדר בקבוצות המודעות שלו, ולכן משנים אותו במנהל המודעות של פייסבוק");
  if (!Number.isFinite(daily) || daily < 1 || daily > 1_000_000) throw new AdsError("התקציב היומי לא תקין");
  const minor = toMinor(daily, row.account.currency);
  await graph(c.cfg, id, c.token, { daily_budget: minor }, "POST", POST(c));
  await prisma.metaCampaign.update({ where: { id }, data: { dailyBudget: minor } });
  return minor;
}

/** Which project the campaign's leads belong to (for campaigns made in Ads Manager, and for the reports). */
export async function setCampaignProject(id: string, projectId: string | null): Promise<void> {
  await knownCampaign(id);
  if (projectId && !(await prisma.project.count({ where: { id: projectId } }))) throw new AdsError("הפרויקט לא נמצא");
  await prisma.metaCampaign.update({ where: { id }, data: { projectId } });
}

// ---------------------------------------------------------------- syncing

const CAMPAIGN_LIVE = ["ACTIVE", "PAUSED", "IN_PROCESS", "WITH_ISSUES"];
const AD_LIVE = ["ACTIVE", "PAUSED", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES"];
const int = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v ?? NaN);
  return Number.isFinite(n) ? Math.round(n) : null;
};
const when = (v: string | undefined | null) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

type GraphCampaign = {
  id: string;
  name?: string;
  objective?: string;
  status?: string;
  effective_status?: string;
  daily_budget?: string;
  lifetime_budget?: string;
  created_time?: string;
  start_time?: string;
  stop_time?: string;
};
type GraphAd = {
  id: string;
  name?: string;
  campaign_id?: string;
  adset_id?: string;
  status?: string;
  effective_status?: string;
  creative?: { id: string; thumbnail_url?: string; image_url?: string; body?: string; title?: string };
};
type GraphInsight = { ad_id?: string; campaign_id?: string; spend?: string; impressions?: string; clicks?: string; actions?: { action_type?: string; value?: string }[]; date_start?: string };

/**
 * One ad account: its campaigns and ads as they are on Meta, and the daily numbers of each ad (the last week, or
 * `days` back; 90 days the first time). Campaigns gone from the account are kept, marked archived, for their history.
 */
export async function syncAccount(c: AdsClient, account: MetaAdAccount, opts: { days?: number } = {}): Promise<{ campaigns: number; ads: number; rows: number }> {
  const now = new Date();
  const camps = await paged<GraphCampaign>(c, `${account.id}/campaigns`, {
    fields: "id,name,objective,status,effective_status,daily_budget,lifetime_budget,created_time,start_time,stop_time",
    effective_status: CAMPAIGN_LIVE,
    limit: 200,
  });
  for (const k of camps.rows) {
    const data = {
      name: k.name || k.id,
      objective: k.objective ?? null,
      status: k.status ?? "PAUSED",
      effective: k.effective_status ?? null,
      dailyBudget: int(k.daily_budget) || null,
      lifetimeBudget: int(k.lifetime_budget) || null,
      startAt: when(k.start_time),
      endAt: when(k.stop_time),
      syncedAt: now,
    };
    await prisma.metaCampaign.upsert({ where: { id: k.id }, create: { id: k.id, accountId: account.id, metaCreatedAt: when(k.created_time), ...data }, update: { accountId: account.id, ...data } });
  }
  // gone from Meta: only what was there before this sync started (a campaign built meanwhile is newer)
  if (camps.complete)
    await prisma.metaCampaign.updateMany({
      where: { accountId: account.id, id: { notIn: camps.rows.map((k) => k.id) }, status: { notIn: ["ARCHIVED", "DELETED"] }, OR: [{ syncedAt: null }, { syncedAt: { lt: now } }] },
      data: { status: "ARCHIVED", effective: "ARCHIVED", syncedAt: now },
    });

  const known = new Set((await prisma.metaCampaign.findMany({ where: { accountId: account.id }, select: { id: true } })).map((k) => k.id));
  const ads = await paged<GraphAd>(c, `${account.id}/ads`, {
    fields: "id,name,campaign_id,adset_id,status,effective_status,creative{id,thumbnail_url,image_url,body,title}",
    effective_status: AD_LIVE,
    limit: 200,
  });
  let adCount = 0;
  for (const a of ads.rows) {
    if (!a.campaign_id || !known.has(a.campaign_id)) continue;
    adCount++;
    const cr = a.creative;
    const data = {
      campaignId: a.campaign_id,
      adsetId: a.adset_id ?? null,
      name: a.name || a.id,
      status: a.status ?? "PAUSED",
      effective: a.effective_status ?? null,
      creativeId: cr?.id ?? null,
      // Meta's picture addresses expire after a while; each sync brings fresh ones
      ...(cr?.image_url || cr?.thumbnail_url ? { thumb: cr.image_url || cr.thumbnail_url } : {}),
      ...(cr?.body ? { body: cr.body } : {}),
      ...(cr?.title ? { title: cr.title } : {}),
      syncedAt: now,
    };
    await prisma.metaAd.upsert({ where: { id: a.id }, create: { id: a.id, ...data }, update: data });
  }
  if (ads.complete)
    await prisma.metaAd.updateMany({
      where: { campaign: { accountId: account.id }, id: { notIn: ads.rows.map((a) => a.id) }, status: { notIn: ["ARCHIVED", "DELETED"] }, OR: [{ syncedAt: null }, { syncedAt: { lt: now } }] },
      data: { status: "ARCHIVED", effective: "ARCHIVED", syncedAt: now },
    });

  const days = opts.days ?? (account.lastSyncAt ? 7 : 90);
  const since = dayIn(account.timezone, new Date(now.getTime() - days * 86_400_000));
  const until = dayIn(account.timezone, now);
  const insights = await paged<GraphInsight>(
    c,
    `${account.id}/insights`,
    {
      level: "ad",
      time_increment: 1,
      time_range: { since, until },
      fields: "ad_id,campaign_id,spend,impressions,clicks,actions",
      // the same counting as Ads Manager
      use_unified_attribution_setting: true,
      limit: 500,
    },
    60,
  );
  let rows = 0;
  for (const r of insights.rows) {
    if (!r.ad_id || !r.campaign_id || !r.date_start || !/^\d{4}-\d{2}-\d{2}$/.test(r.date_start)) continue;
    rows++;
    const date = new Date(`${r.date_start}T00:00:00Z`);
    const data = {
      campaignId: r.campaign_id,
      accountId: account.id,
      spend: spendToMinor(r.spend, account.currency),
      impressions: int(r.impressions) ?? 0,
      clicks: int(r.clicks) ?? 0,
      leads: leadsOf(r.actions),
    };
    await prisma.metaAdDay.upsert({ where: { adId_date: { adId: r.ad_id, date } }, create: { adId: r.ad_id, date, ...data }, update: data });
  }

  // leads that came in before their ad was known get their campaign now
  await prisma.$executeRaw`UPDATE "Inquiry" i SET "metaCampaignId" = a."campaignId" FROM "MetaAd" a WHERE i."metaAdId" = a.id AND i."metaCampaignId" IS NULL`;
  await prisma.metaAdAccount.update({ where: { id: account.id }, data: { lastSyncAt: now, lastError: null } });
  return { campaigns: camps.rows.length, ads: adCount, rows };
}

/** Every active ad account. A failing account keeps its error for the screens; the others go on. */
export async function syncAll(opts: { days?: number } = {}): Promise<{ accounts: number; failed: number; error: string | null }> {
  const out = { accounts: 0, failed: 0, error: null as string | null };
  let c: AdsClient;
  try {
    c = await adsClient();
  } catch (e) {
    if (e instanceof AdsError) return { ...out, error: e.message };
    throw e;
  }
  const accounts = await prisma.metaAdAccount.findMany({ where: { active: true }, orderBy: { name: "asc" } });
  for (const a of accounts) {
    try {
      await syncAccount(c, a, opts);
      out.accounts++;
    } catch (e) {
      out.failed++;
      const msg = adsErrorText(e).slice(0, 300);
      out.error = msg;
      await prisma.metaAdAccount.update({ where: { id: a.id }, data: { lastError: msg } }).catch(() => {});
      console.error("[meta-ads] sync failed for", a.id, e);
      // the token itself stopped working: no point asking about the other accounts
      if (e instanceof MetaError && e.code === 190) {
        await noteAdsError(msg);
        return out;
      }
    }
  }
  if (out.accounts) await noteAdsError(null);
  return out;
}
