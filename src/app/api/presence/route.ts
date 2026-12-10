// POST /api/presence: the minutes in which the signed-in person touched the system (see lib/presence).
import { recordTouches } from "@/lib/presence";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const u = await getCurrentUser();
  if (!u) return new Response(null, { status: 401 });
  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return new Response(null, { status: 400 });
  }
  await recordTouches(u.id, (body as { m?: unknown })?.m);
  return new Response(null, { status: 204 });
}
