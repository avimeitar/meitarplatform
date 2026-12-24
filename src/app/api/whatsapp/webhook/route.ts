// /api/whatsapp/webhook: Meta tells us about the business number.
//   GET   Meta checks the address when the webhook is set up: it sends back our verify word and a challenge.
//   POST  a delivery, signed with the app's secret: clients' messages, what happened to ours, answers about templates.
// A delivery that could not be taken gets a 500, and Meta sends it again later (nothing in it is taken twice).
import { prisma } from "@/lib/db";
import { signatureOk } from "@/lib/meta";
import { waConfig, waVerifyToken } from "@/lib/whatsapp/config";
import { HOOK_KEY, logDelivery, newNote, noteBadSignature, takeDelivery } from "@/lib/whatsapp/inbound";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  if (q.get("hub.mode") === "subscribe" && q.get("hub.verify_token") === waVerifyToken() && q.get("hub.challenge"))
    return new Response(q.get("hub.challenge"), { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  return new Response("Forbidden", { status: 403 });
}

export async function POST(req: Request) {
  const cfg = waConfig();
  if (!cfg) return new Response("Not configured", { status: 503 });
  const raw = await req.text();
  // the pretend number takes unsigned deliveries, to try things by hand; a real one needs the app's secret
  if (!cfg.fake) {
    if (!cfg.appSecret) return new Response("No app secret", { status: 503 });
    if (!signatureOk(raw, req.headers.get("x-hub-signature-256"), cfg.appSecret)) {
      // counted for the settings screen: a wrong app secret drops every delivery, and nothing else would show it
      await noteBadSignature().catch(() => {});
      return new Response("Bad signature", { status: 401 });
    }
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }
  const note = newNote();
  const failed = await takeDelivery(body, note);
  // in short, for the log and the settings screen: what came, never what the clients wrote
  console.log(
    `[whatsapp] delivery ${note.fields.join(",") || "-"}: ${note.messages} from clients, ${note.statuses} statuses, ${note.echoes} from the app${note.skipped.length ? `, ${note.skipped.length} left out` : ""}${failed ? `, ${failed} failed` : ""}`,
  );
  await logDelivery(note).catch((e) => console.error("[whatsapp] delivery log failed", e));
  await prisma.setting
    .upsert({ where: { key: HOOK_KEY }, create: { key: HOOK_KEY, value: new Date().toISOString() }, update: { value: new Date().toISOString() } })
    .catch(() => {});
  return new Response(failed ? "Retry later" : "OK", { status: failed ? 500 : 200 });
}
