// The archive list's search, filters and order, shared by the screen and its export.
import { Prisma } from "@/generated/prisma/client";
import { isArchiveKind, type ArchiveKind } from "@/lib/archive";
import { prisma } from "@/lib/db";
import { archiveSort } from "./columns";

export type ArchiveParams = Record<string, string | undefined>;

/** from: someone who sees only the clients created from that day on. */
export function archiveQuery(sp: ArchiveParams, from?: Date): { kind: ArchiveKind; q: string; project: string; digits: string; where: Prisma.ArchiveRecordWhereInput } {
  const kind: ArchiveKind = from ? "lead" : isArchiveKind(sp.kind) ? sp.kind : "lead";
  const q = (sp.q ?? "").trim().slice(0, 60);
  const project = (sp.project ?? "").trim().slice(0, 80);
  const digits = q.replace(/\D/g, "").replace(/^0/, "");
  const where: Prisma.ArchiveRecordWhereInput = {
    kind,
    ...(from ? { at: { gte: from } } : {}),
    ...(project ? { project } : {}),
    ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : [])] } : {}),
  };
  return { kind, q, project, digits, where };
}

const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => "\\" + m)}%`;

/**
 * The ids of one page of the list, in the order chosen on the column names. Some columns live inside the record's
 * saved data (the source, the email), so the order is worked out in SQL; the column's SQL comes from a fixed list.
 */
export async function archivePageIds(sp: ArchiveParams, skip: number, take: number, from?: Date): Promise<string[]> {
  const { kind, q, project, digits } = archiveQuery(sp, from);
  const { col, dir } = archiveSort(kind, sp.sort, sp.dir);
  const conds = [Prisma.sql`r."kind" = ${kind}`];
  if (from) conds.push(Prisma.sql`r."at" >= ${from}`);
  if (project) conds.push(Prisma.sql`r."project" = ${project}`);
  if (q) conds.push(digits.length >= 3 ? Prisma.sql`(r."name" ILIKE ${like(q)} OR r."phone" LIKE ${like(digits)})` : Prisma.sql`r."name" ILIKE ${like(q)}`);
  const order = Prisma.raw(`${col.sql} ${dir === "asc" ? "ASC" : "DESC"} NULLS LAST, r."at" DESC, r."id" DESC`);
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT r."id" FROM "ArchiveRecord" r WHERE ${Prisma.join(conds, " AND ")} ORDER BY ${order} OFFSET ${skip} LIMIT ${take}`;
  return rows.map((r) => r.id);
}
