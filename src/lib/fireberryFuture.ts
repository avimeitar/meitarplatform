// Copying what is still ahead in Fireberry into the new system, for the reps chosen: their open tasks, their
// meetings from today on, and the clients those belong to, each with its whole Fireberry history (notes, earlier
// tasks and meetings). A client already working here gets it on its card; a client in the archive comes back out of
// the archive first; any other client gets a new card. Everything copied carries its Fireberry id, so running it
// again adds only what is new.
import type { Prisma } from "@/generated/prisma/client";
import { normalizePhone } from "./phone";
import { prisma } from "./db";
import { guessMeetingProject, guessProject, mapStatus } from "./fireberry";
import { Fireberry, fireberryUsers, OBJ, safeId, type FbRecord } from "./fireberryApi";
import type { MeetingStatus } from "./crm/constants";
import { defaultMeetingHost } from "./settings";

// ---------------------------------------------------------------- what is read from Fireberry

export type FbUser = { id: string; name: string; active: boolean };
export type FbTask = { id: string; clientId: string | null; owner: string; ownerName: string; subject: string; description: string; due: string | null; created: string; done: boolean; doneAt: string | null };
export type FbMeet = {
  id: string;
  clientId: string | null;
  clientName: string;
  owner: string;
  ownerName: string;
  agent: string | null;
  agentName: string | null;
  start: string;
  end: string | null;
  status: number;
  statusName: string;
  place: string;
  subject: string;
  description: string;
  created: string;
};
export type FbNote = { id: string; text: string; created: string; by: string };
export type FbClient = {
  id: string;
  name: string;
  phone: string | null;
  rawPhone: string;
  email: string;
  status: string;
  source: string;
  owner: string;
  ownerName: string;
  created: string;
  next: string | null;
  notes: FbNote[];
  tasks: FbTask[];
  meetings: FbMeet[];
};

export type Bundle = {
  at: string;
  reps: string[];
  since: string;
  users: FbUser[];
  clients: FbClient[];
  /** ids of the open tasks and meetings ahead that are copied as tasks and meetings (the rest of a client's are history) */
  futureTasks: string[];
  futureMeetings: string[];
  /** open tasks and meetings ahead that belong to no client (or to another kind of record): they are counted, not copied */
  loose: number;
  /** clients that came because they are new in Fireberry (opened from `newSince` on): they go to their Fireberry owner */
  newLeads?: string[];
  newSince?: string | null;
};

const s = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : v == null ? "" : String(v).trim());
const sn = (v: unknown) => s(v) || null;
const num = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);

/** Fireberry writes times in Israel time, without a zone ("2026-12-23T16:00:00"). The server runs in Israel time too. */
export function fbTime(v: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v ?? "");
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "YYYY-MM-DD" for Fireberry's queries, in Israel time. */
export function fbDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** A note is HTML in Fireberry: plain text with its line breaks. */
export function noteText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|\u00a0/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function toTask(r: FbRecord): FbTask {
  return {
    id: s(r.taskid),
    clientId: num(r.objecttypecode) === OBJ.account ? sn(r.objectid) : null,
    owner: s(r.ownerid),
    ownerName: s(r.ownername),
    subject: s(r.subject),
    description: s(r.description),
    due: sn(r.scheduledend) ?? sn(r.reminderdate),
    created: s(r.createdon),
    done: num(r.statuscode) === 10,
    doneAt: num(r.statuscode) === 10 ? sn(r.modifiedon) : null,
  };
}

function toMeet(r: FbRecord): FbMeet {
  return {
    id: s(r.activityid),
    clientId: num(r.objecttypecode) === OBJ.account ? sn(r.objectid) : null,
    clientName: s(r.objecttitle),
    owner: s(r.ownerid),
    ownerName: s(r.ownername),
    agent: sn(r.pcfsystemfield177),
    agentName: sn(r.pcfsystemfield177name),
    start: s(r.scheduledstart),
    end: sn(r.scheduledend),
    status: num(r.statuscode),
    statusName: s(r.status),
    place: s(r.location),
    subject: s(r.subject),
    description: s(r.description),
    created: s(r.createdon),
  };
}

