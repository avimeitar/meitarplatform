// The archive: clients, meetings, tasks and projects that left the working system, kept read only for the
// system administrators. A move to the archive copies everything first and removes it from the system only
// after the copy is complete, in one transaction: it either all happens or nothing does.
import type { Prisma } from "@/generated/prisma/client";
import { isMeetingStatus, MS, taskState } from "./crm/constants";
import { prisma } from "./db";

export { ARCHIVE_KINDS, CONFIRM_WORDS, isArchiveKind, likelyKept, type ArchiveCounts, type ArchiveKind } from "./archive-words";
import type { ArchiveCounts } from "./archive-words";

/** What a move would take: everything except the projects that stay (those stay, empty). */
export async function archivePreview(keepProjectIds: string[]): Promise<ArchiveCounts> {
  const [leads, meetings, tasks, projects] = await Promise.all([
    prisma.lead.count(),
    prisma.meeting.count(),
    prisma.task.count(),
    prisma.project.count({ where: { id: { notIn: keepProjectIds } } }),
  ]);
  return { leads, meetings, tasks, projects };
}

const CHUNK = 200;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Rows by the client they belong to. */
function group<T extends { leadId: string | null }>(rows: T[]): (leadId: string) => T[] {
  const by = new Map<string, T[]>();
  for (const r of rows) if (r.leadId) by.set(r.leadId, [...(by.get(r.leadId) ?? []), r]);
  return (leadId) => by.get(leadId) ?? [];
}

type Names = { user: (id: string | null | undefined) => string | null; project: (id: string | null | undefined) => string | null };

type MeetingRow = Prisma.MeetingGetPayload<object>;
type TaskRow = Prisma.TaskGetPayload<object>;

function meetingData(m: MeetingRow, n: Names) {
  return {
    startAt: iso(m.startAt),
    client: m.clientName,
    subject: m.subject,
    source: m.source,
    project: n.project(m.projectId),
    place: m.place,
    status: m.status,
    confirmed: m.confirmed,
    setBy: n.user(m.setById) ?? m.repName,
    host: n.user(m.hostId),
    note: m.note,
    createdAt: iso(m.createdAt),
  };
}

function taskData(t: TaskRow, n: Names) {
  return { title: t.title, dueAt: iso(t.dueAt), state: taskState(t), doneAt: iso(t.doneAt), user: n.user(t.userId), createdBy: n.user(t.createdById), auto: t.auto, createdAt: iso(t.createdAt) };
}

type Client = { id: string; name: string; phone: string };

function meetingRecord(batchId: string, m: MeetingRow, n: Names, client?: Client): Prisma.ArchiveRecordCreateManyInput {
  return {
    batchId,
    kind: "meeting",
    originalId: m.id,
    name: client?.name || m.clientName || m.subject || "פגישה",
    phone: client?.phone ?? null,
    project: n.project(m.projectId),
    status: m.status,
    owner: n.user(m.hostId) ?? n.user(m.setById) ?? m.repName,
    at: m.startAt,
    data: { ...meetingData(m, n), clientId: client?.id ?? null } as Prisma.InputJsonValue,
  };
}

function taskRecord(batchId: string, t: TaskRow, n: Names, client?: Client): Prisma.ArchiveRecordCreateManyInput {
  return {
    batchId,
    kind: "task",
    originalId: t.id,
    name: t.title,
    phone: client?.phone ?? null,
    status: taskState(t),
    owner: n.user(t.userId),
    at: t.dueAt,
    data: { ...taskData(t, n), client: client?.name ?? null, clientId: client?.id ?? null } as Prisma.InputJsonValue,
  };
}

type Tx = Prisma.TransactionClient;

/** What a move takes: which clients, whether meetings and tasks of no client go too, and which projects stay (null: projects don't move). */
type Scope = { what: "all" | "facebook" | "selected"; leads: (tx: Tx) => Promise<string[]>; loose: boolean; keepProjectIds: string[] | null };

/**
 * Moves every client, meeting and task, and every project except the ones kept, to a new archive batch.
 * The kept projects stay, empty. Users, work hours, settings and intake keys stay as they are.
 */
export function archiveAll(by: { id: string; name: string }, keepProjectIds: string[]) {
  return moveToArchive(by, { what: "all", leads: async (tx) => (await tx.lead.findMany({ select: { id: true }, orderBy: { createdAt: "asc" } })).map((l) => l.id), loose: true, keepProjectIds });
}

