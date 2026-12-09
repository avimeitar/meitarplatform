import { prisma } from "@/lib/db";
import { getLists } from "@/lib/lists";
import { requirePageUser } from "@/lib/session";
import { defaultLeadOwner, defaultMeetingHost } from "@/lib/settings";
import { SettingsScreen } from "./SettingsScreen";

export const metadata = { title: "רשימות והגדרות" };

export default async function SettingsPage() {
  await requirePageUser("lists.manage");
  const [lists, people, host, leadOwner] = await Promise.all([
    getLists(),
    prisma.user.findMany({ where: { active: true, deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    defaultMeetingHost(),
    defaultLeadOwner(),
  ]);
  return <SettingsScreen lists={lists} people={people} host={host} leadOwner={leadOwner} />;
}
