import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { can, requirePageUser } from "@/lib/session";
import { cleanContent } from "@/lib/whatsapp/templates";
import { TemplateEditor } from "../TemplateEditor";

export const metadata = { title: "תבנית וואטסאפ" };

export default async function TemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const u = await requirePageUser();
  if (!can(u, "whatsapp.templates") && !can(u, "whatsapp.send")) redirect("/denied");
  const { id } = await params;
  const t = await prisma.waTemplate.findUnique({ where: { id } });
  if (!t || t.status === "DELETED") notFound();
  const c = cleanContent({ title: t.title, category: t.category, headerKind: t.headerKind, header: t.header ?? "", body: t.body, footer: t.footer ?? "", buttons: t.buttons, examples: t.examples });
  return <TemplateEditor key={`${t.id}:${t.updatedAt.getTime()}`} initial={{ ...c, id: t.id, status: t.status, reason: t.reason }} canEdit={can(u, "whatsapp.templates")} />;
}