/** Fireberry's meeting statuses: 9 is cancelled, 6–8 took place, 4–5 the client confirmed. */
export function meetStatus(code: number): { status: MeetingStatus; confirmed: boolean } {
  if (code === 9) return { status: "cancel", confirmed: false };
  if (code === 6 || code === 7 || code === 8) return { status: "held", confirmed: false };
  return { status: "set", confirmed: code === 4 || code === 5 };
}

const ACCOUNT_FIELDS = "accountid,accountname,telephone1,telephone2,emailaddress1,status,originatinglead,ownerid,ownername,createdon,nextactiondate,nextactivitydate";
const NOTE_FIELDS = "noteid,notetext,createdon,createdbyname,objectid";

/** Reads from Fireberry everything that is ahead for these reps, and the clients it belongs to with their history. */
export async function collect(fb: Fireberry, reps: string[], now = new Date(), overdueDays = 14, newDays = 0): Promise<Bundle> {
  reps.forEach(safeId);
  const today = fbDay(now);
  const since = fbDay(new Date(now.getTime() - overdueDays * 86_400_000));
  const users = await fireberryUsers(fb);
  const repSet = new Set(reps);

  // open tasks: due from `since` on (a few days late are still work waiting); open tasks with no date are history
  const open: FbTask[] = [];
  for (const id of reps) open.push(...(await fb.query(OBJ.task, `(ownerid = '${id}') AND (statuscode = 1)`)).map(toTask));
  const futureTasks = open.filter((t) => t.due && t.due.slice(0, 10) >= since);

  // meetings from today on, set by one of the reps or held by one of them; cancelled ones are history
  const ahead = (await fb.query(OBJ.meeting, `(scheduledstart >= '${today}')`, "*", "scheduledstart")).map(toMeet);
  const futureMeetings = ahead.filter((m) => m.status !== 9 && (repSet.has(m.owner) || (m.agent && repSet.has(m.agent))));

  // clients whose next action is ahead, with no task: they come too
  const nextIds: string[] = [];
  for (const id of reps) for (const f of ["nextactiondate", "nextactivitydate"]) nextIds.push(...(await fb.query(OBJ.account, `(ownerid = '${id}') AND (${f} >= '${today}')`, "accountid")).map((a) => s(a.accountid)));

  // new clients of the reps: opened in Fireberry in the last `newDays` days
  const newSince = newDays > 0 ? fbDay(new Date(now.getTime() - newDays * 86_400_000)) : null;
  const newIds: string[] = [];
  if (newSince) for (const id of reps) newIds.push(...(await fb.query(OBJ.account, `(ownerid = '${id}') AND (createdon >= '${newSince}')`, "accountid")).map((a) => s(a.accountid)));

  const ids = [...new Set([...futureTasks.map((t) => t.clientId), ...futureMeetings.map((m) => m.clientId), ...nextIds, ...newIds].filter((x): x is string => !!x))];
  const loose = futureTasks.filter((t) => !t.clientId).length + futureMeetings.filter((m) => !m.clientId).length;

  const accounts = await fb.queryIds(OBJ.account, "accountid", ids, ACCOUNT_FIELDS);
  const notes = await fb.queryIds(OBJ.note, "objectid", ids, NOTE_FIELDS);
  const tasks = (await fb.queryIds(OBJ.task, "objectid", ids)).map(toTask);
  const meetings = (await fb.queryIds(OBJ.meeting, "objectid", ids)).map(toMeet);

  const by = <T,>(rows: T[], key: (r: T) => string | null) => {
    const m = new Map<string, T[]>();
    for (const r of rows) {
      const k = key(r);
      if (k) m.set(k, [...(m.get(k) ?? []), r]);
    }
    return m;
  };
  const notesOf = by(notes, (n) => sn(n.objectid));
  const tasksOf = by(tasks, (t) => t.clientId);
  const meetsOf = by(meetings, (m) => m.clientId);

  const clients: FbClient[] = accounts.map((a) => {
    const id = s(a.accountid);
    const raw = s(a.telephone1) || s(a.telephone2);
    const next = [sn(a.nextactiondate), sn(a.nextactivitydate)].filter((x): x is string => !!x && x.slice(0, 10) >= today).sort()[0] ?? null;
    return {
      id,
      name: s(a.accountname) || "ללא שם",
      phone: normalizePhone(s(a.telephone1)) ?? normalizePhone(s(a.telephone2)),
      rawPhone: raw,
      email: s(a.emailaddress1),
      status: s(a.status),
      source: s(a.originatinglead),
      owner: s(a.ownerid),
      ownerName: s(a.ownername),
      created: s(a.createdon),
      next,
      notes: (notesOf.get(id) ?? []).map((n) => ({ id: s(n.noteid), text: noteText(String(n.notetext ?? "")), created: s(n.createdon), by: s(n.createdbyname) })).filter((n) => n.text),
      tasks: tasksOf.get(id) ?? [],
      meetings: meetsOf.get(id) ?? [],
    };
  });
  return {
    at: now.toISOString(),
    reps,
    since,
    users,
    clients,
    futureTasks: futureTasks.filter((t) => t.clientId && ids.includes(t.clientId)).map((t) => t.id),
    futureMeetings: futureMeetings.filter((m) => m.clientId && ids.includes(m.clientId)).map((m) => m.id),
    loose,
    newLeads: [...new Set(newIds)],
    newSince,
  };
}

