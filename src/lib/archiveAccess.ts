// Who besides the system administrators may look at the archive: only the clients, only those created from a
// chosen day on, and only to read. The administrators keep everything else (moving, backups, the export).
import { prisma } from "@/lib/db";
import { can, type CurrentUser } from "@/lib/session";

export const ARCHIVE_ACCESS = "archive.access";
type AccessMap = Record<string, { from: string }>;

/** Everything (the administrators), the clients from a day on, or nothing. */
export type ArchiveScope = { full: true } | { full: false; from: Date };

const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
/** The day starts at midnight in Israel. */
export const dayStart = (d: string) => new Date(`${d}T00:00:00+02:00`);

async function accessMap(): Promise<AccessMap> {
  const row = await prisma.setting.findUnique({ where: { key: ARCHIVE_ACCESS } });
  const v = (row?.value ?? {}) as Record<string, unknown>;
  const out: AccessMap = {};
  for (const [id, x] of Object.entries(v)) {
    const from = (x as { from?: unknown } | null)?.from;
    if (isDay(from)) out[id] = { from };
  }
  return out;
}

export async function archiveScope(u: CurrentUser): Promise<ArchiveScope | null> {
  if (can(u, "archive.manage")) return { full: true };
  const a = (await accessMap())[u.id];
  return a ? { full: false, from: dayStart(a.from) } : null;
}

export async function archiveAccessList(): Promise<{ userId: string; name: string; from: string }[]> {
  const map = await accessMap();
  const ids = Object.keys(map);
  if (!ids.length) return [];
  const users = await prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  return users.map((u) => ({ userId: u.id, name: u.name, from: map[u.id].from }));
}

/** Opens the archive to one person from a day on, or closes it (from: null). */
export async function setArchiveAccess(userId: string, from: string | null): Promise<void> {
  const map = await accessMap();
  if (from === null) delete map[userId];
  else if (isDay(from)) map[userId] = { from };
  else throw new Error("bad day");
  await prisma.setting.upsert({ where: { key: ARCHIVE_ACCESS }, create: { key: ARCHIVE_ACCESS, value: map }, update: { value: map } });
}
