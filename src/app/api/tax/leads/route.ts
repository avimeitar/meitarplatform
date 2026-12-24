// /api/tax/leads: the tax refund leads, from the Google Sheet (a script in it sends each new row) or from Make.
// Auth: the key of the tax refunds screen, in the address (?key=tx_...) or as "Authorization: Bearer tx_...".
//   POST  one lead in the body (JSON or a form): name, phone, email, campaign_name, adset_name, ad_name, form_name…
//   GET   the link alone checks that it works.
import { hasDatabase } from "@/lib/db";
import { apiKeyFromRequest, fieldsFromQuery, RateLimiter, readLeadBody } from "@/lib/intake";
import { rowTime, takeTaxLead, taxKeyMatches } from "@/lib/tax";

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
  const data = { ...fieldsFromQuery(url), ...body.data };
  // the sheet's script names itself; anything else is Make
  const by = url.searchParams.get("from") === "sheet" ? "Google Sheets" : "Make";
  const r = await takeTaxLead(data, { at: rowTime(data), by });
  if (!r.ok) return reply(422, { ok: false, error: r.error });
  return reply(r.created ? 201 : 200, { ok: true, id: r.id, created: r.created, warnings: r.warnings });
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const refused = await allowed(req, url);
  if (refused) return refused;
  return reply(200, { ok: true, message: "הכתובת עובדת. Make שולח אליה כל ליד ב-POST" });
}
