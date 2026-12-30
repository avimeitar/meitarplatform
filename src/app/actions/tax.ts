"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/lib/action";
import { audit } from "@/lib/audit";
import { isMonth } from "@/lib/crm/campaigns";
import { prisma } from "@/lib/db";
import { parseCsv } from "@/lib/fireberry";
import { normalizePhone } from "@/lib/phone";
import { ActionError, isManagement, requestIp, requireActionUser } from "@/lib/session";
import { addTaxSheet, removeTaxSheet, syncTaxSheets, TaxSheetError } from "@/lib/taxSheets";
import { disconnectTaxMeta, setTaxMetaAccount, setTaxMetaToken, syncTaxMeta, TaxMetaError, taxMetaAccounts, type AdAccount } from "@/lib/taxMeta";
import { isTaxType, setCampaignType, TAX_TYPES } from "@/lib/taxTypes";
import { isTaxStatus, newTaxKey, rowTime, setTaxCost, setTaxOwners, takeTaxLead, TAX_STATUS, taxAllowed, taxOwners } from "@/lib/tax";

/** A system administrator whom the tax refunds belong to. */
async function taxUser() {
  const u = await requireActionUser();
  if (!(await taxAllowed(u))) throw new ActionError("אין לך גישה להחזרי המס");
  return u;
}

const done = () => revalidatePath("/tax", "layout");

async function lead(id: string) {
  const l = await prisma.taxLead.findUnique({ where: { id: String(id) } });
  if (!l) throw new ActionError("הליד לא נמצא");
  return l;
}

export async function setTaxStatusAction(id: string, status: string, reason?: string): Promise<ActionResult> {
  return run(async () => {
    const u = await taxUser();
    if (!isTaxStatus(status)) throw new ActionError("סטטוס לא מוכר");
    const l = await lead(id);
    if (l.status === status && status !== "noans") return { message: "לא היה מה לשנות" };
    const why = status === "lost" ? String(reason || "אחר").slice(0, 80) : null;
    await prisma.$transaction([
      prisma.taxLead.update({
        where: { id: l.id },
        // no answer: try again in two hours
        data: { status, lostReason: why, ...(status === "noans" ? { nextAt: new Date(Date.now() + 2 * 3600_000) } : status === "lost" || status === "refunded" ? { nextAt: null } : {}) },
      }),
      prisma.taxNote.create({ data: { leadId: l.id, kind: "status", text: `${TAX_STATUS[status].l}${why ? ` · ${why}` : ""}`, byName: u.name } }),
    ]);
    done();
    return { message: `סומן ״${TAX_STATUS[status].l}״` };
  });
}

export async function addTaxNoteAction(id: string, text: string, kind: "note" | "call" = "note"): Promise<ActionResult> {
  return run(async () => {
    const u = await taxUser();
    const t = String(text ?? "").trim();
    if (!t) throw new ActionError("צריך לכתוב משהו");
    if (t.length > 8000) throw new ActionError("ההערה ארוכה מדי");
    const l = await lead(id);
    await prisma.taxNote.create({ data: { leadId: l.id, kind: kind === "call" ? "call" : "note", text: t, byName: u.name } });
    await prisma.taxLead.update({ where: { id: l.id }, data: { updatedAt: new Date() } });
    done();
    return { message: "נשמר" };
  });
}

const money = (v: unknown) => {
  if (v === "" || v == null) return null;
  const n = Math.round(Number(String(v).replace(/[,₪\s]/g, "")));
  if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw new ActionError("סכום לא תקין");
  return n;
};

export async function updateTaxLeadAction(id: string, d: { name?: string; email?: string; refund?: string | number | null; fee?: string | number | null; nextAt?: string | null; campaign?: string }): Promise<ActionResult> {
  return run(async () => {
    await taxUser();
    const l = await lead(id);
    const data: Record<string, unknown> = {};
    if (d.name !== undefined) {
      const n = String(d.name).trim();
      if (n.length < 2) throw new ActionError("השם קצר מדי");
      data.name = n.slice(0, 120);
    }
    if (d.email !== undefined) data.email = String(d.email).trim().slice(0, 200) || null;
    if (d.campaign !== undefined) data.campaign = String(d.campaign).trim().slice(0, 200) || null;
    if (d.refund !== undefined) data.refund = money(d.refund);
    if (d.fee !== undefined) data.fee = money(d.fee);
    if (d.nextAt !== undefined) {
      const t = d.nextAt ? new Date(d.nextAt) : null;
      if (t && Number.isNaN(t.getTime())) throw new ActionError("תאריך לא תקין");
      data.nextAt = t;
    }
    await prisma.taxLead.update({ where: { id: l.id }, data });
    done();
    return { message: "נשמר" };
  });
}

