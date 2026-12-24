// /api/tax/costs: what each tax refunds campaign spent, sent from outside: a daily pull of the ad account through
// Claude's connection to Facebook, for when the system has no key of its own to the account.
// Auth: the key of the tax refunds screen, as "Authorization: Bearer tx_..." (or ?key=).
//   POST  { months: ["2026-11","2026-12"], costs: [{ campaign, month, amount }] }
//         Every month listed is replaced: Facebook's numbers in, what it no longer reports out, typed costs stay.
import { z } from "zod";
import { isMonth } from "@/lib/crm/campaigns";
import { hasDatabase } from "@/lib/db";
import { apiKeyFromRequest } from "@/lib/intake";
import { taxKeyMatches } from "@/lib/tax";
import { takeMetaCosts } from "@/lib/taxMeta";

const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const month = z.string().refine(isMonth, "month is YYYY-MM");
const schema = z.object({
  months: z.array(month).min(1).max(24),
  costs: z
    .array(z.object({ campaign: z.string().trim().min(1).max(200), month, amount: z.coerce.number().finite().min(0).max(100_000_000) }))
    .max(5000),
});

export async function POST(req: Request) {
  if (!hasDatabase()) return reply(503, { ok: false, error: "not ready" });
  if (!(await taxKeyMatches(apiKeyFromRequest(req.headers, new URL(req.url))))) return reply(401, { ok: false, error: "wrong or missing key" });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return reply(400, { ok: false, error: "the body is not JSON" });
  }
  const p = schema.safeParse(body);
  if (!p.success) return reply(400, { ok: false, error: p.error.issues[0]?.message ?? "bad body" });
  const stray = p.data.costs.find((c) => !p.data.months.includes(c.month));
  if (stray) return reply(400, { ok: false, error: `month ${stray.month} is not in months` });
  const r = await takeMetaCosts(p.data.costs, p.data.months);
  return reply(200, { ok: true, months: p.data.months, ...r });
}
