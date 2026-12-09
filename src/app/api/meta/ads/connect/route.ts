// /api/meta/ads/connect: sign in to Facebook to connect the ad accounts campaigns are built and run in.
// Comes back to /api/meta/callback (the address already set in the Meta app), which sees the ".ads" in the state.
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { appBaseURL } from "@/lib/auth";
import { adsLoginUrl, metaConfig } from "@/lib/meta";
import { can, getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const base = appBaseURL();
  const u = await getCurrentUser();
  if (!u) return NextResponse.redirect(`${base}/login`);
  if (!can(u, "campaigns.manage")) return NextResponse.redirect(`${base}/denied`);
  const cfg = metaConfig();
  if (!cfg) return NextResponse.redirect(`${base}/campaigns/settings?ads=setup`);
  const state = randomBytes(24).toString("base64url");
  const res = NextResponse.redirect(adsLoginUrl(cfg, state));
  res.cookies.set("meta_state", `${state}.ads`, { httpOnly: true, secure: base.startsWith("https://"), sameSite: "lax", path: "/api/meta", maxAge: 900 });
  return res;
}
