// The clients list's columns, for "עמודות".

/** The clients list's columns, for "עמודות": the name always shows; the email and the last activity only when turned on. */
export const LEAD_COLUMNS: { key: string; label: string; fixed?: boolean }[] = [
  { key: "name", label: "שם", fixed: true },
  { key: "phone", label: "טלפון" },
  { key: "email", label: "אימייל" },
  { key: "created", label: "נוצר" },
  { key: "source", label: "מקור הגעה" },
  { key: "project", label: "פרויקט" },
  { key: "status", label: "סטטוס" },
  { key: "level", label: "רמה" },
  { key: "owner", label: "מנהל לקוח" },
  { key: "next", label: "מתי לחזור" },
  { key: "activity", label: "פעילות אחרונה" },
];
export const LEAD_COLUMNS_OFF = ["email", "activity"];
