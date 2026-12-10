// The archive list's columns, per kind: what each shows, which ones show at first, and how each sorts.
import type { ArchiveKind } from "@/lib/archive";

export type ArchiveColumn = {
  key: string;
  label: string;
  fixed?: boolean;
  /** hidden until the person turns it on */
  off?: boolean;
  /** the SQL it sorts by (r is the ArchiveRecord row); a fixed list, never from the address */
  sql: string;
  /** the first click: names from א, dates from the newest */
  first?: "asc" | "desc";
};

const j = (k: string) => `(r."data" ->> '${k}')`;
const AT = { sql: `r."at"`, first: "desc" as const };

export const ARCHIVE_COLUMNS: Record<ArchiveKind, ArchiveColumn[]> = {
  lead: [
    { key: "name", label: "שם", fixed: true, sql: `r."name"` },
    { key: "phone", label: "טלפון", sql: `r."phone"` },
    { key: "email", label: "אימייל", off: true, sql: j("email") },
    { key: "source", label: "מקור הגעה", sql: j("source") },
    { key: "project", label: "פרויקט", sql: `r."project"` },
    { key: "status", label: "סטטוס", sql: `r."status"` },
    { key: "lostReason", label: "סיבת אי-סגירה", off: true, sql: j("lostReason") },
    { key: "owner", label: "מנהל לקוח", sql: `r."owner"` },
    { key: "createdBy", label: "נוצר על ידי", off: true, sql: j("createdBy") },
    { key: "meetings", label: "פגישות", off: true, sql: `jsonb_array_length(COALESCE(r."data" -> 'meetings', '[]'::jsonb))`, first: "desc" },
    { key: "lastActivity", label: "פעילות אחרונה", off: true, sql: j("lastActivityAt"), first: "desc" },
    { key: "closedAt", label: "נסגר", off: true, sql: j("closedAt"), first: "desc" },
    { key: "at", label: "נוצר", ...AT },
  ],
  meeting: [
    { key: "name", label: "שם", fixed: true, sql: `r."name"` },
    { key: "phone", label: "טלפון", off: true, sql: `r."phone"` },
    { key: "subject", label: "נושא", off: true, sql: j("subject") },
    { key: "source", label: "מקור הגעה", off: true, sql: j("source") },
    { key: "project", label: "פרויקט", sql: `r."project"` },
    { key: "place", label: "מקום", off: true, sql: j("place") },
    { key: "status", label: "סטטוס", sql: `r."status"` },
    { key: "owner", label: "נפגשים עם", sql: `r."owner"` },
    { key: "setBy", label: "קבע את הפגישה", off: true, sql: j("setBy") },
    { key: "at", label: "מועד", ...AT },
  ],
  task: [
    { key: "name", label: "משימה", fixed: true, sql: `r."name"` },
    { key: "client", label: "לקוח", sql: j("client") },
    { key: "status", label: "סטטוס", sql: `r."status"` },
    { key: "owner", label: "של מי", sql: `r."owner"` },
    { key: "createdBy", label: "נוצרה על ידי", off: true, sql: j("createdBy") },
    { key: "doneAt", label: "בוצעה", off: true, sql: j("doneAt"), first: "desc" },
    { key: "at", label: "עד מתי", ...AT },
  ],
  project: [
    { key: "name", label: "פרויקט", fixed: true, sql: `r."name"` },
    { key: "fullName", label: "שם מלא", off: true, sql: j("fullName") },
    { key: "place", label: "מקום", off: true, sql: j("place") },
    { key: "status", label: "סטטוס", sql: `r."status"` },
    { key: "at", label: "נוצר", ...AT },
  ],
};

/** The sort in the address, if it names a column of this kind; else the newest first, as before. */
export function archiveSort(kind: ArchiveKind, sort: string | undefined, dir: string | undefined): { col: ArchiveColumn; dir: "asc" | "desc"; chosen: boolean } {
  const cols = ARCHIVE_COLUMNS[kind];
  const col = cols.find((c) => c.key === sort);
  if (!col) return { col: cols.find((c) => c.key === "at")!, dir: "desc", chosen: false };
  return { col, dir: dir === "asc" || dir === "desc" ? dir : (col.first ?? "asc"), chosen: true };
}
