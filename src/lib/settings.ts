import { prisma, type Tx } from "./db";
import { rolePermissions } from "./permissions";

// System-wide switches that the administrator controls from the users screen.
//   auth.requireCode  - a code by SMS/WhatsApp at every sign-in (off until the administrator turns it on)
//   auth.locked       - sign-in closed for everyone except system administrators

export const REQUIRE_CODE = "auth.requireCode";
export const LOCKED = "auth.locked";

export async function getFlag(key: string, fallback = false): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { key } });
  return row ? row.value === true : fallback;
}

export async function setFlag(key: string, value: boolean): Promise<void> {
  await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** Who meets the clients: a booked meeting is with this person, and the client moves to them. */
export const MEETING_HOST = "meetings.defaultHost";

/** The default person for meetings, if one is set and still active. */
export async function defaultMeetingHost(): Promise<string | null> {
  const row = await prisma.setting.findUnique({ where: { key: MEETING_HOST } });
  const id = typeof row?.value === "string" ? row.value : null;
  if (!id) return null;
  const u = await prisma.user.findFirst({ where: { id, active: true, deletedAt: null }, select: { id: true } });
  return u?.id ?? null;
}

export async function setDefaultMeetingHost(userId: string | null): Promise<void> {
  if (!userId) await prisma.setting.deleteMany({ where: { key: MEETING_HOST } });
  else await prisma.setting.upsert({ where: { key: MEETING_HOST }, create: { key: MEETING_HOST, value: userId }, update: { value: userId } });
}

/** Who gets every new client (forms, campaigns, the intake API and clients added by hand), unless someone else is chosen. */
export const LEAD_OWNER = "leads.defaultOwner";

type SettingReader = Pick<Tx, "setting" | "user">;

/** The default client manager for new clients, if one is set and still active. */
export async function defaultLeadOwner(db: SettingReader = prisma): Promise<string | null> {
  const row = await db.setting.findUnique({ where: { key: LEAD_OWNER } });
  const id = typeof row?.value === "string" ? row.value : null;
  if (!id) return null;
  const u = await db.user.findFirst({ where: { id, active: true, deletedAt: null }, select: { id: true } });
  return u?.id ?? null;
}

/** Turning it off is kept too (as ""), so the start-up default is not put back. */
export async function setDefaultLeadOwner(userId: string | null): Promise<void> {
  const value = userId ?? "";
  await prisma.setting.upsert({ where: { key: LEAD_OWNER }, create: { key: LEAD_OWNER, value }, update: { value } });
}

export const requireCode = () => getFlag(REQUIRE_CODE, false);
export const signInLocked = () => getFlag(LOCKED, false);

/** System administrators can manage users and permissions; they can always sign in, even when sign-in is locked. */
export function isSystemAdminRole(role: { locked: boolean; permissions: string[] }): boolean {
  const p = rolePermissions(role);
  return p.has("users.manage") && p.has("roles.manage");
}

/** Turns the sign-in code on or off for everyone at once (Better Auth reads it from each user). */
export async function applyRequireCode(on: boolean): Promise<void> {
  await setFlag(REQUIRE_CODE, on);
  await prisma.user.updateMany({ data: { twoFactorEnabled: on } });
}

/** Each person's own colors: only they see them. */
export const THEMES = ["default", "pink"] as const;
export type Theme = (typeof THEMES)[number];
const themeKey = (userId: string) => `theme:${userId}`;

export async function userTheme(userId: string): Promise<Theme> {
  const row = await prisma.setting.findUnique({ where: { key: themeKey(userId) } });
  return row?.value === "pink" ? "pink" : "default";
}

export async function setUserTheme(userId: string, theme: Theme): Promise<void> {
  if (theme === "default") await prisma.setting.deleteMany({ where: { key: themeKey(userId) } });
  else await prisma.setting.upsert({ where: { key: themeKey(userId) }, create: { key: themeKey(userId), value: theme }, update: { value: theme } });
}
