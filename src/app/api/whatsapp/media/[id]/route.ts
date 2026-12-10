// /api/whatsapp/media/<message id>: a file a client sent on WhatsApp (a picture, a document, a voice message).
// Meta keeps it behind the access token, so it is read through here, only by people who may see the conversations.
import { prisma } from "@/lib/db";
import { can, getCurrentUser } from "@/lib/session";
import { apiMedia } from "@/lib/whatsapp/api";
import { waConfig } from "@/lib/whatsapp/config";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const u = await getCurrentUser();
  if (!u || !can(u, "whatsapp.chat")) return new Response("Forbidden", { status: 403 });
  const { id } = await ctx.params;
  const msg = await prisma.waMessage.findUnique({ where: { id }, select: { mediaId: true, mediaType: true, mediaName: true } });
  const cfg = waConfig();
  if (!msg?.mediaId || !cfg) return new Response("Not found", { status: 404 });
  try {
    const file = await apiMedia(cfg, msg.mediaId);
    const name = msg.mediaName ? `; filename*=UTF-8''${encodeURIComponent(msg.mediaName)}` : "";
    return new Response(file.body, {
      headers: {
        "Content-Type": file.type,
        "Content-Disposition": `${file.type.startsWith("image/") || file.type.startsWith("audio/") || file.type.startsWith("video/") ? "inline" : "attachment"}${name}`,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    console.error("[whatsapp] media failed", e instanceof Error ? e.message : e);
    return new Response("Gone", { status: 410 });
  }
}
