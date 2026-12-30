// The two kinds of tax leads, each from its own campaigns: tax refunds and betterment tax (מס שבח).
// A campaign's kind is guessed from its name ("שבח" in it) until someone picks it on the costs screen.

export const TAX_TYPES = { refund: "החזרי מס", gain: "מס שבח" } as const;
export type TaxType = keyof typeof TAX_TYPES;
export const TAX_TYPE_KEYS = Object.keys(TAX_TYPES) as TaxType[];
export const isTaxType = (s: unknown): s is TaxType => typeof s === "string" && s in TAX_TYPES;

export const guessTaxType = (campaign: string): TaxType => (/שבח/.test(campaign) ? "gain" : "refund");
