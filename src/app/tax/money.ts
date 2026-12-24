/** "₪12,400", or a dash */
export const ils = (n: number | null | undefined) => (n == null ? "—" : "₪" + Math.round(n).toLocaleString("he-IL"));
export const int = (n: number) => n.toLocaleString("he-IL");
export const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
export const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
