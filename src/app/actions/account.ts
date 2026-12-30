"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/lib/action";
import { prisma } from "@/lib/db";
import { parseChannel } from "@/lib/otp";
import { ActionError, requireActionUser } from "@/lib/session";
import { setUserTheme, THEMES, type Theme } from "@/lib/settings";

export async function setMyChannelAction(channel: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser();
    const ch = parseChannel(channel);
    if (!ch) throw new ActionError("צריך לבחור SMS או וואטסאפ");
    await prisma.user.update({ where: { id: u.id }, data: { otpChannel: ch } });
    revalidatePath("/account");
    return { message: ch === "sms" ? "מעכשיו הקוד יגיע ב-SMS" : "מעכשיו הקוד יגיע בוואטסאפ" };
  });
}

export async function setMyThemeAction(theme: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser();
    const t = (THEMES as readonly string[]).includes(theme) ? (theme as Theme) : null;
    if (!t) throw new ActionError("צריך לבחור צבעים");
    await setUserTheme(u.id, t);
    revalidatePath("/", "layout");
    return { message: t === "pink" ? "הצבעים שלך עכשיו ורודים 🌸" : "חזרת לצבעים הרגילים" };
  });
}