// ---------------------------------------------------------------- who is who

type Person = { id: string; name: string; active: boolean };

/** A Fireberry name → a user here: the same full name, or else the same first name when only one active user has it. */
export function matchUser(fbName: string, users: Person[]): string {
  const n = fbName.replace(/\s+/g, " ").trim();
  if (!n) return "";
  const exact = users.find((u) => u.name.replace(/\s+/g, " ").trim() === n);
  if (exact) return exact.id;
  const first = n.split(" ")[0];
  const same = users.filter((u) => u.active && u.name.trim().split(/\s+/)[0] === first);
  return same.length === 1 ? same[0].id : "";
}

// ---------------------------------------------------------------- the plan

export type Where = "active" | "archive" | "new" | "nophone";

/** A client new in Fireberry goes to its owner there; any other goes to the rep of its task or meeting. */
const isNew = (c: FbClient, b: Bundle) => (b.newLeads ?? []).includes(c.id);

export type ClientPlan = {
  id: string;
  name: string;
  phone: string | null;
  where: Where;
  leadId: string | null;
  archiveId: string | null;
  owner: string;
  tasks: number;
  meetings: number;
  history: number;
  /** already copied in an earlier run */
  copied: number;
  /** not copied yet: tasks ahead, meetings ahead, history */
  fresh: { tasks: number; meetings: number; history: number };
  first: string | null;
  /** came because it is new in Fireberry */
  isNew: boolean;
  /** here it is someone else's: the name of who has it now (it moves to `owner`) */
  moveFrom: string | null;
};

export type Plan = {
  at: string;
  clients: ClientPlan[];
  reps: { fbId: string; name: string; tasks: number; meetings: number; clients: number; userId: string }[];
  /** every Fireberry person who appears on what is copied, and who they are here */
  people: { name: string; userId: string }[];
  totals: { clients: number; active: number; archive: number; new: number; nophone: number; tasks: number; meetings: number; history: number; copied: number; loose: number; newLeads: number; moves: number };
  newSince: string | null;
  /** what is not here yet: the tasks, meetings and history records a copy now adds */
  fresh: { tasks: number; meetings: number; history: number };
};

const ids = {
  task: (id: string) => `fbt:${id}`,
  meeting: (id: string) => `fbm:${id}`,
  note: (id: string) => `fbn:${id}`,
  client: (id: string) => `fbacc:${id}`,
};

/** Who each future item is for: the task's owner; for a meeting, the rep who set it. */
function itemsOf(c: FbClient, b: Bundle) {
  const ft = new Set(b.futureTasks);
  const fm = new Set(b.futureMeetings);
  const tasks = c.tasks.filter((t) => ft.has(t.id));
  const meetings = c.meetings.filter((m) => fm.has(m.id));
  const histTasks = c.tasks.filter((t) => !ft.has(t.id));
  const histMeetings = c.meetings.filter((m) => !fm.has(m.id));
  return { tasks, meetings, histTasks, histMeetings };
}

function ownerOf(c: FbClient, b: Bundle): string {
  const reps = new Set(b.reps);
  if (reps.has(c.owner)) return c.owner;
  const { tasks, meetings } = itemsOf(c, b);
  return tasks[0]?.owner ?? meetings.find((m) => reps.has(m.owner))?.owner ?? meetings[0]?.agent ?? c.owner;
}