export async function addTaxLeadAction(d: { name: string; phone: string; email?: string; campaign?: string; note?: string }): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const u = await taxUser();
    const r = await takeTaxLead({ name: d.name, phone: d.phone, email: d.email ?? "", campaign: d.campaign ?? "" }, { by: u.name });
    if (!r.ok) throw new ActionError(normalizePhone(d.phone) ? "חסרים פרטים" : "מספר הטלפון לא תקין");
    if (d.note?.trim()) await prisma.taxNote.create({ data: { leadId: r.id, text: d.note.trim().slice(0, 8000), byName: u.name } });
    done();
    return { message: r.created ? "הליד נוסף" : "הליד כבר היה. נוסף לו שנכנס שוב", data: { id: r.id } };
  });
}

export async function deleteTaxLeadAction(id: string): Promise<ActionResult> {
  return run(async () => {
    const u = await taxUser();
    const l = await lead(id);
    await prisma.taxLead.delete({ where: { id: l.id } });
    await audit({ actorId: u.id, actorName: u.name, action: "tax.delete", meta: { name: l.name }, ip: await requestIp() });
    done();
    return { message: "הליד נמחק" };
  });
}

export async function setTaxCostAction(campaign: string, month: string, amount: string | number | null): Promise<ActionResult> {
  return run(async () => {
    await taxUser();
    const c = String(campaign ?? "").trim().slice(0, 200);
    if (!c) throw new ActionError("צריך שם קמפיין");
    if (!isMonth(month)) throw new ActionError("חודש לא תקין");
    await setTaxCost(c, month, money(amount));
    done();
    return { message: "העלות נשמרה" };
  });
}

export async function newTaxKeyAction(): Promise<ActionResult<{ key: string }>> {
  return run(async () => {
    const u = await taxUser();
    const key = await newTaxKey();
    await audit({ actorId: u.id, actorName: u.name, action: "tax.key", ip: await requestIp() });
    done();
    return { message: "נוצרה כתובת חדשה. הכתובת הקודמת כבר לא עובדת", data: { key } };
  });
}

/** Rows of the Google Sheet, downloaded as CSV: each row a lead, by the names in the first row. */
export async function importTaxCsvAction(text: string): Promise<ActionResult<{ created: number; again: number; failed: number; reasons: string[] }>> {
  return run(async () => {
    const u = await taxUser();
    if (typeof text !== "string" || !text.trim()) throw new ActionError("הקובץ ריק");
    if (text.length > 15_000_000) throw new ActionError("הקובץ גדול מדי");
    const rows = parseCsv(text).filter((r) => r.some((c) => c.trim()));
    if (rows.length < 2) throw new ActionError("אין שורות בקובץ");
    const head = rows[0].map((h) => h.trim());
    let created = 0;
    let again = 0;
    let failed = 0;
    const reasons = new Set<string>();
    for (const r of rows.slice(1, 20_001)) {
      const body = Object.fromEntries(head.map((h, i) => [h || `col${i}`, r[i] ?? ""]));
      const res = await takeTaxLead(body, { at: rowTime(body), by: u.name });
      if (!res.ok) {
        failed++;
        reasons.add(/^Missing phone/.test(res.error) ? "בלי טלפון" : /phone number/.test(res.error) ? "טלפון לא תקין" : "שורה לא תקינה");
      } else if (res.created) created++;
      else again++;
    }
    await audit({ actorId: u.id, actorName: u.name, action: "tax.import", meta: { created, again, failed }, ip: await requestIp() });
    done();
    return { message: `נכנסו ${created} לידים חדשים${again ? `, ${again} כבר היו` : ""}${failed ? `, ${failed} דולגו` : ""}`, data: { created, again, failed, reasons: [...reasons].slice(0, 5) } };
  });
}

export async function setTaxOwnersAction(ids: string[]): Promise<ActionResult> {
  return run(async () => {
    const u = await taxUser();
    const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
    if (!list.includes(u.id)) list.unshift(u.id);
    const users = await prisma.user.findMany({ where: { id: { in: list }, active: true, deletedAt: null }, include: { role: true } });
    const { permsOfRole } = await import("@/lib/users");
    const ok = users.filter((x) => isManagement({ permissions: [...permsOfRole(x.role)] })).map((x) => x.id);
    await setTaxOwners(ok.includes(u.id) ? ok : [u.id, ...ok]);
    await audit({ actorId: u.id, actorName: u.name, action: "tax.owners", meta: { owners: (await taxOwners()).length }, ip: await requestIp() });
    done();
    return { message: "נשמר" };
  });
}

