// /api/tax/leads: the tax refund leads, from Make (Facebook lead form → Make → here, beside the Google Sheet).
// Auth: the key of the tax refunds screen, in the address (?key=tx_...) or as "Authorization: Bearer tx_...".
//   POST  one lead in the body (JSON or a form): name, phone, email, campaign_name, adset_name, ad_name, form_name…
//   GET   the link alone checks that it works.
import { hasDatabase } from "@/lib/db";
import { apiKeyFromRequest, fieldsFromQuery, RateLimiter, readLeadBody } from "@/lib/intake";
import { takeTaxLead, taxKeyMatches } from "@/lib/tax";

const store = globalThis as unknown as { __taxLimiter?: RateLimiter };
const limiter = (store.__taxLimiter ??= new RateLimiter(120, 60_000));

const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function allowed(req: Request, url: URL): Promise<Response | null> {
  if (!hasDatabase()) return reply(503, { ok: false, error: "המערכת עוד לא מוכנה" });
  if (!(await taxKeyMatches(apiKeyFromRequest(req.headers, url)))) return reply(401, { ok: false, error: "הכתובת לא נכונה או חסרה. מעתיקים את כל הכתובת ממסך החזרי המס, ב״חיבור ויבוא״" });
  if (!limiter.hit("tax").ok) return reply(429, { ok: false, error: "יותר מדי פניות. נסו שוב בעוד דקה" });
  return null;
}

export async function POST(req: Request) {
  const url = new URL(req.url);
  const refused = await allowed(req, url);
  if (refused) return refused;
  const body = await readLeadBody(req);
  if (!body.ok) return reply(body.status, { ok: false, error: body.error });
  const r = await takeTaxLead({ ...fieldsFromQuery(url), ...body.data }, { by: "Make" });
  if (!r.ok) return reply(422, { ok: false, error: r.error });
  return reply(r.created ? 201 : 200, { ok: true, id: r.id, created: r.created, warnings: r.warnings });
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const refused = await allowed(req, url);
  if (refused) return refused;
  return reply(200, { ok: true, message: "הכתובת עובדת. Make שולח אליה כל ליד ב-POST" });
}
