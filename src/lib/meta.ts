// Facebook and Instagram Lead Ads, straight from Meta: the app's settings, signing in to connect a page, the
// webhook's checks, and the Graph API calls that read a lead. Nothing here touches our database; metaLeads.ts does.
//
// Railway variables (set by whoever creates the Meta app; see docs/META_SETUP.md):
//   META_APP_ID, META_APP_SECRET      the Meta app
//   META_LOGIN_CONFIG_ID              a "Facebook Login for Business" configuration (optional: without it, permissions are asked by name)
//   META_GRAPH_VERSION                optional, e.g. "v27.0" (Meta retires each Marketing API version about a year after it comes out)
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { appBaseURL } from "./auth";

/** What the system asks for when a page is connected: list the pages, subscribe one to leads, and read its leads. */
export const META_PERMISSIONS = ["pages_show_list", "pages_read_engagement", "pages_manage_metadata", "pages_manage_ads", "leads_retrieval"];

export type MetaConfig = { appId: string; appSecret: string; configId: string | null; graph: string };

export function metaConfig(): MetaConfig | null {
  const appId = process.env.META_APP_ID?.trim();
  const appSecret = process.env.META_APP_SECRET?.trim();
  if (!appId || !appSecret) return null;
  const v = process.env.META_GRAPH_VERSION?.trim();
  return { appId, appSecret, configId: process.env.META_LOGIN_CONFIG_ID?.trim() || null, graph: v && /^v\d+\.\d+$/.test(v) ? v : GRAPH_VERSION };
}

/** The Graph API version used unless META_GRAPH_VERSION says otherwise. v27.0 came out on November 4, 2026. */
export const GRAPH_VERSION = "v27.0";

/**
 * Where the Graph API is. Always Facebook's, except in local tests, where META_GRAPH_URL can point at a stand-in
 * on this machine (http://localhost:<port>); any other address is ignored.
 */
export function graphBase(): string {
  const local = process.env.META_GRAPH_URL?.trim();
  if (local && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(local)) return local;
  return "https://graph.facebook.com";
}

/** The addresses Meta needs, to be entered in the app's settings. */
export function metaUrls() {
  const base = appBaseURL();
  return { webhook: `${base}/api/meta/webhook`, callback: `${base}/api/meta/callback`, privacy: `${base}/privacy`, deletion: `${base}/data-deletion`, domain: new URL(base).host };
}

const secret = () => process.env.BETTER_AUTH_SECRET || "";

/** The word Meta sends back when the webhook is set up. Made from the system's own secret, so nothing else to keep. */
export function metaVerifyToken(): string {
  return createHmac("sha256", secret()).update("meta-webhook-verify").digest("hex").slice(0, 32);
}

// ---------------------------------------------------------------- page tokens, encrypted at rest

const key = () => createHash("sha256").update(secret() + ":meta-page-token").digest();

