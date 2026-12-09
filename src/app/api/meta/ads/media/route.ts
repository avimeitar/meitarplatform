// /api/meta/ads/media: a picture or a video from the campaign wizard, straight to the ad account's library on Facebook.
// Answers JSON: { ok, kind: "image", hash, url } or { ok, kind: "video", videoId } or { ok: false, error }.
import { appBaseURL } from "@/lib/auth";
import { adsErrorText, IMAGE_TYPES, MAX_IMAGE, MAX_VIDEO, uploadImage, uploadVideo, VIDEO_TYPES } from "@/lib/metaAds";
import { can, getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";
// a long video takes a while to reach Facebook
export const maxDuration = 600;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  // only from the system's own screens
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(appBaseURL()).origin && origin !== new URL(req.url).origin) return json({ ok: false, error: "בקשה לא מורשית" }, 403);
  const u = await getCurrentUser();
  if (!u) return json({ ok: false, error: "צריך להיכנס מחדש למערכת" }, 401);
  if (!can(u, "campaigns.manage")) return json({ ok: false, error: "אין לך הרשאה לפעולה הזו" }, 403);
  const size = Number(req.headers.get("content-length") ?? 0);
  if (size > MAX_VIDEO + 1024 * 1024) return json({ ok: false, error: "הקובץ גדול מדי (עד 200MB לסרטון)" }, 413);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ ok: false, error: "הקובץ לא הגיע. אפשר לנסות שוב" }, 400);
  }
  const file = form.get("file");
  const accountId = String(form.get("accountId") ?? "");
  if (!(file instanceof File) || !file.size) return json({ ok: false, error: "לא נבחר קובץ" }, 400);
  try {
    if (IMAGE_TYPES.includes(file.type)) {
      if (file.size > MAX_IMAGE) return json({ ok: false, error: "התמונה גדולה מדי (עד 30MB)" }, 413);
      const r = await uploadImage(accountId, file, file.name);
      return json({ ok: true, kind: "image", hash: r.hash, url: r.url });
    }
    if (VIDEO_TYPES.includes(file.type)) {
      if (file.size > MAX_VIDEO) return json({ ok: false, error: "הסרטון גדול מדי (עד 200MB)" }, 413);
      const r = await uploadVideo(accountId, file, file.name);
      return json({ ok: true, kind: "video", videoId: r.videoId });
    }
    return json({ ok: false, error: "אפשר להעלות תמונה (JPG או PNG) או סרטון (MP4 או MOV)" }, 415);
  } catch (e) {
    console.error("[meta-ads] upload failed", e);
    return json({ ok: false, error: adsErrorText(e) }, 502);
  }
}
