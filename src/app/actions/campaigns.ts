"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { run, type ActionResult } from "@/lib/action";
import { audit } from "@/lib/audit";
import { MetaError } from "@/lib/meta";
import {
  AdsError,
  adsErrorText,
  buildCampaign,
  connectAds,
  disconnectAds,
  pageDetails,
  refreshAccounts,
  searchCities,
  setCampaignBudget,
  setCampaignProject,
  setCampaignStatus,
  setDefaultAccount,
  syncAll,
  videoState,
  type City,
  type PageDetails,
  type VideoState,
} from "@/lib/metaAds";
import { money, wizardSchema } from "@/lib/metaAdsSpec";
import { capiDatasetId, resumeCapi, saveCapi, sendTest } from "@/lib/metaCapi";
import { prisma } from "@/lib/db";
import { ActionError, requestIp, requireActionUser } from "@/lib/session";

// Everything here needs "campaigns.manage": building, publishing and pausing campaigns spends the company's money.

/** Meta's failures and ours, as messages the screen shows. */
async function meta<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AdsError || e instanceof MetaError) throw new ActionError(adsErrorText(e));
    throw e;
  }
}

const refresh = (id?: string) => {
  revalidatePath("/campaigns");
  if (id) revalidatePath(`/campaigns/${id}`);
};

/** Builds the whole campaign on Facebook from the wizard. It stays paused until someone publishes it. */
export async function buildCampaignAction(input: unknown): Promise<ActionResult<{ id: string; warnings: string[] }>> {
  return run(async () => {
    const u = await requireActionUser("campaigns.manage");
    const w = wizardSchema.parse(input);
    const datasetId = await capiDatasetId();
    const r = await meta(() => buildCampaign(w, { id: u.id, name: u.name }, { datasetId }));
    await audit({
      actorId: u.id,
      actorName: u.name,
      action: "campaign.build",
      targetType: "campaign",
      targetId: r.campaignId,
      targetName: w.name,
      meta: { dailyBudget: w.budget.daily, ads: w.ads.length, goal: w.budget.goal },
      ip: await requestIp(),
    });
    refresh();
    return { message: "הקמפיין נבנה בפייסבוק ומחכה לפרסום. שום דבר לא רץ ולא עולה כסף עד שמפרסמים", data: { id: r.campaignId, warnings: r.warnings } };
  });
}

/** Publishes or pauses a campaign. Publishing starts spending its daily budget. */
export async function setCampaignStatusAction(id: string, status: "ACTIVE" | "PAUSED"): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("campaigns.manage");
    if (status !== "ACTIVE" && status !== "PAUSED") throw new ActionError("פעולה לא מוכרת");
    const row = await prisma.metaCampaign.findUnique({ where: { id: String(id) }, select: { id: true, name: true, publishedAt: true } });
    if (!row) throw new ActionError("הקמפיין לא נמצא");
    const r = await meta(() => setCampaignStatus(row.id, status, { id: u.id }));
    await audit({ actorId: u.id, actorName: u.name, action: status === "ACTIVE" ? "campaign.publish" : "campaign.pause", targetType: "campaign", targetId: row.id, targetName: row.name, ip: await requestIp() });
    refresh(row.id);
    if (status === "PAUSED") return { message: `הקמפיין ״${row.name}״ הושהה. המודעות מפסיקות לרוץ תוך כמה דקות` };
    const review = r.effective === "IN_PROCESS" || r.effective === "PENDING_REVIEW";
    return { message: row.publishedAt ? `הקמפיין ״${row.name}״ חזר לפעול` : `הקמפיין ״${row.name}״ פורסם${review ? ". פייסבוק בודקים את המודעות, ובדרך כלל זה לוקח עד יום" : ""}` };
  });
}

export async function setCampaignBudgetAction(id: string, daily: number): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("campaigns.manage");
    const value = z.number().min(1, "התקציב היומי קטן מדי").max(1_000_000, "התקציב היומי גדול מדי").parse(Number(daily));
    const row = await prisma.metaCampaign.findUnique({ where: { id: String(id) }, include: { account: { select: { currency: true } } } });
    if (!row) throw new ActionError("הקמפיין לא נמצא");
    const minor = await meta(() => setCampaignBudget(row.id, value));
    await audit({ actorId: u.id, actorName: u.name, action: "campaign.budget", targetType: "campaign", targetId: row.id, targetName: row.name, meta: { from: row.dailyBudget, to: minor }, ip: await requestIp() });
    refresh(row.id);
    return { message: `התקציב היומי של ״${row.name}״ עודכן ל-${money(minor, row.account.currency)}` };
  });
}

export async function setCampaignProjectAction(id: string, projectId: string | null): Promise<ActionResult> {
  return run(async () => {
    await requireActionUser("campaigns.manage");
    await meta(() => setCampaignProject(String(id), projectId || null));
    refresh(String(id));
    return { message: projectId ? "לידים חדשים מהקמפיין ייכנסו לפרויקט שנבחר" : "הקמפיין כבר לא משויך לפרויקט" };
  });
}