// ---------------------------------------------------------------- the ad account on Facebook: costs by themselves

async function metaRun<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof TaxMetaError) throw new ActionError(e.message);
    throw e;
  }
}

export async function setTaxMetaTokenAction(token: string): Promise<ActionResult<{ accounts: AdAccount[] }>> {
  return run(async () => {
    const u = await taxUser();
    const accounts = await metaRun(() => setTaxMetaToken(String(token ?? "")));
    await audit({ actorId: u.id, actorName: u.name, action: "tax.meta", targetName: "חיבור", ip: await requestIp() });
    done();
    return { message: accounts.length === 1 ? "המפתח עובד. נשאר לבחור את החשבון" : `המפתח עובד, ויש לו ${accounts.length} חשבונות מודעות. בוחרים את של החזרי המס`, data: { accounts } };
  });
}

export async function taxMetaAccountsAction(): Promise<ActionResult<{ accounts: AdAccount[] }>> {
  return run(async () => {
    await taxUser();
    return { data: { accounts: await metaRun(() => taxMetaAccounts()) } };
  });
}

export async function setTaxMetaAccountAction(id: string): Promise<ActionResult> {
  return run(async () => {
    await taxUser();
    await metaRun(() => setTaxMetaAccount(String(id ?? "").replace(/^act_/, "")));
    const r = await metaRun(() => syncTaxMeta());
    done();
    return { message: `החשבון חובר. נמשכו העלויות של ${r.campaigns} קמפיינים מ-${r.months.length} חודשים` };
  });
}

export async function syncTaxMetaAction(): Promise<ActionResult> {
  return run(async () => {
    await taxUser();
    const r = await metaRun(() => syncTaxMeta());
    done();
    return { message: r.campaigns ? `העלויות עודכנו: ${r.campaigns} קמפיינים, ₪${r.total.toLocaleString("he-IL")}` : "העלויות עודכנו. אין הוצאה בתקופה הזאת" };
  });
}

export async function disconnectTaxMetaAction(): Promise<ActionResult> {
  return run(async () => {
    const u = await taxUser();
    await disconnectTaxMeta();
    await audit({ actorId: u.id, actorName: u.name, action: "tax.meta", targetName: "ניתוק", ip: await requestIp() });
    done();
    return { message: "חשבון המודעות נותק. העלויות שכבר נמשכו נשארות" };
  });
}

// ---------------------------------------------------------------- Google Sheets the system reads by itself

async function sheetRun<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof TaxSheetError) throw new ActionError(e.message);
    throw e;
  }
}

export async function addTaxSheetAction(url: string, label: string, platform: string): Promise<ActionResult> {
  return run(async () => {
    const u = await taxUser();
    const s = await sheetRun(() => addTaxSheet(String(url ?? ""), String(label ?? ""), String(platform ?? "")));
    await audit({ actorId: u.id, actorName: u.name, action: "tax.sheet", meta: { add: s.label }, ip: await requestIp() });
    // the first read brings in everything already in it
    const r = await sheetRun(() => syncTaxSheets());
    done();
    return { message: `הגיליון חובר. נכנסו ${r.created} לידים חדשים${r.skipped ? `, ${r.skipped} כבר היו או שהם לידי בדיקה` : ""}${r.failed ? `, ${r.failed} דולגו (טלפון לא תקין)` : ""}` };
  });
}

export async function syncTaxSheetsAction(): Promise<ActionResult> {
  return run(async () => {
    await taxUser();
    const r = await syncTaxSheets();
    done();
    return { message: r.created || r.again ? `נכנסו ${r.created} לידים חדשים${r.again ? `, ${r.again} נכנסו שוב` : ""}` : "אין לידים חדשים בגיליון" };
  });
}

export async function removeTaxSheetAction(id: string): Promise<ActionResult> {
  return run(async () => {
    const u = await taxUser();
    await removeTaxSheet(String(id));
    await audit({ actorId: u.id, actorName: u.name, action: "tax.sheet", meta: { remove: String(id) }, ip: await requestIp() });
    done();
    return { message: "הגיליון נותק. הלידים שכבר נכנסו נשארים" };
  });
}

/** Which kind a campaign is: tax refunds or betterment tax. */
export async function setTaxCampaignTypeAction(campaign: string, type: string): Promise<ActionResult> {
  return run(async () => {
    await taxUser();
    const c = String(campaign ?? "").trim().slice(0, 200);
    if (!c) throw new ActionError("צריך שם קמפיין");
    if (!isTaxType(type)) throw new ActionError("סוג לא תקין");
    await setCampaignType(c, type);
    done();
    return { message: `${c}: ${TAX_TYPES[type]}` };
  });
}