export async function makePlan(b: Bundle): Promise<Plan> {
  const users = await prisma.user.findMany({ where: { deletedAt: null }, select: { id: true, name: true, active: true } });
  const phones = b.clients.map((c) => c.phone).filter((p): p is string => !!p);
  const here = await prisma.lead.findMany({ where: { phone: { in: phones } }, select: { id: true, phone: true, ownerId: true, owner: { select: { name: true } } } });
  const active = new Map(here.map((l) => [l.phone, l.id]));
  const ownerHere = new Map(here.map((l) => [l.id, l.owner ? { id: l.ownerId!, name: l.owner.name } : null]));
  const repUsers = new Set(b.reps.map((id) => matchUser(b.users.find((u) => u.id === id)?.name ?? "", users)).filter(Boolean));
  const archived = new Map<string, string>();
  for (const r of await prisma.archiveRecord.findMany({ where: { kind: "lead", phone: { in: phones } }, orderBy: { at: "asc" }, select: { id: true, phone: true } })) if (r.phone) archived.set(r.phone, r.id);

  const allIds = b.clients.flatMap((c) => [...c.tasks.map((t) => ids.task(t.id)), ...c.notes.map((n) => ids.note(n.id)), ...c.meetings.map((m) => ids.meeting(m.id))]);
  const meetIds = b.clients.flatMap((c) => c.meetings.map((m) => ids.meeting(m.id)));
  const done = new Set<string>();
  for (let i = 0; i < allIds.length; i += 1000) {
    const part = allIds.slice(i, i + 1000);
    for (const r of await prisma.task.findMany({ where: { externalId: { in: part } }, select: { externalId: true } })) done.add(r.externalId!);
    for (const r of await prisma.activity.findMany({ where: { externalId: { in: part } }, select: { externalId: true } })) done.add(r.externalId!);
  }
  for (const r of await prisma.meeting.findMany({ where: { externalId: { in: meetIds } }, select: { externalId: true } })) done.add(r.externalId!);

  const clients: ClientPlan[] = b.clients.map((c) => {
    const { tasks, meetings, histTasks, histMeetings } = itemsOf(c, b);
    const leadId = c.phone ? (active.get(c.phone) ?? null) : null;
    const archiveId = !leadId && c.phone ? (archived.get(c.phone) ?? null) : null;
    const where: Where = !c.phone ? "nophone" : leadId ? "active" : archiveId ? "archive" : "new";
    const keys = [...c.tasks.map((t) => ids.task(t.id)), ...c.notes.map((n) => ids.note(n.id)), ...c.meetings.map((m) => ids.meeting(m.id))];
    const first = [...tasks.map((t) => t.due), ...meetings.map((m) => m.start), c.next].filter((x): x is string => !!x).sort()[0] ?? null;
    const ownerName = b.users.find((u) => u.id === ownerOf(c, b))?.name ?? c.ownerName;
    const to = matchUser(ownerName, users);
    const now = leadId ? ownerHere.get(leadId) : null;
    const moveFrom = now && to && now.id !== to && (isNew(c, b) || !repUsers.has(now.id)) ? now.name : null;
    return {
      id: c.id,
      name: c.name,
      phone: c.phone,
      where,
      leadId,
      archiveId,
      owner: ownerName,
      isNew: isNew(c, b),
      moveFrom,
      tasks: tasks.length,
      meetings: meetings.length,
      history: c.notes.length + histTasks.length + histMeetings.length,
      copied: keys.filter((k) => done.has(k)).length,
      fresh: {
        tasks: tasks.filter((t) => !done.has(ids.task(t.id))).length,
        meetings: meetings.filter((m) => !done.has(ids.meeting(m.id))).length,
        history: c.notes.filter((n) => !done.has(ids.note(n.id))).length + histTasks.filter((t) => !done.has(ids.task(t.id))).length + histMeetings.filter((m) => !done.has(ids.meeting(m.id))).length,
      },
      first,
    };
  });

  const fbName = (id: string | null) => (id ? (b.users.find((u) => u.id === id)?.name ?? "") : "");
  const reps = b.reps.map((id) => {
    const name = fbName(id);
    const mine = b.clients.filter((c) => ownerOf(c, b) === id);
    return {
      fbId: id,
      name,
      tasks: b.clients.reduce((n, c) => n + itemsOf(c, b).tasks.filter((t) => t.owner === id).length, 0),
      meetings: b.clients.reduce((n, c) => n + itemsOf(c, b).meetings.filter((m) => m.owner === id || m.agent === id).length, 0),
      clients: mine.length,
      userId: matchUser(name, users),
    };
  });
  const names = new Set<string>();
  for (const c of b.clients) {
    names.add(fbName(ownerOf(c, b)) || c.ownerName);
    for (const m of itemsOf(c, b).meetings) {
      names.add(m.ownerName);
      if (m.agentName) names.add(m.agentName);
    }
  }
  for (const r of reps) names.add(r.name);
  const people = [...names].filter(Boolean).sort().map((name) => ({ name, userId: matchUser(name, users) }));
  const count = (w: Where) => clients.filter((c) => c.where === w).length;
  return {
    at: b.at,
    clients: clients.sort((a, z) => (a.first ?? "9").localeCompare(z.first ?? "9")),
    reps,
    people,
    totals: {
      clients: clients.length,
      active: count("active"),
      archive: count("archive"),
      new: count("new"),
      nophone: count("nophone"),
      tasks: clients.reduce((n, c) => n + c.tasks, 0),
      meetings: clients.reduce((n, c) => n + c.meetings, 0),
      history: clients.reduce((n, c) => n + c.history, 0),
      copied: clients.reduce((n, c) => n + c.copied, 0),
      loose: b.loose,
      newLeads: clients.filter((c) => c.isNew).length,
      moves: clients.filter((c) => c.moveFrom).length,
    },
    newSince: b.newSince ?? null,
    fresh: {
      tasks: clients.reduce((n, c) => n + c.fresh.tasks, 0),
      meetings: clients.reduce((n, c) => n + c.fresh.meetings, 0),
      history: clients.reduce((n, c) => n + c.fresh.history, 0),
    },
  };
}

