// The business WhatsApp number, through Meta's WhatsApp Cloud API: the settings it needs on the server.
//
// Railway variables (see docs/WHATSAPP_SETUP.md):
//   WHATSAPP_TOKEN                 a permanent access token of a System User, with whatsapp_business_messaging
//                                  and whatsapp_business_management
//   WHATSAPP_PHONE_NUMBER_ID       the business number's id at Meta (not the number itself)
//   WHATSAPP_BUSINESS_ACCOUNT_ID   the WhatsApp Business Account (WABA) id
//   WHATSAPP_APP_SECRET            optional: the secret of the Meta app the webhook comes from (META_APP_SECRET when empty)
//   META_GRAPH_VERSION             optional, e.g. "v23.0"
//   WHATSAPP_FAKE=1                outside production only: a pretend number, to try the screens without Meta
import { createHmac } from "node:crypto";
import { appBaseURL } from "@/lib/auth";

export type WaConfig = { token: string; phoneId: string; wabaId: string; appSecret: string | null; graph: string; fake: boolean };

const graphVersion = () => {
  const v = process.env.META_GRAPH_VERSION?.trim();
  return v && /^v\d+\.\d+$/.test(v) ? v : "v23.0";
};

/** The pretend number is never used in production, even if the variable is set there by mistake. */
export const fakeAllowed = () => process.env.NODE_ENV !== "production";

export function waConfig(): WaConfig | null {
  if (process.env.WHATSAPP_FAKE === "1" && fakeAllowed()) return { token: "fake", phoneId: "fake-phone", wabaId: "fake-waba", appSecret: null, graph: graphVersion(), fake: true };
  const token = process.env.WHATSAPP_TOKEN?.trim();
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const wabaId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim();
  if (!token || !phoneId || !wabaId) return null;
  const appSecret = process.env.WHATSAPP_APP_SECRET?.trim() || process.env.META_APP_SECRET?.trim() || null;
  return { token, phoneId, wabaId, appSecret, graph: graphVersion(), fake: false };
}

/** The variables that are still missing on the server, for the settings screen. */
export function waMissing(): string[] {
  if (waConfig()) return [];
  return ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_BUSINESS_ACCOUNT_ID"].filter((k) => !process.env[k]?.trim());
}

/** The word Meta sends back when the webhook is set up. Made from the system's own secret, so nothing else to keep. */
export function waVerifyToken(): string {
  return createHmac("sha256", process.env.BETTER_AUTH_SECRET || "").update("whatsapp-webhook-verify").digest("hex").slice(0, 32);
}

export const waWebhookUrl = () => `${appBaseURL()}/api/whatsapp/webhook`;

/** Two webhook addresses are the same one: case of the host and a closing slash aside. */
export function sameHook(a: string, b: string): boolean {
  const norm = (u: string) => {
    try {
      const x = new URL(u.trim());
      return `${x.protocol}//${x.host.toLowerCase()}${x.pathname.replace(/\/+$/, "")}`;
    } catch {
      return u.trim().replace(/\/+$/, "");
    }
  };
  return norm(a) === norm(b);
}

/** A refusal worded for the person who asked (no number connected, the 24 hours are over, no consent...). */
export class WaUserError extends Error {
  userMessage: string;
  constructor(message: string) {
    super(message);
    this.userMessage = message;
  }
}
