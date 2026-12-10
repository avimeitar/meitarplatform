// A client's say on marketing messages: the consent they gave, and asking to be removed. Removal wins: a client
// who asked to be removed gets no broadcast and no marketing template until someone undoes it on the client's card.
import { prisma } from "@/lib/db";

export type OptOutHow = "word" | "button" | "meta" | "manual";

const HOW_TEXT: Record<OptOutHow, string> = {
  word: "הלקוח ביקש הסרה מהודעות שיווקיות בהודעת וואטסאפ",
  button: "הלקוח לחץ על ״הסרה מהרשימה״ בהודעת וואטסאפ",
  meta: "הלקוח ביקש מוואטסאפ להפסיק לקבל הודעות שיווקיות מהעסק",
  manual: "סומנה הסרה מהודעות שיווקיות",
};

export const OPT_OUT_LABEL: Record<string, string> = { word: "בהודעת וואטסאפ", button: "בכפתור ההסרה", meta: "דרך וואטסאפ", manual: "ידנית" };

/** Marks the removal (once), and takes the client out of broadcasts that have not reached them yet. */
export async function setOptOut(leadId: string, how: OptOutHow, by: { id: string; name: string } | null): Promise<boolean> {
  const r = await prisma.lead.updateMany({ where: { id: leadId, optOutAt: null }, data: { optOutAt: new Date(), optOutHow: how } });
  if (!r.count) return false;
  await prisma.broadcastRecipient.updateMany({ where: { leadId, status: "QUEUED" }, data: { status: "SKIPPED", error: "ביקש הסרה מהודעות שיווקיות" } });
  await prisma.activity.create({ data: { leadId, kind: "system", text: HOW_TEXT[how], userId: by?.id ?? null } });
  return true;
}

export async function clearOptOut(leadId: string, by: { id: string; name: string }): Promise<void> {
  const r = await prisma.lead.updateMany({ where: { id: leadId, optOutAt: { not: null } }, data: { optOutAt: null, optOutHow: null } });
  if (r.count) await prisma.activity.create({ data: { leadId, kind: "system", text: "ההסרה מהודעות שיווקיות בוטלה", userId: by.id } });
}

export async function setConsent(leadId: string, on: boolean, by: { id: string; name: string }): Promise<void> {
  const r = await prisma.lead.updateMany({
    where: { id: leadId, consent: !on },
    data: on ? { consent: true, consentAt: new Date(), consentFrom: `סומן ידנית על ידי ${by.name}` } : { consent: false, consentAt: null, consentFrom: null },
  });
  if (r.count) await prisma.activity.create({ data: { leadId, kind: "system", text: on ? "סומן שהלקוח אישר לקבל הודעות שיווקיות" : "סומן שהלקוח לא אישר לקבל הודעות שיווקיות", userId: by.id } });
}