// ---------------------------------------------------------------- copying

export type Result = { clients: number; restored: number; created: number; tasks: number; meetings: number; history: number; skipped: number; failed: string[] };

type Tx = Prisma.TransactionClient;
type Ref = { id: string; name: string };

/** A client back from the archive: its card, history, inquiries, meetings and tasks as they were when it left. */
async function restoreFromArchive(tx: Tx, recordId: string, owner: string | null, users: Ref[], projects: Ref[]): Promise<string> {
  const r = await tx.archiveRecord.findUniqueOrThrow({ where: { id: recordId } });
  const d = (r.data ?? {}) as Record<string, unknown>;
  const user = (name: unknown) => (typeof name === "string" ? (users.find((u) => u.name === name)?.id ?? null) : null);
  const project = (name: unknown) => (typeof name === "string" ? (projects.find((p) => p.name === name)?.id ?? null) : null);
  const date = (v: unknown) => (typeof v === "string" && v ? new Date(v) : null);
  const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const lead = await tx.lead.create({
    data: {
      name: r.name,
      phone: r.phone!,
      email: str(d.email),
      source: str(d.source) || "פיירברי",
      projectId: project(r.project),
      status: r.status || "process",
      lostReason: str(d.lostReason),
      ownerId: owner,
      attempts: typeof d.attempts === "number" ? d.attempts : 0,
      nextAt: date(d.nextAt),
      closedAt: date(d.closedAt),
      consent: d.consent === true,
      createdAt: r.at,
      lastActivityAt: date(d.lastActivityAt) ?? r.at,
      ...(owner ? { assignments: { create: { userId: owner, at: new Date() } } } : {}),
    },
  });
  const acts = list(d.activities);
  if (acts.length)
    await tx.activity.createMany({
      data: acts.map((a) => ({
        leadId: lead.id,
        kind: str(a.kind) || "note",
        direction: str(a.direction),
        text: str(a.text) || "",
        file: str(a.file),
        auto: str(a.auto),
        tags: Array.isArray(a.tags) ? (a.tags as string[]) : [],
        userId: user(a.by),
        createdAt: date(a.at) ?? r.at,
      })),
    });
  const inqs = list(d.inquiries);
  if (inqs.length)
    await tx.inquiry.createMany({
      data: inqs.map((q) => ({
        leadId: lead.id,
        source: str(q.source) || "פיירברי",
        projectId: project(q.project),
        campaign: str(q.campaign),
        page: str(q.page),
        payload: (q.payload ?? undefined) as Prisma.InputJsonValue | undefined,
        createdAt: date(q.at) ?? r.at,
      })),
    });
  for (const m of list(d.meetings)) {
    const start = date(m.startAt);
    if (!start) continue;
    await tx.meeting.create({
      data: {
        leadId: lead.id,
        clientName: str(m.client),
        subject: str(m.subject),
        source: str(m.source),
        projectId: project(m.project),
        startAt: start,
        place: str(m.place) ?? "",
        status: str(m.status) || "set",
        confirmed: m.confirmed === true,
        setById: user(m.setBy),
        hostId: user(m.host),
        repName: user(m.setBy) ? null : str(m.setBy),
        note: str(m.note),
        createdAt: date(m.createdAt) ?? start,
      },
    });
  }
  for (const t of list(d.tasks)) {
    const due = date(t.dueAt);
    const who = user(t.user) ?? owner;
    if (!due || !who) continue;
    const state = str(t.state);
    await tx.task.create({
      data: {
        leadId: lead.id,
        userId: who,
        title: str(t.title) || "משימה",
        dueAt: due,
        done: state === "done" || state === "cancel",
        voided: state === "cancel",
        doneAt: date(t.doneAt),
        status: state === "progress" ? "progress" : "open",
        auto: str(t.auto),
        createdById: user(t.createdBy),
        createdAt: date(t.createdAt) ?? due,
      },
    });
  }
  // out of the archive: its copy there (and the copies of its meetings and tasks) are not needed anymore
  await tx.archiveRecord.deleteMany({ where: { OR: [{ id: r.id }, { kind: { in: ["meeting", "task"] }, data: { path: ["clientId"], equals: r.originalId } }] } });
  return lead.id;
}

