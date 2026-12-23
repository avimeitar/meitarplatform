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

