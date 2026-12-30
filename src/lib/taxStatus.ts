// The tax refund statuses and reasons: shared by the screens and the server.
export const TAX_STATUS = {
  new: { l: "חדש", tone: "new" },
  noans: { l: "אין מענה", tone: "wait" },
  working: { l: "בטיפול", tone: "work" },
  docs: { l: "ממתין למסמכים", tone: "wait" },
  filed: { l: "הוגש לרשות המסים", tone: "work" },
  refunded: { l: "הכסף הוחזר", tone: "won" },
  lost: { l: "לא רלוונטי", tone: "lost" },
} as const;
export type TaxStatus = keyof typeof TAX_STATUS;
export const TAX_ORDER = Object.keys(TAX_STATUS) as TaxStatus[];
export const isTaxStatus = (s: string): s is TaxStatus => Object.prototype.hasOwnProperty.call(TAX_STATUS, s);
/** still being handled: on the way to a refund */
export const TAX_OPEN: TaxStatus[] = ["new", "noans", "working", "docs", "filed"];
export const TAX_LOST_REASONS = ["לא זכאי", "לא עונה", "כבר הגיש", "לא מעוניין", "מספר שגוי", "אחר"];
export const NO_CAMPAIGN = "ללא קמפיין";


/** The two campaigns the tax refunds run: income tax refunds, and capital gains tax (מס שבח) on a property sale. */
export const TAX_TOPICS = { refund: "החזרי מס", shevach: "מס שבח" } as const;
export type TaxTopic = keyof typeof TAX_TOPICS;
export const isTaxTopic = (s: unknown): s is TaxTopic => s === "refund" || s === "shevach";
/** What the screens show: one of them, or both. */
export type TaxScope = TaxTopic | "all";
export const TAX_SCOPE_COOKIE = "tax.scope";

/** A lead is about capital gains tax when anything that came with it says so (the sheet's column, the campaign, the form). */
export function topicOf(values: unknown[]): TaxTopic {
  return values.some((v) => typeof v === "string" && v.includes("שבח")) ? "shevach" : "refund";
}
