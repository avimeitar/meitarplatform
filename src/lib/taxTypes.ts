// Where each campaign's kind is kept. The names and the guess live in taxTypeNames (also used in the browser).
import { prisma } from "@/lib/db";
import { guessTaxType, isTaxType, type TaxType } from "./taxTypeNames";
export * from "./taxTypeNames";

const KEY = "tax.campaignTypes";


export type TaxTypeMap = Record<string, TaxType>;

export async function taxTypeMap(): Promise<TaxTypeMap> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  const v = (row?.value ?? {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(v).filter(([, t]) => isTaxType(t))) as TaxTypeMap;
}

/** The kind of a campaign: the one picked for it, or the guess from its name. */
export const typeOf = (map: TaxTypeMap, campaign: string): TaxType => map[campaign] ?? guessTaxType(campaign);

export async function setCampaignType(campaign: string, type: TaxType): Promise<void> {
  const map = await taxTypeMap();
  if (type === guessTaxType(campaign)) delete map[campaign];
  else map[campaign] = type;
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: map }, update: { value: map } });
}