/** Who wrote it in Fireberry, under the history line. */
const fbBy = (name: string | null | undefined) => (name ? `פיירברי · ${name}` : "פיירברי");

function taskTitle(t: FbTask): string {
  const text = [t.subject, t.description].filter(Boolean).join(" · ");
  return (text || "משימה מפיירברי").slice(0, 500);
}

/** Copies one client and everything it has. One transaction: all of it, or nothing. */
async function copyClient(c: FbClient, cp: ClientPlan, b: Bundle, who: (fbId: string | null, fbName?: string | null) => string | null, by: Ref, users: Ref[], projects: Ref[], defaultHost: string | null, repUsers: Set<string>) {
  const { tasks, meetings, histTasks, histMeetings } = itemsOf(c, b);
  const owner = who(ownerOf(c, b), c.ownerName);
  const stats = { restored: 0, created: 0, tasks: 0, meetings: 0, history: 0 };
  await prisma.$transaction(
    async (tx) => {
      // the client: here already, back from the archive, or new
      let leadId = c.phone ? ((await tx.lead.findUnique({ where: { phone: c.phone }, select: { id: true } }))?.id ?? null) : null;
      if (!leadId && cp.archiveId && (await tx.archiveRecord.count({ where: { id: cp.archiveId } }))) {
        leadId = await restoreFromArchive(tx, cp.archiveId, owner, users, projects);
        // Fireberry is where the client was handled since it left: its status there is the current one
        if (c.status) {
          const { status, reason } = mapStatus(c.status);
          await tx.lead.update({ where: { id: leadId }, data: { status, subStatus: null, lostReason: reason } });
        }
        stats.restored++;
      }
      if (!leadId) {
        const { status, reason } = mapStatus(c.status);
        const created = fbTime(c.created) ?? new Date();
        const lead = await tx.lead.create({
          data: {
            name: c.name,
            phone: c.phone!,
            email: c.email || null,
            source: c.source || "פיירברי",
            projectId: guessProject(c.source, projects) || null,
            status,
            lostReason: reason,
            ownerId: owner,
            createdAt: created,
            lastActivityAt: created,
            createdById: by.id,
            ...(owner ? { assignments: { create: { userId: owner, at: created, byId: by.id } } } : {}),
          },
        });
        leadId = lead.id;
        stats.created++;
      }
      // marks the client as copied from Fireberry (the automations leave such clients alone)
      if (stats.restored || stats.created)
        await tx.inquiry.upsert({
          where: { externalId: ids.client(c.id) },
          update: {},
          create: { leadId, source: c.source || "פיירברי", projectId: guessProject(c.source, projects) || null, payload: { fireberry: true, account: c.id }, externalId: ids.client(c.id), createdAt: fbTime(c.created) ?? new Date() },
        });

      // history: notes, earlier tasks, meetings that were. With no user: the rep's name is in the text, so they don't count as today's work.
      const acts: Prisma.ActivityCreateManyInput[] = [
        ...c.notes.map((n) => ({ leadId: leadId!, kind: "note", text: n.text.slice(0, 4000), auto: fbBy(n.by), createdAt: fbTime(n.created) ?? new Date(), externalId: ids.note(n.id) })),
        ...histTasks.map((t) => ({
          leadId: leadId!,
          kind: "task",
          text: `משימה: ${taskTitle(t)}` + (t.due ? ` (ל-${t.due.slice(8, 10)}.${t.due.slice(5, 7)}.${t.due.slice(0, 4)})` : "") + (t.done ? " · בוצעה" : " · נשארה פתוחה בפיירברי"),
          auto: fbBy(t.ownerName),
          createdAt: fbTime(t.created) ?? new Date(),
          externalId: ids.task(t.id),
        })),
      ];
      if (acts.length) stats.history += (await tx.activity.createMany({ data: acts, skipDuplicates: true })).count;

      // meetings that were (or were cancelled) are history lines on the card: as meetings they would wait to be marked "what happened"
      const pastMeets: Prisma.ActivityCreateManyInput[] = histMeetings
        .filter((m) => fbTime(m.start))
        .map((m) => ({
          leadId: leadId!,
          kind: "meeting",
          text: `פגישה ${m.start.slice(8, 10)}.${m.start.slice(5, 7)}.${m.start.slice(0, 4)} ${m.start.slice(11, 16)}` + (m.subject ? ` · ${m.subject}` : "") + (m.statusName ? ` · ${m.statusName}` : "") + (m.description ? `\n${m.description}` : ""),
          auto: fbBy(m.ownerName),
          createdAt: fbTime(m.start)!,
          externalId: ids.meeting(m.id),
        }));
      if (pastMeets.length) stats.history += (await tx.activity.createMany({ data: pastMeets, skipDuplicates: true })).count;

      // the meetings ahead. A meeting already here (from the meetings file, or booked here) is linked, not doubled.
      for (const m of meetings) {
        const start = fbTime(m.start);
        if (!start) continue;
        const key = ids.meeting(m.id);
        if (await tx.meeting.count({ where: { externalId: key } })) continue;
        const same = await tx.meeting.findFirst({
          where: { startAt: { gte: new Date(start.getTime() - 60_000), lte: new Date(start.getTime() + 60_000) }, OR: [{ leadId }, { leadId: null, clientName: m.clientName }] },
          select: { id: true, leadId: true },
        });
        const st = meetStatus(m.status);
        const setBy = who(m.owner, m.ownerName);
        // a meeting ahead with no agent in Fireberry gets the default host, as a meeting booked here does
        const host = (m.agent ? who(m.agent, m.agentName) : null) ?? (st.status === "set" ? defaultHost : null);
        if (same) {
          if (!same.leadId) await tx.meeting.update({ where: { id: same.id }, data: { leadId } });
          continue;
        }
        await tx.meeting.create({
          data: {
            leadId,
            clientName: m.clientName || c.name,
            subject: m.subject || null,
            source: c.source || null,
            repName: setBy ? null : m.ownerName || null,
            externalId: key,
            projectId: guessMeetingProject(`${m.subject} ${c.source}`, projects) || null,
            startAt: start,
            place: m.place || (/זום|zoom/i.test(m.subject) ? "זום" : ""),
            status: st.status,
            confirmed: st.confirmed,
            setById: setBy,
            hostId: host,
            note: [m.description, `מפיירברי. סטטוס שם: ${m.statusName || "—"}`].filter(Boolean).join("\n"),
            createdAt: fbTime(m.created) ?? start,
          },
        });
        stats.meetings++;
      }

      // the tasks ahead, each for its rep
      const rows: Prisma.TaskCreateManyInput[] = [];
      for (const t of tasks) {
        const userId = who(t.owner, t.ownerName) ?? owner;
        const due = fbTime(t.due);
        if (!userId || !due) continue;
        rows.push({ leadId, userId, title: taskTitle(t), dueAt: due, createdById: by.id, createdAt: fbTime(t.created) ?? new Date(), externalId: ids.task(t.id) });
      }
      if (rows.length) stats.tasks += (await tx.task.createMany({ data: rows, skipDuplicates: true })).count;

      // the card: who handles it if no one does, and when to come back to it
      const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId }, select: { ownerId: true, nextAt: true, lastActivityAt: true, projectId: true } });
      const next = [...tasks.map((t) => fbTime(t.due)), fbTime(c.next)].filter((d): d is Date => !!d).sort((a, z) => a.getTime() - z.getTime())[0] ?? null;
      const last = [...c.notes.map((n) => fbTime(n.created)), ...c.tasks.map((t) => fbTime(t.created))].filter((d): d is Date => !!d && d.getTime() <= Date.now()).sort((a, z) => z.getTime() - a.getTime())[0];
      const data: Prisma.LeadUpdateInput = {};
      // the client is the rep's, as any lead of theirs: unless it is already with one of the reps being copied
      // a client new in Fireberry goes to its owner there, whoever has it here
      if (owner && (!lead.ownerId || !repUsers.has(lead.ownerId) || isNew(c, b)) && lead.ownerId !== owner) {
        data.owner = { connect: { id: owner } };
        await tx.leadAssignment.create({ data: { leadId, userId: owner, at: new Date(), byId: by.id } });
      }
      const fromMeeting = meetings.map((m) => guessMeetingProject(`${m.subject} ${c.source}`, projects)).find(Boolean);
      if (!lead.projectId && fromMeeting) data.project = { connect: { id: fromMeeting } };
      if (next && (!lead.nextAt || lead.nextAt.getTime() < Date.now() || next < lead.nextAt)) data.nextAt = next;
      if (last && last > lead.lastActivityAt) data.lastActivityAt = last;
      if (Object.keys(data).length) await tx.lead.update({ where: { id: leadId }, data });
    },
    { timeout: 120_000, maxWait: 30_000 },
  );
  return stats;
}