export function sealToken(token: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([c.update(token, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function openToken(sealed: string): string {
  const [v, iv, tag, data] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("not a sealed token");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
}

// ---------------------------------------------------------------- the webhook

/** Meta signs each delivery with the app secret: "sha256=<hex>" over the raw body. */
export function signatureOk(raw: string, header: string | null, appSecret: string): boolean {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header?.trim() ?? "");
  if (!m) return false;
  const want = createHmac("sha256", appSecret).update(raw, "utf8").digest();
  const got = Buffer.from(m[1], "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

export type LeadgenChange = { leadgenId: string; pageId: string; formId: string | null; createdTime: number | null };

/** The new leads in a webhook delivery. The delivery only says a lead exists; its details are read separately. */
export function leadgenChanges(body: unknown): LeadgenChange[] {
  const out: LeadgenChange[] = [];
  const b = body as { object?: string; entry?: { id?: string; changes?: { field?: string; value?: Record<string, unknown> }[] }[] };
  if (b?.object !== "page" || !Array.isArray(b.entry)) return out;
  for (const e of b.entry) {
    for (const c of Array.isArray(e?.changes) ? e.changes : []) {
      if (c?.field !== "leadgen" || !c.value) continue;
      const v = c.value;
      const leadgenId = String(v.leadgen_id ?? "");
      const pageId = String(v.page_id ?? e.id ?? "");
      if (!/^\d+$/.test(leadgenId) || !/^\d+$/.test(pageId)) continue;
      out.push({ leadgenId, pageId, formId: v.form_id ? String(v.form_id) : null, createdTime: typeof v.created_time === "number" ? v.created_time : null });
    }
  }
  return out;
}

// ---------------------------------------------------------------- the Graph API

/** What Meta says went wrong. message is the text meant for people when Meta gives one (error_user_msg). */
export class MetaError extends Error {
  code: number | null;
  subcode: number | null;
  /** Meta's title for the person, when it gives one (error_user_title) */
  title: string | null;
  /** fbtrace_id, for Meta's support */
  trace: string | null;
  /** the HTTP status; 0 when Facebook could not be reached */
  status: number;
  constructor(message: string, code: number | null = null, more: { subcode?: number | null; title?: string | null; trace?: string | null; status?: number } = {}) {
    super(message);
    this.code = code;
    this.subcode = more.subcode ?? null;
    this.title = more.title ?? null;
    this.trace = more.trace ?? null;
    this.status = more.status ?? 0;
  }
}

const proof = (token: string, appSecret: string) => createHmac("sha256", appSecret).update(token).digest("hex");

/** A parameter's value as Meta reads it: objects and lists as JSON, the rest as text. Empty values are left out. */
export type GraphParams = Record<string, string | number | boolean | object | null | undefined>;
function formOf(params: GraphParams): URLSearchParams {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    q.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  return q;
}

type MetaErrorBody = { message?: string; code?: number; error_subcode?: number; error_user_title?: string; error_user_msg?: string; fbtrace_id?: string };

export function metaErrorOf(e: MetaErrorBody | null | undefined, status: number): MetaError {
  const msg = e?.error_user_msg?.trim() || e?.message?.trim() || `Facebook answered ${status}`;
  return new MetaError(msg, e?.code ?? null, { subcode: e?.error_subcode ?? null, title: e?.error_user_title?.trim() || null, trace: e?.fbtrace_id ?? null, status });
}

export type GraphOptions = {
  /** false for a token of another app (for example one made in Events Manager): appsecret_proof is only for this app's tokens */
  proof?: boolean;
  timeout?: number;
};

export async function graph<T>(cfg: MetaConfig, path: string, token: string | null, params: GraphParams = {}, method: "GET" | "POST" | "DELETE" = "GET", opts: GraphOptions = {}): Promise<T> {
  const url = new URL(`${graphBase()}/${cfg.graph}/${path.replace(/^\//, "")}`);
  const q = formOf(params);
  if (token) {
    q.set("access_token", token);
    if (opts.proof !== false) q.set("appsecret_proof", proof(token, cfg.appSecret));
  }
  const signal = AbortSignal.timeout(opts.timeout ?? 15_000);
  let res: Response;
  try {
    if (method === "GET") {
      url.search = q.toString();
      res = await fetch(url, { cache: "no-store", signal });
    } else {
      res = await fetch(url, { method, body: q, cache: "no-store", signal });
    }
  } catch (e) {
    throw new MetaError(e instanceof Error && e.name === "TimeoutError" ? "Facebook did not answer in time" : "Could not reach Facebook", null, { status: 0 });
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: MetaErrorBody }) | null;
  if (!res.ok || !data || data.error) throw metaErrorOf(data?.error, res.status);
  return data;
}

/** A file to Meta (a video to an ad account), as multipart form data. */
export async function graphUpload<T>(cfg: MetaConfig, path: string, token: string, fields: Record<string, string>, file: { field: string; blob: Blob; name: string }, opts: GraphOptions = {}): Promise<T> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  fd.set("access_token", token);
  if (opts.proof !== false) fd.set("appsecret_proof", proof(token, cfg.appSecret));
  fd.set(file.field, file.blob, file.name);
  let res: Response;
  try {
    res = await fetch(`${graphBase()}/${cfg.graph}/${path.replace(/^\//, "")}`, { method: "POST", body: fd, cache: "no-store", signal: AbortSignal.timeout(opts.timeout ?? 300_000) });
  } catch (e) {
    throw new MetaError(e instanceof Error && e.name === "TimeoutError" ? "Facebook did not answer in time" : "Could not reach Facebook", null, { status: 0 });
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: MetaErrorBody }) | null;
  if (!res.ok || !data || data.error) throw metaErrorOf(data?.error, res.status);
  return data;
}

/** Where people sign in to Facebook to connect pages. */
export function loginUrl(cfg: MetaConfig, state: string): string {
  const q = new URLSearchParams({ client_id: cfg.appId, redirect_uri: metaUrls().callback, state, response_type: "code" });
  if (cfg.configId) q.set("config_id", cfg.configId);
  else q.set("scope", META_PERMISSIONS.join(","));
  return `https://www.facebook.com/${cfg.graph}/dialog/oauth?${q}`;
}

/**
 * What the system asks for when an ad account is connected, to build and run campaigns: the ad accounts, the pages
 * the ads run from (and their lead forms), and the business they belong to.
 */
export const ADS_PERMISSIONS = ["ads_management", "ads_read", "business_management", "pages_show_list", "pages_read_engagement", "pages_manage_ads", "pages_manage_metadata", "leads_retrieval"];

/** Signing in to connect ad accounts: its own Login for Business configuration if there is one (META_ADS_CONFIG_ID), else the permissions by name. */
export function adsLoginUrl(cfg: MetaConfig, state: string): string {
  const q = new URLSearchParams({ client_id: cfg.appId, redirect_uri: metaUrls().callback, state, response_type: "code" });
  const configId = process.env.META_ADS_CONFIG_ID?.trim();
  if (configId) q.set("config_id", configId);
  else q.set("scope", ADS_PERMISSIONS.join(","));
  return `https://www.facebook.com/${cfg.graph}/dialog/oauth?${q}`;
}

/** The code from signing in → a token. A person's token is exchanged for one that lasts 60 days; a system user's token (Login for Business) is kept as it is. */
export async function tokenFromLogin(cfg: MetaConfig, code: string): Promise<string> {
  const short = await graph<{ access_token: string }>(cfg, "oauth/access_token", null, { client_id: cfg.appId, client_secret: cfg.appSecret, redirect_uri: metaUrls().callback, code });
  try {
    const long = await graph<{ access_token: string }>(cfg, "oauth/access_token", null, { grant_type: "fb_exchange_token", client_id: cfg.appId, client_secret: cfg.appSecret, fb_exchange_token: short.access_token });
    return long.access_token || short.access_token;
  } catch {
    return short.access_token;
  }
}

export type TokenInfo = { valid: boolean; appId: string | null; type: string | null; userId: string | null; expiresAt: Date | null; dataExpiresAt: Date | null; scopes: string[] };

/** What a token is: whose app, whose, until when, with which permissions. Asked with the app's own token. */
export async function tokenInfo(cfg: MetaConfig, token: string): Promise<TokenInfo> {
  const r = await graph<{ data?: { is_valid?: boolean; app_id?: string; type?: string; user_id?: string; expires_at?: number; data_access_expires_at?: number; scopes?: string[] } }>(
    cfg,
    "debug_token",
    null,
    { input_token: token, access_token: `${cfg.appId}|${cfg.appSecret}` },
  );
  const d = r.data ?? {};
  const at = (s?: number) => (s && s > 0 ? new Date(s * 1000) : null);
  return { valid: !!d.is_valid, appId: d.app_id ?? null, type: d.type ?? null, userId: d.user_id ?? null, expiresAt: at(d.expires_at), dataExpiresAt: at(d.data_access_expires_at), scopes: d.scopes ?? [] };
}

export type LoginPages = { pages: { id: string; name: string; token: string }[]; listed: number; granted: number; loaded: number; failures: string[] };

/**
 * The code from signing in → a long-lived user token → the pages, each with a token that does not expire.
 * /me/accounts lists the pages the person manages directly. A page they reach through a Business portfolio
 * (with Facebook Login for Business) can be missing from it, so the pages the person granted in the dialog are
 * also read from the token itself (debug_token's granular scopes), and each is asked for by its id.
 */
export async function pagesFromLogin(cfg: MetaConfig, code: string): Promise<LoginPages> {
  const short = await graph<{ access_token: string }>(cfg, "oauth/access_token", null, { client_id: cfg.appId, client_secret: cfg.appSecret, redirect_uri: metaUrls().callback, code });
  const long = await graph<{ access_token: string }>(cfg, "oauth/access_token", null, {
    grant_type: "fb_exchange_token",
    client_id: cfg.appId,
    client_secret: cfg.appSecret,
    fb_exchange_token: short.access_token,
  });
  const user = long.access_token;
  const found = new Map<string, { id: string; name: string; token: string }>();
  const failures: string[] = [];

  let listed = 0;
  let after: string | undefined;
  for (let i = 0; i < 10; i++) {
    const r = await graph<{ data: { id: string; name: string; access_token?: string }[]; paging?: { cursors?: { after?: string }; next?: string } }>(cfg, "me/accounts", user, {
      fields: "id,name,access_token",
      limit: "100",
      ...(after ? { after } : {}),
    });
    listed += r.data.length;
    for (const p of r.data) if (p.access_token) found.set(p.id, { id: p.id, name: p.name, token: p.access_token });
    after = r.paging?.next ? r.paging.cursors?.after : undefined;
    if (!after) break;
  }

  // the pages granted in the dialog, as the token itself says (an app token asks: no proof is sent for it)
  const granted = new Set<string>();
  try {
    const dbg = await graph<{ data?: { granular_scopes?: { scope: string; target_ids?: string[] }[] } }>(cfg, "debug_token", null, { input_token: user, access_token: `${cfg.appId}|${cfg.appSecret}` });
    for (const g of dbg.data?.granular_scopes ?? []) if (PAGE_SCOPES.includes(g.scope)) for (const id of g.target_ids ?? []) if (/^\d+$/.test(id)) granted.add(id);
  } catch (e) {
    failures.push(`debug_token: ${e instanceof MetaError ? `${e.code ?? ""} ${e.message}` : "failed"}`);
  }
  let loaded = 0;
  for (const id of granted) {
    if (found.has(id)) continue;
    try {
      const p = await graph<{ id: string; name?: string; access_token?: string }>(cfg, id, user, { fields: "id,name,access_token" });
      if (p.access_token) {
        found.set(p.id, { id: p.id, name: p.name || `עמוד ${p.id}`, token: p.access_token });
        loaded++;
      } else failures.push(`page ${id}: no page token`);
    } catch (e) {
      failures.push(`page ${id}: ${e instanceof MetaError ? `${e.code ?? ""} ${e.message}` : "failed"}`);
    }
  }
  return { pages: [...found.values()], listed, granted: granted.size, loaded, failures };
}

/** Permissions whose grant names the pages chosen in the dialog. */
const PAGE_SCOPES = ["pages_show_list", "pages_manage_metadata", "leads_retrieval", "pages_read_engagement", "pages_manage_ads"];

/** Leads from the page's forms reach this app's webhook. */
export const subscribePage = (cfg: MetaConfig, pageId: string, token: string, opts: GraphOptions = {}) => graph<{ success: boolean }>(cfg, `${pageId}/subscribed_apps`, token, { subscribed_fields: "leadgen" }, "POST", opts);
export const unsubscribePage = (cfg: MetaConfig, pageId: string, token: string) => graph<{ success: boolean }>(cfg, `${pageId}/subscribed_apps`, token, {}, "DELETE");

export type MetaLead = {
  id: string;
  created_time?: string;
  field_data?: { name: string; values?: string[] }[];
  form_id?: string;
  ad_id?: string;
  ad_name?: string;
  adset_id?: string;
  adset_name?: string;
  campaign_id?: string;
  campaign_name?: string;
  platform?: string;
  is_organic?: boolean;
};

const LEAD_FIELDS = "id,created_time,field_data,form_id,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,platform,is_organic";
const LEAD_FIELDS_MIN = "id,created_time,field_data,form_id,platform,is_organic";

/** One lead's answers. The names of the ad and campaign need more access; without it, the answers alone. */
export async function fetchLead(cfg: MetaConfig, leadgenId: string, token: string): Promise<MetaLead> {
  try {
    return await graph<MetaLead>(cfg, leadgenId, token, { fields: LEAD_FIELDS });
  } catch (e) {
    if (e instanceof MetaError && (e.code === 100 || e.code === 200 || e.code === 10)) return graph<MetaLead>(cfg, leadgenId, token, { fields: LEAD_FIELDS_MIN });
    throw e;
  }
}

export async function pageForms(cfg: MetaConfig, pageId: string, token: string, opts: GraphOptions = {}): Promise<{ id: string; name: string; status?: string }[]> {
  const out: { id: string; name: string; status?: string }[] = [];
  let after: string | undefined;
  for (let i = 0; i < 20; i++) {
    const r = await graph<{ data: { id: string; name: string; status?: string }[]; paging?: { cursors?: { after?: string }; next?: string } }>(
      cfg,
      `${pageId}/leadgen_forms`,
      token,
      { fields: "id,name,status", limit: "100", ...(after ? { after } : {}) },
      "GET",
      opts,
    );
    out.push(...r.data);
    after = r.paging?.next ? r.paging.cursors?.after : undefined;
    if (!after) break;
  }
  return out;
}

/** A form's leads since a moment, newest pages first; at most a few thousand. */
export async function formLeads(cfg: MetaConfig, formId: string, token: string, since: Date): Promise<MetaLead[]> {
  const out: MetaLead[] = [];
  let after: string | undefined;
  const filtering = JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: Math.floor(since.getTime() / 1000) }]);
  for (let i = 0; i < 40; i++) {
    let r: { data: MetaLead[]; paging?: { cursors?: { after?: string }; next?: string } };
    try {
      r = await graph(cfg, `${formId}/leads`, token, { fields: LEAD_FIELDS, filtering, limit: "100", ...(after ? { after } : {}) });
    } catch (e) {
      if (!(e instanceof MetaError && (e.code === 100 || e.code === 200 || e.code === 10)) || i > 0) throw e;
      r = await graph(cfg, `${formId}/leads`, token, { fields: LEAD_FIELDS_MIN, filtering, limit: "100" });
    }
    out.push(...r.data);
    after = r.paging?.next ? r.paging.cursors?.after : undefined;
    if (!after) break;
  }
  return out;
}

/** A lead's answers as the fields our intake understands: full_name, phone_number, email, and any custom question. */
export function leadFields(lead: Pick<MetaLead, "field_data">): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of lead.field_data ?? []) {
    if (!f?.name || f.name === "__proto__") continue;
    out[f.name] = (f.values ?? []).filter((v) => typeof v === "string").join(", ");
  }
  return out;
}