/** Campaigns, ads and their numbers from Facebook now, instead of waiting for the hourly sync. */
export async function syncCampaignsAction(): Promise<ActionResult> {
  return run(async () => {
    await requireActionUser("campaigns.manage");
    const r = await meta(() => syncAll());
    refresh();
    if (r.error && !r.accounts) throw new ActionError(r.error);
    return { message: r.failed ? `הנתונים עודכנו, אבל ${r.failed} חשבונות לא הצליחו: ${r.error}` : "הנתונים עודכנו מפייסבוק" };
  });
}

// ---------------------------------------------------------------- the wizard

export async function pageDetailsAction(pageId: string): Promise<ActionResult<PageDetails>> {
  return run(async () => {
    await requireActionUser("campaigns.manage");
    return { data: await meta(() => pageDetails(String(pageId))) };
  });
}

export async function searchCitiesAction(q: string): Promise<ActionResult<City[]>> {
  return run(async () => {
    await requireActionUser("campaigns.manage");
    return { data: await meta(() => searchCities(String(q ?? ""))) };
  });
}

export async function videoStateAction(videoId: string): Promise<ActionResult<VideoState>> {
  return run(async () => {
    await requireActionUser("campaigns.manage");
    return { data: await meta(() => videoState(String(videoId))) };
  });
}

// ---------------------------------------------------------------- the connection

/** A system user's token, pasted from Business Manager: it doesn't expire and belongs to no one person. */
export async function connectAdsTokenAction(token: string): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("campaigns.manage");
    const r = await meta(() => connectAds(String(token ?? ""), "system", { id: u.id, name: u.name }));
    // stages for Meta that waited for a working token go out at the next round
    await resumeCapi();
    await audit({ actorId: u.id, actorName: u.name, action: "ads.connect", meta: { accounts: r.accounts, by: "token" }, ip: await requestIp() });
    // the first numbers, in the background
    syncAll().catch((e) => console.error("[meta-ads] first sync failed", e));
    revalidatePath("/campaigns", "layout");
    const missing = r.missing.length ? `. חסרות הרשאות: ${r.missing.join(", ")}` : "";
    return { message: `חשבון המודעות חובר${r.name ? ` (${r.name})` : ""}: ${r.accounts === 1 ? "חשבון מודעות אחד" : `${r.accounts} חשבונות מודעות`}${missing}` };
  });
}

export async function disconnectAdsAction(): Promise<ActionResult> {
  return run(async () => {
    const u = await requireActionUser("campaigns.manage");
    await disconnectAds();
    await audit({ actorId: u.id, actorName: u.name, action: "ads.disconnect", ip: await requestIp() });
    revalidatePath("/campaigns", "layout");
    return { message: "החיבור לחשבון המודעות הוסר. הקמפיינים בפייסבוק ממשיכים כמו שהם, והנתונים שכבר נאספו נשארים" };
  });
}

export async function refreshAccountsAction(): Promise<ActionResult> {
  return run(async () => {
    await requireActionUser("campaigns.manage");
    const n = await meta(() => refreshAccounts());
    revalidatePath("/campaigns", "layout");
    return { message: n === 1 ? "נמצא חשבון מודעות אחד" : `נמצאו ${n} חשבונות מודעות` };
  });
}

export async function setDefaultAccountAction(id: string): Promise<ActionResult> {
  return run(async () => {
    await requireActionUser("campaigns.manage");
    await meta(() => setDefaultAccount(String(id)));
    revalidatePath("/campaigns", "layout");
    return { message: "קמפיינים חדשים ייבנו בחשבון הזה" };
  });
}

// ---------------------------------------------------------------- results back to Meta

const capiSchema = z.object({
  enabled: z.boolean(),
  datasetId: z.string().trim().max(40),
  token: z.string().trim().max(1000).nullable(),
  clearToken: z.boolean(),
});

export async function saveCapiAction(input: z.input<typeof capiSchema>): Promise<ActionResult<{ warning: string | null }>> {
  return run(async () => {
    const u = await requireActionUser("campaigns.manage");
    const d = capiSchema.parse(input);
    const r = await meta(() => saveCapi(d));
    await audit({ actorId: u.id, actorName: u.name, action: "capi.settings", meta: { enabled: d.enabled, dataset: d.datasetId }, ip: await requestIp() });
    revalidatePath("/campaigns", "layout");
    return {
      message: d.enabled ? `נשמר. מעכשיו כל שלב בטיפול בליד מפייסבוק נשלח לפייסבוק${r.datasetName ? ` (מערך הנתונים ״${r.datasetName}״)` : ""}` : "נשמר. השליחה לפייסבוק כבויה",
      data: { warning: r.warning },
    };
  });
}

export async function sendTestEventAction(code: string): Promise<ActionResult> {
  return run(async () => {
    await requireActionUser("campaigns.manage");
    const r = await meta(() => sendTest(String(code ?? "")));
    if (!r.received) throw new ActionError("פייסבוק לא אישרו שהאירוע התקבל");
    return { message: `אירוע הבדיקה נשלח${r.real ? " (על הליד האחרון מפייסבוק)" : ""}. הוא אמור להופיע בלשונית Test events במנהל האירועים תוך דקה` };
  });
}
