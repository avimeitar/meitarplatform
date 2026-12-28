import Link from "next/link";
import { Icon } from "@/components/Icon";
import { archivedClient } from "@/lib/archive";
import { notFound } from "next/navigation";
import { ensureScore } from "@/lib/crm/scoreStore";
import { openTaskWhere, taskRow } from "@/lib/crm/views";
import { fD } from "@/lib/crm/dates";
import { prisma } from "@/lib/db";
import { formatPhone } from "@/lib/phone";
import { OPT_OUT_LABEL } from "@/lib/whatsapp/optout";
import { NA_STEPS, NO_ANSWER } from "@/lib/flows";
import { can, isManagement, requirePageUser } from "@/lib/session";
import { leadsQuery } from "@/lib/crm/leadViews";
import { LeadCard, type LeadCardData } from "./LeadCard";

export const metadata = { title: "כרטיס לקוח" };

export default async function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  const u = await requirePageUser();
  const { id } = await params;
  // a change on the card shows in its level right away
  await ensureScore(id).catch((e) => console.error("[score]", e));
  const l = await prisma.lead.findUnique({
    where: { id },
    include: {
      project: { select: { id: true, name: true } },
      owner: { select: { id: true, name: true } },
      activities: { orderBy: { createdAt: "desc" }, take: 150, include: { user: { select: { name: true } } } },
      meetings: { orderBy: { startAt: "desc" }, include: { setBy: { select: { name: true } }, host: { select: { name: true } }, project: { select: { name: true } } } },
      _count: { select: { inquiries: true } },
      score: { select: { level: true, points: true, reasons: true, nextStep: true } },
    },
  });
  if (!l || (!can(u, "leads.view_all") && l.ownerId !== u.id)) notFound();
  const chats = can(u, "whatsapp.chat");
  // the person's own client list, as "לקוחות" shows it first: the card's previous and next when not opened from a list
  const list = leadsQuery(u, {});
  const [tasks, projects, people, chat, flow, listRows] = await Promise.all([
    prisma.task.findMany({ where: openTaskWhere({ leadId: l.id }), orderBy: { dueAt: "asc" }, include: { user: { select: { name: true } }, lead: { select: { name: true } } } }),
    prisma.project.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.user.findMany({ where: { active: true, deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    chats ? prisma.waChat.findUnique({ where: { leadId: l.id }, select: { unread: true } }) : null,
    prisma.leadFlow.findFirst({ where: { leadId: l.id, kind: NO_ANSWER, status: "ACTIVE" }, select: { step: true, nextAt: true } }),
    prisma.lead.findMany({ where: list.where, orderBy: list.orderBy, take: 500, select: { id: true } }),
  ]);
  const data: LeadCardData = {
    id: l.id,
    renderedAt: new Date().toISOString(),
    name: l.name,
    phone: formatPhone(l.phone),
    phoneRaw: l.phone,
    email: l.email ?? "",
    source: l.source,
    projectId: l.project?.id ?? "",
    projectName: l.project?.name ?? "",
    status: l.status,
    sub: l.subStatus,
    lostReason: l.lostReason,
    ownerId: l.owner?.id ?? null,
    ownerName: l.owner?.name ?? null,
    attempts: l.attempts,
    nextAt: l.nextAt?.toISOString() ?? null,
    createdAt: l.createdAt.toISOString(),
    inquiries: l._count.inquiries,
    consent: l.consent,
    consentNote: l.consent ? [l.consentFrom, l.consentAt ? fD(l.consentAt) + "." + l.consentAt.getFullYear() : null].filter(Boolean).join(", ") : "",
    optOut: l.optOutAt ? [OPT_OUT_LABEL[l.optOutHow ?? ""], fD(l.optOutAt) + "." + l.optOutAt.getFullYear()].filter(Boolean).join(", ") : null,
    waUnread: chats ? (chat?.unread ?? 0) : null,
    flow: flow ? { step: flow.step, of: NA_STEPS, nextAt: flow.nextAt?.toISOString() ?? null } : null,
    activities: l.activities.map((a) => ({ id: a.id, kind: a.kind, direction: a.direction, text: a.text, auto: a.auto, tags: a.tags, userName: a.user?.name ?? null, createdAt: a.createdAt.toISOString() })),
    meetings: l.meetings.map((m) => ({
      id: m.id,
      startAt: m.startAt.toISOString(),
      place: m.place,
      status: m.status,
      sub: m.subStatus,
      confirmed: m.confirmed,
      projectName: m.project?.name ?? "",
      setByName: m.setBy?.name ?? null,
      hostName: m.host?.name ?? null,
      canEdit: m.setById === u.id || m.hostId === u.id || l.ownerId === u.id || can(u, "meetings.manage_all"),
    })),
    tasks: tasks.map(taskRow),
    listIds: listRows.map((r) => r.id),
    // the client's level: system administrators only
    score: isManagement(u) ? l.score : null,
  };
  // a client who was here before: only the system administrators see the archive
  const archived = can(u, "archive.manage") ? await archivedClient(l.phone) : null;
  return (
    <>
      {archived && (
        <Link className="achip amber ar-back" href={`/archive/${archived.id}`}>
          <Icon name="archive" />
          הלקוח הזה היה במערכת בעבר. ההיסטוריה שלו בארכיון
        </Link>
      )}
      <LeadCard
        lead={data}
        projects={projects}
        people={people}
        perms={{ edit: can(u, "leads.edit"), assign: can(u, "leads.assign") || can(u, "leads.transfer"), del: can(u, "leads.delete"), assignTasks: can(u, "tasks.assign") || can(u, "tasks.give") }}
        meId={u.id}
      />
    </>
  );
}
