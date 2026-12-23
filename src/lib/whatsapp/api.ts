// The calls to Meta's WhatsApp Cloud API. Nothing here touches our database.
// With WHATSAPP_FAKE=1 (never in production) the calls are pretend: messages get an id and, a moment later, the
// statuses Meta would send ("sent", "delivered", "read"); a number ending in 0000 fails as not on WhatsApp; a
// template is approved a few seconds after it is submitted. That is enough to try every screen without Meta.
import type { WaConfig } from "./config";
import type { MetaTemplate } from "./templates";

export class WaApiError extends Error {
  constructor(
    message: string,
    public code: number | null,
    public details: string | null = null,
  ) {
    super(message);
  }
}

type Json = Record<string, unknown>;

async function call<T>(cfg: WaConfig, path: string, opts: { method?: "GET" | "POST" | "DELETE"; body?: Json; query?: Record<string, string> } = {}): Promise<T> {
  const url = new URL(`https://graph.facebook.com/${cfg.graph}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? "GET",
      headers: { Authorization: `Bearer ${cfg.token}`, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    // never reached Meta: no code, so it is tried again
    throw new WaApiError(e instanceof Error ? e.message : "network error", null);
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: { message?: string; error_user_msg?: string; code?: number; error_data?: { details?: string } } }) | null;
  if (!res.ok || !data || data.error) {
    const e = data?.error;
    const code = typeof e?.code === "number" ? e.code : res.status >= 500 || res.status === 429 ? null : res.status;
    throw new WaApiError(e?.error_user_msg || e?.message || `Meta answered ${res.status}`, code, e?.error_data?.details ?? null);
  }
  return data;
}

// ---------------------------------------------------------------- the pretend number

const fakeId = () => `wamid.FAKE${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

function fakeStatuses(waId: string, to: string) {
  const later = (ms: number, status: string, errors?: Json[]) =>
    setTimeout(() => {
      import("./inbound")
        .then(({ takeStatus }) => takeStatus({ id: waId, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: to, ...(errors ? { errors } : {}) }))
        .catch((e) => console.error("[whatsapp] pretend status failed", e));
    }, ms);
  if (to.endsWith("0000")) return later(900, "failed", [{ code: 131026, title: "Message undeliverable" }]);
  later(600, "sent");
  later(1500, "delivered");
  // most clients read it a little later
  if ([...to].reduce((a, c) => a + c.charCodeAt(0), 0) % 10 < 7) later(4000, "read");
}

function fakeTemplateAnswer(metaId: string, name: string, body: string) {
  setTimeout(() => {
    import("./inbound")
      .then(({ takeTemplateUpdate }) =>
        takeTemplateUpdate(
          /מובטח|תשואה של/.test(body)
            ? { event: "REJECTED", message_template_id: metaId, message_template_name: name, reason: "SCAM" }
            : { event: "APPROVED", message_template_id: metaId, message_template_name: name, reason: "NONE" },
        ),
      )
      .catch((e) => console.error("[whatsapp] pretend template answer failed", e));
  }, 4000);
}

// ---------------------------------------------------------------- messages

/** to: digits only, e.g. 972501234567. */
export async function apiSendTemplate(cfg: WaConfig, to: string, t: { name: string; language: string; components: Json[] }): Promise<string> {
  if (cfg.fake) {
    const id = fakeId();
    fakeStatuses(id, to);
    return id;
  }
  const r = await call<{ messages?: { id: string }[] }>(cfg, `${cfg.phoneId}/messages`, {
    method: "POST",
    body: { messaging_product: "whatsapp", recipient_type: "individual", to, type: "template", template: { name: t.name, language: { code: t.language }, ...(t.components.length ? { components: t.components } : {}) } },
  });
  const id = r.messages?.[0]?.id;
  if (!id) throw new WaApiError("Meta did not return a message id", 131000);
  return id;
}

export async function apiSendText(cfg: WaConfig, to: string, text: string, replyTo?: string | null): Promise<string> {
  if (cfg.fake) {
    const id = fakeId();
    fakeStatuses(id, to);
    return id;
  }
  const r = await call<{ messages?: { id: string }[] }>(cfg, `${cfg.phoneId}/messages`, {
    method: "POST",
    body: { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body: text, preview_url: /https?:\/\//.test(text) }, ...(replyTo ? { context: { message_id: replyTo } } : {}) },
  });
  const id = r.messages?.[0]?.id;
  if (!id) throw new WaApiError("Meta did not return a message id", 131000);
  return id;
}

/** Choices the client answers with one tap, inside the 24 hours: up to 3 buttons, or a list of up to 10. */
export type Interactive =
  | { type: "button"; body: string; buttons: { id: string; title: string }[] }
  | { type: "list"; body: string; button: string; rows: { id: string; title: string }[] };

export async function apiSendInteractive(cfg: WaConfig, to: string, x: Interactive): Promise<string> {
  if (cfg.fake) {
    const id = fakeId();
    fakeStatuses(id, to);
    return id;
  }
  const action =
    x.type === "button"
      ? { buttons: x.buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, 20) } })) }
      : { button: x.button.slice(0, 20), sections: [{ title: x.button.slice(0, 24), rows: x.rows.slice(0, 10).map((r) => ({ id: r.id, title: r.title.slice(0, 24) })) }] };
  const r = await call<{ messages?: { id: string }[] }>(cfg, `${cfg.phoneId}/messages`, {
    method: "POST",
    body: { messaging_product: "whatsapp", recipient_type: "individual", to, type: "interactive", interactive: { type: x.type, body: { text: x.body }, action } },
  });
  const id = r.messages?.[0]?.id;
  if (!id) throw new WaApiError("Meta did not return a message id", 131000);
  return id;
}

