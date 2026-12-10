import { audit } from "@/lib/audit";
import { fD, fT } from "@/lib/crm/dates";
import { prisma } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { can, getCurrentUser, requestIp } from "@/lib/session";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // keep Excel from treating text as a formula
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const when = (d: Date | null) => (d ? `${fD(d)}.${d.getFullYear()} ${fT(d)}` : "");

const WHAT: Record<string, string> = { QUEUED: "בתור", SENDING: "בתור", SENT: "נשלח", DELIVERED: "נמסר", READ: "נקרא", FAILED: "לא נמסר", SKIPPED: "לא נשלח" };

/** A broadcast's recipients and what happened with each, as a CSV that opens in Excel with Hebrew intact. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const u = await getCurrentUser();
  if (!u) return new Response("Unauthorized", { status: 401 });
  if (!can(u, "whatsapp.send") || !can(u, "leads.export")) return new Response("Forbidden", { status: 403 });
  const { id } = await ctx.params;
  const b = await prisma.broadcast.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!b) return new Response("Not found", { status: 404 });
  const rows = await prisma.broadcastRecipient.findMany({
    where: { broadcastId: b.id },
    orderBy: { id: "asc" },
    take: 20_000,
    include: { lead: { select: { name: true, owner: { select: { name: true } }, project: { select: { name: true } } } } },
  });
  // each client's answer: their message at the moment the answer was recorded
  const answered = rows.filter((r) => r.repliedAt);
  const answers = answered.length
    ? await prisma.waMessage.findMany({
        where: { direction: "in", createdAt: { in: answered.map((r) => r.repliedAt as Date) }, chat: { leadId: { in: answered.map((r) => r.leadId) } } },
        select: { text: true, createdAt: true, chat: { select: { leadId: true } } },
      })
    : [];
  const answerOf = new Map(answers.map((m) => [`${m.chat.leadId}:${m.createdAt.getTime()}`, m.text ?? ""]));
  const head = ["שם", "טלפון", "פרויקט", "מנהל לקוח", "מה קרה", "סיבה", "נשלח", "נמסר", "נקרא", "השיב", "התשובה", "ביקש הסרה"];
  const lines = [head.join(",")];
  for (const r of rows)
    lines.push(
      [
        r.lead.name,
        formatPhone(r.phone),
        r.lead.project?.name ?? "",
        r.lead.owner?.name ?? "",
        r.optedOutAt ? "ביקש הסרה" : r.repliedAt ? "השיב" : (WHAT[r.status] ?? r.status),
        r.status === "FAILED" || r.status === "SKIPPED" ? (r.error ?? "") : "",
        when(r.sentAt),
        when(r.deliveredAt),
        when(r.readAt),
        when(r.repliedAt),
        r.repliedAt ? (answerOf.get(`${r.leadId}:${r.repliedAt.getTime()}`) ?? "") : "",
        r.optedOutAt ? "כן" : "",
      ]
        .map(cell)
        .join(","),
    );
  await audit({ actorId: u.id, actorName: u.name, action: "whatsapp.broadcast_export", targetType: "broadcast", targetId: b.id, targetName: b.name, meta: { count: rows.length }, ip: await requestIp() });
  const name = `broadcast-${new Date().toISOString().slice(0, 10)}.csv`;
  return new Response("﻿" + lines.join("\r\n"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
}