/** Copies the whole bundle, client by client. A client that fails is reported and the rest go on. */
export async function applyBundle(b: Bundle, map: Record<string, string>, by: Ref): Promise<Result> {
  const plan = await makePlan(b);
  const users = await prisma.user.findMany({ where: { deletedAt: null }, select: { id: true, name: true } });
  const projects = await prisma.project.findMany({ select: { id: true, name: true } });
  const valid = new Set(users.map((u) => u.id));
  const fbName = (id: string | null) => (id ? (b.users.find((u) => u.id === id)?.name ?? "") : "");
  const who = (fbId: string | null, name?: string | null) => {
    const n = fbName(fbId) || name || "";
    const id = n ? map[n] : "";
    return id && valid.has(id) ? id : null;
  };
  const defaultHost = await defaultMeetingHost();
  const repUsers = new Set(b.reps.map((id) => who(id)).filter((x): x is string => !!x));
  const out: Result = { clients: 0, restored: 0, created: 0, tasks: 0, meetings: 0, history: 0, skipped: 0, failed: [] };
  for (const c of b.clients) {
    const cp = plan.clients.find((x) => x.id === c.id)!;
    if (cp.where === "nophone") {
      out.skipped++;
      continue;
    }
    try {
      const st = await copyClient(c, cp, b, who, by, users, projects, defaultHost, repUsers);
      out.clients++;
      out.restored += st.restored;
      out.created += st.created;
      out.tasks += st.tasks;
      out.meetings += st.meetings;
      out.history += st.history;
    } catch (e) {
      console.error("fireberry copy failed", c.id, e);
      out.failed.push(c.name);
    }
  }
  return out;
}

// ---------------------------------------------------------------- the bundle between the check and the copy

const BUNDLE_KEY = "fireberry.future";

export async function saveBundle(b: Bundle) {
  await prisma.setting.upsert({ where: { key: BUNDLE_KEY }, update: { value: b as unknown as Prisma.InputJsonValue }, create: { key: BUNDLE_KEY, value: b as unknown as Prisma.InputJsonValue } });
}

export async function loadBundle(): Promise<Bundle | null> {
  const r = await prisma.setting.findUnique({ where: { key: BUNDLE_KEY } });
  return (r?.value as unknown as Bundle) ?? null;
}