/**
 * The clients who first came in through the Facebook / Instagram connection of Meitar's own pages, whatever happened
 * with them since. A lead supplier's page is left out: its leads are the supplier's.
 */
async function facebookLeadIds(db: Tx | typeof prisma): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT l.id FROM "Lead" l
    JOIN LATERAL (SELECT i."externalId", i.payload FROM "Inquiry" i WHERE i."leadId" = l.id ORDER BY i."createdAt" ASC, i.id ASC LIMIT 1) first ON true
    WHERE first."externalId" LIKE 'meta:%' AND (first.payload -> 'meta' ->> 'supplier') IS NULL
    ORDER BY l."createdAt" ASC`;
  return rows.map((r) => r.id);
}

/** What moving the Facebook clients would take, and how many of them the team already worked with. */
export async function facebookPreview(): Promise<ArchiveCounts & { worked: number }> {
  const ids = await facebookLeadIds(prisma);
  const [meetings, tasks, worked] = ids.length
    ? await Promise.all([
        prisma.meeting.count({ where: { leadId: { in: ids } } }),
        prisma.task.count({ where: { leadId: { in: ids } } }),
        prisma.lead.count({ where: { id: { in: ids }, OR: [{ meetings: { some: {} } }, { activities: { some: { kind: { in: ["call", "miss", "note", "wa", "meeting"] } } } }] } }),
      ])
    : [0, 0, 0];
  return { leads: ids.length, meetings, tasks, projects: 0, worked };
}

/** Moves the clients who came from Facebook, with their whole story. New Facebook leads keep coming in; these never come back. */
export function archiveFacebook(by: { id: string; name: string }) {
  return moveToArchive(by, { what: "facebook", leads: facebookLeadIds, loose: false, keepProjectIds: null });
}

/** Clients chosen on the clients list, with their whole story. */
export function archiveSelected(by: { id: string; name: string }, leadIds: string[]) {
  return moveToArchive(by, { what: "selected", leads: async () => leadIds, loose: false, keepProjectIds: null });
}

async function moveToArchive(by: { id: string; name: string }, scope: Scope): Promise<{ batchId: string; counts: ArchiveCounts; kept: string[] }> {
  return prisma.$transaction(
    async (tx) => {
      // one query at a time: a transaction runs on a single connection
      const users = await tx.user.findMany({ select: { id: true, name: true } });
      const projects = await tx.project.findMany();
      const userName = new Map(users.map((u) => [u.id, u.name]));
      const projectName = new Map(projects.map((p) => [p.id, p.name]));
      const n: Names = { user: (id) => (id ? (userName.get(id) ?? null) : null), project: (id) => (id ? (projectName.get(id) ?? null) : null) };
      const keep = new Set((scope.keepProjectIds ?? projects.map((p) => p.id)).filter((id) => projectName.has(id)));
      const kept = scope.keepProjectIds ? projects.filter((p) => keep.has(p.id)).map((p) => p.name) : [];
      const leaving = projects.filter((p) => !keep.has(p.id));

      const leadIds = await scope.leads(tx);
      const loose = scope.loose ? await tx.meeting.findMany({ where: { leadId: null }, orderBy: { startAt: "asc" } }) : [];
      const looseTasks = scope.loose ? await tx.task.findMany({ where: { leadId: null }, orderBy: { dueAt: "asc" } }) : [];
      const meetingIds = loose.map((m) => m.id);
      const taskIds = looseTasks.map((t) => t.id);
      const counts: ArchiveCounts = { leads: leadIds.length, meetings: 0, tasks: 0, projects: leaving.length };

      const batch = await tx.archiveBatch.create({ data: { byId: by.id, byName: by.name, what: scope.what, kept, counts: {} } });
      let written = 0;
      // in steps of 500: thousands of imported meetings in one insert would pass PostgreSQL's limit on values per statement
      const write = async (rows: Prisma.ArchiveRecordCreateManyInput[]) => {
        for (const part of chunks(rows, 500)) written += (await tx.archiveRecord.createMany({ data: part })).count;
      };

      // clients, each with its whole story
      for (const ids of chunks(leadIds, CHUNK)) {
        // one query at a time (a transaction has a single connection), then each client gets its own rows
        const rows = await tx.lead.findMany({ where: { id: { in: ids } } });
        const activities = group(await tx.activity.findMany({ where: { leadId: { in: ids } }, orderBy: { createdAt: "asc" } }));
        const inquiries = group(await tx.inquiry.findMany({ where: { leadId: { in: ids } }, orderBy: { createdAt: "asc" } }));
        const meetings = group(await tx.meeting.findMany({ where: { leadId: { in: ids } }, orderBy: { startAt: "asc" } }));
        const tasks = group(await tx.task.findMany({ where: { leadId: { in: ids } }, orderBy: { dueAt: "asc" } }));
        const assignments = group(await tx.leadAssignment.findMany({ where: { leadId: { in: ids } }, orderBy: { at: "asc" } }));
        const leads = rows.map((l) => ({ ...l, activities: activities(l.id), inquiries: inquiries(l.id), meetings: meetings(l.id), tasks: tasks(l.id), assignments: assignments(l.id) }));
        // each meeting and task of a client is also found on its own, in the archive's meetings and tasks
        await write(
          leads.flatMap((l) => [
            ...l.meetings.map((m) => meetingRecord(batch.id, m, n, { id: l.id, name: l.name, phone: l.phone })),
            ...l.tasks.map((t) => taskRecord(batch.id, t, n, { id: l.id, name: l.name, phone: l.phone })),
          ]),
        );
        await write(
          leads.map((l) => {
            meetingIds.push(...l.meetings.map((m) => m.id));
            taskIds.push(...l.tasks.map((t) => t.id));
            return {
              batchId: batch.id,
              kind: "lead",
              originalId: l.id,
              name: l.name,
              phone: l.phone,
              project: n.project(l.projectId),
              status: l.status,
              owner: n.user(l.ownerId),
              at: l.createdAt,
              data: {
                email: l.email,
                source: l.source,
                lostReason: l.lostReason,
                attempts: l.attempts,
                nextAt: iso(l.nextAt),
                closedAt: iso(l.closedAt),
                consent: l.consent,
                createdBy: n.user(l.createdById),
                lastActivityAt: iso(l.lastActivityAt),
                activities: l.activities.map((a) => ({ at: iso(a.createdAt), kind: a.kind, direction: a.direction, text: a.text, by: n.user(a.userId), auto: a.auto, tags: a.tags, file: a.file })),
                inquiries: l.inquiries.map((q) => ({ at: iso(q.createdAt), source: q.source, project: n.project(q.projectId), campaign: q.campaign, page: q.page, payload: q.payload })),
                meetings: l.meetings.map((m) => meetingData(m, n)),
                tasks: l.tasks.map((t) => taskData(t, n)),
                assignments: l.assignments.map((a) => ({ at: iso(a.at), to: n.user(a.userId), by: n.user(a.byId) })),
              } as Prisma.InputJsonValue,
            };
          }),
        );
      }
      // meetings and tasks that belong to no client
      await write(loose.map((m) => meetingRecord(batch.id, m, n)));
      await write(looseTasks.map((t) => taskRecord(batch.id, t, n)));
      // the projects that leave
      await write(
        leaving.map((p) => ({
          batchId: batch.id,
          kind: "project",
          originalId: p.id,
          name: p.name,
          project: p.name,
          status: p.active ? "active" : "closed",
          at: p.createdAt,
          data: { fullName: p.fullName, place: p.place, active: p.active, sortOrder: p.sortOrder } as Prisma.InputJsonValue,
        })),
      );
      counts.meetings = meetingIds.length;
      counts.tasks = taskIds.length;
      // every copy is in place before anything is removed
      if (written !== leadIds.length + meetingIds.length + taskIds.length + leaving.length) throw new Error("archive: not every record was copied");
      await tx.archiveBatch.update({ where: { id: batch.id }, data: { counts } });

      for (const ids of chunks(taskIds, 5000)) await tx.task.deleteMany({ where: { id: { in: ids } } });
      for (const ids of chunks(meetingIds, 5000)) await tx.meeting.deleteMany({ where: { id: { in: ids } } });
      // a client's history, inquiries and assignments go with it
      for (const ids of chunks(leadIds, 5000)) await tx.lead.deleteMany({ where: { id: { in: ids } } });
      // undo can't bring back what moved to the archive
      await tx.actionLog.deleteMany({});
      const gone = leaving.map((p) => p.id);
      if (gone.length) {
        // anything that came in meanwhile keeps its place in the system, just without the project
        await tx.lead.updateMany({ where: { projectId: { in: gone } }, data: { projectId: null } });
        await tx.meeting.updateMany({ where: { projectId: { in: gone } }, data: { projectId: null } });
        await tx.inquiry.updateMany({ where: { projectId: { in: gone } }, data: { projectId: null } });
        await tx.apiKey.updateMany({ where: { projectId: { in: gone } }, data: { projectId: null } });
        // Facebook forms, supplier pages and their links that pointed at a project that left
        await tx.metaForm.updateMany({ where: { projectId: { in: gone } }, data: { projectId: null } });
        await tx.metaPage.updateMany({ where: { projectId: { in: gone } }, data: { projectId: null } });
        await tx.metaInvite.updateMany({ where: { projectId: { in: gone } }, data: { projectId: null } });
        await tx.sourceCode.updateMany({ where: { projectId: { in: gone } }, data: { projectId: null } });
        await tx.project.deleteMany({ where: { id: { in: gone } } });
      }
      return { batchId: batch.id, counts, kept };
    },
    { timeout: 10 * 60_000, maxWait: 30_000 },
  );
}

/** A client who comes back: the newest archived record with the same phone, for the system administrators. */
export async function archivedClient(phone: string): Promise<{ id: string; at: Date } | null> {
  const r = await prisma.archiveRecord.findFirst({ where: { kind: "lead", phone }, orderBy: { at: "desc" }, select: { id: true, at: true } });
  return r;
}

export const FROM_ARCHIVE = "ארכיון";

type ArchivedLead = {
  email?: string | null;
  consent?: boolean;
  activities?: { at: string | null; kind: string; direction?: string | null; text: string; by: string | null; auto: string | null; tags?: string[]; file?: string | null }[];
  meetings?: { startAt: string | null; status: string; place?: string | null }[];
};

/**
 * Brings an archived client back as a regular client, owned by whoever pressed the button, with "ארכיון" as the
 * source and the old history on the card. The client leaves the archive. When the phone is already a client, says which one.
 */
export async function restoreFromArchive(by: { id: string; name: string }, recordId: string): Promise<{ leadId: string } | { exists: string }> {
  return prisma.$transaction(async (tx) => {
    const r = await tx.archiveRecord.findUnique({ where: { id: recordId } });
    if (!r || r.kind !== "lead") throw new Error("not an archived client");
    if (r.phone) {
      const there = await tx.lead.findUnique({ where: { phone: r.phone }, select: { id: true } });
      if (there) return { exists: there.id };
    }
    const d = (r.data ?? {}) as ArchivedLead;
    const project = r.project ? await tx.project.findFirst({ where: { name: r.project }, select: { id: true } }) : null;
    const users = await tx.user.findMany({ select: { id: true, name: true } });
    const userId = new Map(users.map((u) => [u.name, u.id]));
    const lead = await tx.lead.create({
      data: {
        name: r.name,
        phone: r.phone ?? `archive-${r.id}`,
        email: d.email ?? null,
        source: FROM_ARCHIVE,
        projectId: project?.id ?? null,
        ownerId: by.id,
        createdById: by.id,
        consent: !!d.consent,
        ...(d.consent ? { consentAt: new Date(), consentFrom: "נשמר מלפני הארכיון" } : {}),
        inquiries: { create: { source: FROM_ARCHIVE, projectId: project?.id ?? null } },
      },
    });
    if (r.phone) await tx.waChat.updateMany({ where: { phone: r.phone, leadId: null }, data: { leadId: lead.id } });
    await tx.leadAssignment.create({ data: { leadId: lead.id, userId: by.id, byId: by.id } });
    // the old story, as it was
    const old = (d.activities ?? []).filter((a) => a && typeof a.text === "string");
    for (const part of chunks(old, 500))
      await tx.activity.createMany({
        data: part.map((a) => ({ leadId: lead.id, kind: a.kind || "note", direction: a.direction ?? null, text: a.text, file: a.file ?? null, auto: a.auto ?? null, tags: a.tags ?? [], userId: a.by ? (userId.get(a.by) ?? null) : null, createdAt: a.at ? new Date(a.at) : r.at })),
      });
    const met = (d.meetings ?? []).filter((m) => m.startAt);
    if (met.length)
      await tx.activity.create({
        data: { leadId: lead.id, kind: "note", text: "פגישות מלפני הארכיון: " + met.map((m) => `${new Date(m.startAt!).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" })} (${isMeetingStatus(m.status) ? MS[m.status].l : m.status})`).join(", "), userId: null },
      });
    await tx.activity.create({ data: { leadId: lead.id, kind: "in", text: `הלקוח הוחזר מהארכיון. מקור: ${FROM_ARCHIVE}`, auto: `שויך ל${by.name}`, userId: by.id } });
    await tx.archiveRecord.delete({ where: { id: r.id } });
    return { leadId: lead.id };
  });
}
