// /api/version: which build the server runs. A screen compares it with its own (VersionWatch) to know a new version went up.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ build: process.env.APP_BUILD ?? "" }, { headers: { "Cache-Control": "no-store" } });
}
