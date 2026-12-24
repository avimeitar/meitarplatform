import { prisma } from "@/lib/db";
import { fireberryToken } from "@/lib/fireberryApi";
import { requirePageUser } from "@/lib/session";
import { FireberryScreen } from "./FireberryScreen";

export const dynamic = "force-dynamic";
export const metadata = { title: "העתקה מפיירברי: מה שעוד לפנינו" };

export default async function FireberryPage() {
  await requirePageUser("archive.manage");
  const [token, users] = await Promise.all([
    fireberryToken(),
    prisma.user.findMany({ where: { deletedAt: null }, orderBy: [{ active: "desc" }, { name: "asc" }], select: { id: true, name: true, active: true } }),
  ]);
  return <FireberryScreen hasToken={!!token} users={users} />;
}