/** Blue ticks for the client: their message was read. */
export async function apiMarkRead(cfg: WaConfig, waId: string): Promise<void> {
  if (cfg.fake) return;
  await call(cfg, `${cfg.phoneId}/messages`, { method: "POST", body: { messaging_product: "whatsapp", status: "read", message_id: waId } });
}

/** A file the client sent: Meta gives a short-lived address, read with the same token. */
export async function apiMedia(cfg: WaConfig, mediaId: string): Promise<{ body: ArrayBuffer; type: string }> {
  if (cfg.fake) {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    return { body: png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer, type: "image/png" };
  }
  const info = await call<{ url?: string; mime_type?: string }>(cfg, mediaId);
  if (!info.url) throw new WaApiError("no media address", 131052);
  const res = await fetch(info.url, { headers: { Authorization: `Bearer ${cfg.token}` }, cache: "no-store", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new WaApiError(`media answered ${res.status}`, 131052);
  return { body: await res.arrayBuffer(), type: info.mime_type || res.headers.get("content-type") || "application/octet-stream" };
}

// ---------------------------------------------------------------- the number

export type PhoneInfo = { display_phone_number?: string; verified_name?: string; quality_rating?: string; messaging_limit_tier?: string; name_status?: string; status?: string };

/** Meta sends the webhook only for WhatsApp accounts the app is subscribed to. Asking again does no harm. */
export async function apiSubscribeApp(cfg: WaConfig): Promise<void> {
  if (cfg.fake) return;
  await call<{ success?: boolean }>(cfg, `${cfg.wabaId}/subscribed_apps`, { method: "POST" });
}

/**
 * Where Meta sends this number's updates: an address set for the number itself wins over one set for the account, and
 * that over the app's own webhook. And which apps get the account's updates. Each part is null when Meta wouldn't say.
 */
export type HookRoute = { url: string | null; level: "phone" | "account" | "app" | null; apps: string[] | null };
export async function apiHookRoute(cfg: WaConfig): Promise<HookRoute> {
  if (cfg.fake) return { url: null, level: null, apps: null };
  const [conf, subs] = await Promise.all([
    call<{ webhook_configuration?: { phone_number?: string; whatsapp_business_account?: string; application?: string } }>(cfg, cfg.phoneId, { query: { fields: "webhook_configuration" } }).catch(() => null),
    call<{ data?: { whatsapp_business_api_data?: { name?: string; id?: string }; override_callback_uri?: string }[] }>(cfg, `${cfg.wabaId}/subscribed_apps`).catch(() => null),
  ]);
  const w = conf?.webhook_configuration;
  const [url, level]: [string | null, HookRoute["level"]] = w?.phone_number ? [w.phone_number, "phone"] : w?.whatsapp_business_account ? [w.whatsapp_business_account, "account"] : w?.application ? [w.application, "app"] : [null, null];
  const apps = subs?.data ? subs.data.map((a) => `${a.whatsapp_business_api_data?.name ?? a.whatsapp_business_api_data?.id ?? "?"}${a.override_callback_uri ? ` (לכתובת ${a.override_callback_uri})` : ""}`) : null;
  return { url, level, apps };
}

export async function apiPhoneInfo(cfg: WaConfig): Promise<PhoneInfo> {
  if (cfg.fake) return { display_phone_number: "+972 73-000-0000", verified_name: "מיתר נדל״ן והשקעות (בדיקה)", quality_rating: "GREEN", messaging_limit_tier: "TIER_1K", status: "CONNECTED" };
  return call<PhoneInfo>(cfg, cfg.phoneId, { query: { fields: "display_phone_number,verified_name,quality_rating,messaging_limit_tier,name_status,status" } });
}

// ---------------------------------------------------------------- templates

export async function apiListTemplates(cfg: WaConfig): Promise<MetaTemplate[]> {
  if (cfg.fake) return [];
  const out: MetaTemplate[] = [];
  let after: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await call<{ data?: MetaTemplate[]; paging?: { cursors?: { after?: string }; next?: string } }>(cfg, `${cfg.wabaId}/message_templates`, {
      query: { fields: "id,name,language,status,category,previous_category,rejected_reason,components", limit: "100", ...(after ? { after } : {}) },
    });
    out.push(...(r.data ?? []));
    after = r.paging?.next ? r.paging.cursors?.after : undefined;
    if (!after) break;
  }
  return out;
}

export async function apiCreateTemplate(cfg: WaConfig, payload: { name: string; language: string; category: string; components: Json[] }): Promise<{ id: string; status: string; category: string }> {
  if (cfg.fake) {
    const id = `fake_${Math.random().toString(36).slice(2, 12)}`;
    fakeTemplateAnswer(id, payload.name, JSON.stringify(payload.components));
    return { id, status: "PENDING", category: payload.category };
  }
  return call(cfg, `${cfg.wabaId}/message_templates`, { method: "POST", body: payload });
}

/** A rejected, paused or approved template, worded again: it goes back to Meta for review. */
export async function apiEditTemplate(cfg: WaConfig, metaId: string, payload: { category?: string; components: Json[] }): Promise<void> {
  if (cfg.fake) {
    fakeTemplateAnswer(metaId, "", JSON.stringify(payload.components));
    return;
  }
  await call(cfg, metaId, { method: "POST", body: payload });
}

export async function apiDeleteTemplate(cfg: WaConfig, name: string, metaId?: string | null): Promise<void> {
  if (cfg.fake) return;
  await call(cfg, `${cfg.wabaId}/message_templates`, { method: "DELETE", query: { name, ...(metaId ? { hsm_id: metaId } : {}) } });
}
