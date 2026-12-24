import { appBaseURL } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getCurrentUser, isManagement } from "@/lib/session";
import { taxKey, taxOwners } from "@/lib/tax";
import { metaCostsPushedAt, taxMetaState } from "@/lib/taxMeta";
import { taxSheets } from "@/lib/taxSheets";
import { permsOfRole } from "@/lib/users";
import { ConnectScreen } from "./ConnectScreen";

export const metadata = { title: "חיבור ויבוא" };

export default async function TaxConnect() {
  const [key, owners, users, me, meta, hasToken, sheets, pushedAt] = await Promise.all([
    taxKey(),
    taxOwners(),
    prisma.user.findMany({
      where: { active: true, deletedAt: null },
      include: { role: true },
      orderBy: { name: "asc" },
    }),
    getCurrentUser(),
    taxMetaState(),
    prisma.setting.count({ where: { key: "tax.meta" } }),
    taxSheets(),
    metaCostsPushedAt(),
  ]);
  const admins = users
    .filter((u) => isManagement({ permissions: [...permsOfRole(u.role)] }))
    .map((u) => ({ id: u.id, name: u.name, on: owners.includes(u.id) }));
  const base = appBaseURL().replace(/\/$/, "");
  return (
    <ConnectScreen
      url={key ? `${base}/api/tax/leads?key=${key}` : null}
      base={`${base}/api/tax/leads`}
      admins={admins}
      me={me?.id ?? ""}
      meta={{
        ...meta,
        hasToken: hasToken > 0,
        syncedAt: meta.syncedAt?.toISOString() ?? null,
        pushedAt: pushedAt?.toISOString() ?? null,
      }}
      sheets={sheets.map((s) => ({
        id: s.id,
        label: s.label,
        platform: s.platform,
        rows: s.rows ?? 0,
        taken: s.taken ?? 0,
        syncedAt: s.syncedAt ?? null,
        error: s.error ?? null,
        url: `https://docs.google.com/spreadsheets/d/${s.doc}/edit#gid=${s.gid}`,
      }))}
    />
  );
}
