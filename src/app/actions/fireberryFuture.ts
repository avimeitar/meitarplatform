"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/lib/action";
import { audit } from "@/lib/audit";
import { Fireberry, FireberryError, fireberryToken, fireberryUsers, saveFireberryToken } from "@/lib/fireberryApi";
import { applyBundle, collect, loadBundle, makePlan, saveBundle, type Plan, type Result } from "@/lib/fireberryFuture";
import { ActionError, requestIp, requireActionUser } from "@/lib/session";

// System administrators only: it brings clients out of the archive.
const PERM = "archive.manage" as const;
/** A check older than this is read again from Fireberry before copying. */
const FRESH_MS = 2 * 3600_000;

async function client() {
  const token = await fireberryToken();
  if (!token) throw new ActionError("עוד לא נשמר טוקן של פיירברי");
  return new Fireberry(token);
}

function fbError(e: unknown): never {
  if (e instanceof FireberryError) throw new ActionError(e.message);
  throw e;
}

export async function saveFireberryTokenAction(token: string): Promise<ActionResult<{ users: { id: string; name: string; active: boolean }[] }>> {
  return run(async () => {
    const u = await requireActionUser(PERM);
    const t = String(token ?? "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(t)) throw new ActionError("הטוקן לא נראה תקין. מעתיקים אותו מפיירברי: הגדרות ← כלים ← ממשקי אינטרנט ומרכזיות ← ״הטוקן שלי״", "token");
    // checked before it is saved
    const users = await fireberryUsers(new Fireberry(t)).catch(fbError);
    await saveFireberryToken(t);
    await audit({ actorId: u.id, actorName: u.name, action: "fireberry.token", ip: await requestIp() });
    return { message: "הטוקן נשמר, והחיבור לפיירברי תקין", data: { users } };
  });
}

export async function fireberryUsersAction(): Promise<ActionResult<{ users: { id: string; name: string; active: boolean }[] }>> {
  return run(async () => {
    await requireActionUser(PERM);
    const fb = await client();
    return { data: { users: await fireberryUsers(fb).catch(fbError) } };
  });
}

export async function forgetFireberryTokenAction(): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser(PERM);
    await saveFireberryToken(null);
    await audit({ actorId: u.id, actorName: u.name, action: "fireberry.token", meta: { removed: true }, ip: await requestIp() });
    return { message: "הטוקן נמחק מהמערכת" };
  });
}

/** Reads from Fireberry what is ahead for these reps, and shows what will happen. Nothing is written but the check itself. */
export async function checkFireberryAction(reps: string[], newDays = 0): Promise<ActionResult<Plan>> {
  return run(async () => {
    await requireActionUser(PERM);
    const list = [...new Set((Array.isArray(reps) ? reps : []).map(String))];
    if (!list.length) throw new ActionError("צריך לבחור לפחות נציג אחד");
    if (list.length > 20) throw new ActionError("אפשר לבחור עד 20 נציגים");
    const fb = await client();
    const days = Math.max(0, Math.min(90, Math.floor(Number(newDays) || 0)));
    const bundle = await collect(fb, list, new Date(), 14, days).catch(fbError);
    await saveBundle(bundle);
    return { data: await makePlan(bundle) };
  });
}

export async function runFireberryAction(at: string, map: Record<string, string>): Promise<ActionResult<Result>> {
  return run(async () => {
    const u = await requireActionUser(PERM);
    const b = await loadBundle();
    if (!b || b.at !== at) throw new ActionError("הבדיקה התחלפה בינתיים. צריך לבדוק שוב לפני ההעתקה");
    if (Date.now() - new Date(b.at).getTime() > FRESH_MS) throw new ActionError("הבדיקה ישנה מדי. צריך לבדוק שוב, כדי להעתיק את המצב העדכני בפיירברי");
    const r = await applyBundle(b, map && typeof map === "object" ? map : {}, { id: u.id, name: u.name });
    await audit({ actorId: u.id, actorName: u.name, action: "fireberry.copy", meta: { ...r, failed: r.failed.length, reps: b.reps.length }, ip: await requestIp() });
    revalidatePath("/", "layout");
    const parts = [`${r.clients} לקוחות`, `${r.tasks} משימות`, `${r.meetings} פגישות`, `${r.history} רשומות היסטוריה`];
    return { message: `ההעתקה הסתיימה: ${parts.join(", ")}` + (r.failed.length ? `. ${r.failed.length} לקוחות לא הועתקו` : ""), data: r };
  });
}
