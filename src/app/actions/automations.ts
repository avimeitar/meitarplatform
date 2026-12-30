"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { run, type ActionResult } from "@/lib/action";
import { audit } from "@/lib/audit";
import { AUTOS, isAutoKey, setAuto } from "@/lib/automations";
import { capiCheck, saveCapi } from "@/lib/capi";
import { isCostKind, isMonth, setCost, setLeadPrice } from "@/lib/crm/campaigns";
import { prisma } from "@/lib/db";
import { ActionError, isManagement, requestIp, requireActionUser } from "@/lib/session";

/** Automations, campaign costs and what goes back to Meta are for the system administrators only. */
async function admin() {
  const u = await requireActionUser();
  if (!isManagement(u)) throw new ActionError("רק מנהל מערכת יכול לשנות את זה");
  return u;
}

const tplId = z.string().trim().max(40).nullable();
const autoInput = z.object({ key: z.string(), on: z.boolean(), templateId: tplId, steps: z.array(tplId).max(3).optional() });

export async function saveAutomationAction(input: unknown): Promise<ActionResult> {
  return run(async () => {
    const u = await admin();
    const x = autoInput.parse(input);
    if (!isAutoKey(x.key)) throw new ActionError("אוטומציה לא מוכרת");
    const meta = AUTOS[x.key];
    let templateId: string | null = null;
    if (meta.wa) {
      if (x.templateId) {
        const t = await prisma.waTemplate.findUnique({ where: { id: x.templateId }, select: { status: true } });
        if (!t) throw new ActionError("התבנית לא נמצאה");
        if (x.on && t.status !== "APPROVED") throw new ActionError("אפשר להפעיל רק עם תבנית ש-Meta אישרה");
        templateId = x.templateId;
      }
      if (x.on && !templateId) throw new ActionError("צריך לבחור תבנית לפני שמפעילים");
    }
    // the later messages of a run: any template that exists (one Meta hasn't approved yet waits for its approval)
    const steps = x.steps?.map((s, i) => (i === 0 ? templateId : s || null));
    for (const s of steps?.slice(1) ?? []) if (s && !(await prisma.waTemplate.findUnique({ where: { id: s }, select: { id: true } }))) throw new ActionError("התבנית לא נמצאה");
    await setAuto(x.key, { on: x.on, templateId, steps });
    await audit({ actorId: u.id, actorName: u.name, action: "automations.save", meta: { key: x.key, on: x.on, templateId }, ip: await requestIp() });
    revalidatePath("/automations");
    return { message: x.on ? `״${meta.title}״ פועלת` : `״${meta.title}״ כבויה` };
  });
}

const capiInput = z.object({
  on: z.boolean(),
  datasetId: z.string().trim().regex(/^\d{0,25}$/, "מזהה ה-Dataset הוא מספר"),
  token: z.string().trim().max(1000).optional(),
  testCode: z.string().trim().max(40),
});

export async function saveCapiAction(input: unknown): Promise<ActionResult> {
  return run(async () => {
    const u = await admin();
    const x = capiInput.parse(input);
    const s = await saveCapi({ ...x, token: x.token || undefined });
    if (x.on && (!s.datasetId || !s.token)) {
      await saveCapi({ ...x, on: false, token: undefined });
      throw new ActionError("כדי להפעיל צריך מזהה Dataset ומפתח גישה");
    }
    await audit({ actorId: u.id, actorName: u.name, action: "capi.save", meta: { on: s.on, datasetId: s.datasetId, test: !!s.testCode, tokenChanged: !!x.token }, ip: await requestIp() });
    revalidatePath("/automations");
    return { message: "נשמר" };
  });
}

export async function checkCapiAction(): Promise<ActionResult> {
  return run(async () => {
    await admin();
    const r = await capiCheck();
    if (!r.ok) throw new ActionError(`Meta לא קיבלה את אירוע הבדיקה: ${r.text}`);
    return { message: `אירוע הבדיקה התקבל. ${r.text}` };
  });
}

const costInput = z.object({ kind: z.string(), name: z.string().trim().min(1, "צריך שם").max(200), month: z.string(), amount: z.number().int().min(0).max(100_000_000).nullable() });

/** A source's price for each lead, from the month shown on: the month's cost is that times its leads. */
export async function saveLeadPriceAction(input: unknown): Promise<ActionResult> {
  return run(async () => {
    const u = await admin();
    const x = costInput.omit({ kind: true }).parse(input);
    if (!isMonth(x.month)) throw new ActionError("חלק מהפרטים לא תקינים");
    await setLeadPrice(x.name, x.month, x.amount);
    await audit({ actorId: u.id, actorName: u.name, action: "campaigns.leadPrice", meta: x, ip: await requestIp() });
    revalidatePath("/campaigns");
    return { message: x.amount ? `המחיר לליד נשמר: ₪${x.amount.toLocaleString("he-IL")} לכל ליד מ״${x.name}״, מהחודש הזה והלאה` : `המחיר לליד של ״${x.name}״ הוסר מהחודש הזה והלאה` };
  });
}

export async function saveCostAction(input: unknown): Promise<ActionResult> {
  return run(async () => {
    const u = await admin();
    const x = costInput.parse(input);
    if (!isCostKind(x.kind) || !isMonth(x.month)) throw new ActionError("חלק מהפרטים לא תקינים");
    await setCost(x.kind, x.name, x.month, x.amount);
    await audit({ actorId: u.id, actorName: u.name, action: "campaigns.cost", meta: x, ip: await requestIp() });
    revalidatePath("/campaigns");
    return { message: x.amount ? "העלות נשמרה" : "העלות נמחקה" };
  });
}
