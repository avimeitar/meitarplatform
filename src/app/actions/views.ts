"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { run, type ActionResult } from "@/lib/action";
import { prisma } from "@/lib/db";
import { canEditView, cleanParams, MAX_NAME, ownedParams, viewHref } from "@/lib/savedViews";
import { ActionError, can, requireActionUser } from "@/lib/session";

const refresh = () => revalidatePath("/", "layout");
const nameSchema = z.string().trim().min(2, "צריך לתת שם לתצוגה").max(MAX_NAME, `השם ארוך מדי. עד ${MAX_NAME} תווים`);

const saveSchema = z.object({
  name: nameSchema,
  share: z.enum(["me", "team", "user"]).default("me"),
  forUserId: z.string().trim().max(60).optional().nullable(),
  params: z.record(z.string(), z.unknown()),
});

/** Saves what is on screen as a view. Agents save for themselves; a manager can also share it with the team or make it for one agent. */
export async function saveViewAction(input: z.input<typeof saveSchema>): Promise<ActionResult<{ id: string; href: string }>> {
  return run(async () => {
    const u = await requireActionUser();
    const manager = can(u, "leads.assign");
    const d = saveSchema.parse(input);
    if (!manager && d.share !== "me") throw new ActionError("רק מנהלים יכולים לשתף תצוגה עם אחרים");
    let forUserId: string | null = null;
    if (d.share === "user") {
      const agent = d.forUserId ? await prisma.user.findFirst({ where: { id: d.forUserId, active: true, deletedAt: null }, select: { id: true } }) : null;
      if (!agent) throw new ActionError("צריך לבחור למי התצוגה", "forUserId");
      forUserId = agent.id;
    }
    // an agent's view, and a view made for an agent, are about that agent's clients
    const params = ownedParams(cleanParams(d.params), forUserId ?? (manager ? null : u.id));
    const v = await prisma.savedView.create({ data: { name: d.name, shareWith: d.share, createdById: u.id, forUserId, params } });
    refresh();
    return { message: `התצוגה ״${v.name}״ נשמרה`, data: { id: v.id, href: viewHref(v) } };
  });
}

async function editable(id: string) {
  const u = await requireActionUser();
  const v = await prisma.savedView.findUnique({ where: { id: String(id) } });
  if (!v) throw new ActionError("התצוגה לא נמצאה");
  if (!canEditView(v, u)) throw new ActionError("את התצוגה הזו הכין מנהל. אפשר לשמור עותק משלך");
  return { u, v };
}

/** The view takes what is on screen now. */
export async function updateViewAction(id: string, params: Record<string, unknown>): Promise<ActionResult<{ href: string }>> {
  return run(async () => {
    const { u, v } = await editable(id);
    const owner = v.forUserId ?? (v.createdById === u.id && !can(u, "leads.assign") ? u.id : (cleanParams(v.params).owner ?? null));
    const next = await prisma.savedView.update({ where: { id: v.id }, data: { params: ownedParams(cleanParams(params), v.shareWith === "team" ? null : owner) } });
    refresh();
    return { message: `התצוגה ״${v.name}״ עודכנה`, data: { href: viewHref(next) } };
  });
}

export async function renameViewAction(id: string, name: string): Promise<ActionResult> {
  return run(async () => {
    const { v } = await editable(id);
    const n = nameSchema.parse(name);
    await prisma.savedView.update({ where: { id: v.id }, data: { name: n } });
    refresh();
    return { message: `השם שונה ל״${n}״` };
  });
}

export async function deleteViewAction(id: string): Promise<ActionResult> {
  return run(async () => {
    const { v } = await editable(id);
    await prisma.savedView.delete({ where: { id: v.id } });
    refresh();
    return { message: `התצוגה ״${v.name}״ נמחקה` };
  });
}
