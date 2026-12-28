// Every permission the system checks, with the wording managers see on the permissions screen.
export const PERMISSIONS = {
  "leads.view_all": { group: "לקוחות", label: "לראות את כל הלקוחות, גם של סוכנים אחרים" },
  "leads.create": { group: "לקוחות", label: "להוסיף לקוחות" },
  "leads.edit": { group: "לקוחות", label: "לעדכן לקוחות: פרטים, שיחות, סטטוס ופגישות" },
  "leads.assign": { group: "לקוחות", label: "לשייך לקוחות לסוכנים" },
  "leads.transfer": { group: "לקוחות", label: "להעביר לקוח לסוכן אחר מכרטיס הלקוח" },
  "leads.bulk": { group: "לקוחות", label: "פעולות על כמה לקוחות יחד" },
  "leads.bulk_message": { group: "לקוחות", label: "לשלוח וואטסאפ לכמה לקוחות יחד מהוואטסאפ האישי, אחד אחד" },
  "leads.delete": { group: "לקוחות", label: "למחוק לקוחות" },
  "leads.export": { group: "לקוחות", label: "לייצא לקוחות לקובץ" },
  "leads.import": { group: "לקוחות", label: "לייבא לקוחות מקובץ, למשל מפיירברי" },
  "meetings.manage_all": { group: "פגישות ומשימות", label: "לעדכן פגישות של אנשים אחרים" },
  "tasks.assign": { group: "פגישות ומשימות", label: "לראות את המשימות של כולם ולתת משימות לכל אחד" },
  "tasks.give": { group: "פגישות ומשימות", label: "לתת משימה לאדם אחר" },
  "reports.view": { group: "דוחות", label: "לראות את דשבורד המנהל, הביצועים, הפרויקטים והעסקאות" },
  "hours.manage": { group: "שעות עבודה", label: "לראות ולתקן את שעות העבודה של כולם, ולייצא לשכר" },
  "whatsapp.chat": { group: "וואטסאפ", label: "לראות את השיחות במספר העסקי ולענות ללקוחות" },
  "whatsapp.send": { group: "וואטסאפ", label: "לשלוח דיוורים מהמספר העסקי לכמה לקוחות יחד" },
  "whatsapp.templates": { group: "וואטסאפ", label: "לנסח תבניות וואטסאפ ולהגיש אותן לאישור Meta" },
  "whatsapp.unassigned": { group: "וואטסאפ", label: "לראות שיחות ממספרים שאינם לקוחות (״לא משויכים״)" },
  "whatsapp.add_lead": { group: "וואטסאפ", label: "להוסיף כלקוח שיחה ממספר שאינו לקוח" },
  "projects.manage": { group: "הגדרות", label: "להוסיף ולערוך פרויקטים" },
  "lists.manage": { group: "הגדרות", label: "לערוך רשימות: מקורות הגעה, סיבות ל״לא רלוונטי״, שמות סטטוסים, ומי נפגש עם הלקוחות" },
  "settings.manage": { group: "הגדרות", label: "חיבורים ומפתחות לקליטת לידים" },
  "users.manage": { group: "משתמשים", label: "להוסיף, לערוך, להשבית ולמחוק משתמשים" },
  "roles.manage": { group: "משתמשים", label: "לקבוע מה כל תפקיד יכול לעשות" },
  "audit.view": { group: "משתמשים", label: "לראות את יומן הפעולות" },
  "archive.manage": { group: "משתמשים", label: "הארכיון: לראות את מה שהועבר אליו, ולהעביר אליו" },
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export function isPermission(p: string): p is Permission {
  return Object.prototype.hasOwnProperty.call(PERMISSIONS, p);
}

export type BuiltInRoleKey = "admin" | "manager" | "agent";

export const BUILT_IN_ROLES: Record<BuiltInRoleKey, { name: string; description: string; locked: boolean; permissions: Permission[] }> = {
  admin: {
    name: "מנהל מערכת",
    description: "גישה מלאה, כולל משתמשים, הרשאות והגדרות",
    locked: true,
    permissions: ALL_PERMISSIONS,
  },
  manager: {
    name: "מנהל מכירות",
    description: "רואה הכול ומחלק לקוחות, בלי ניהול משתמשים והגדרות",
    locked: false,
    permissions: [
      "leads.view_all",
      "leads.create",
      "leads.edit",
      "leads.assign",
      "leads.transfer",
      "leads.bulk",
      "leads.export",
      "meetings.manage_all",
      "tasks.assign",
      "tasks.give",
      "reports.view",
      "hours.manage",
      "projects.manage",
      "lists.manage",
      "whatsapp.chat",
      "whatsapp.templates",
    ],
  },
  agent: {
    name: "סוכן",
    description: "עובד עם לקוחות, פגישות ומשימות",
    locked: false,
    permissions: ["leads.view_all", "leads.create", "leads.edit", "leads.transfer", "tasks.give", "whatsapp.chat", "whatsapp.templates"],
  },
};

export type RoleLike = { locked: boolean; permissions: string[] };

/**
 * Only the system administrators have these: they cannot be given to any other role. Among them, WhatsApp to many
 * clients at once, both ways: the administrators use it for marketing, everyone else writes to one client at a time.
 */
export const ADMIN_ONLY: Permission[] = ["archive.manage", "leads.bulk_message", "whatsapp.send"];

/** The admin role always has everything, even permissions added in a later version. */
export function rolePermissions(role: RoleLike): Set<Permission> {
  if (role.locked) return new Set(ALL_PERMISSIONS);
  return new Set(role.permissions.filter((p): p is Permission => isPermission(p) && !ADMIN_ONLY.includes(p)));
}

/** A person may only hand out what they have themselves. */
export function canGrant(actor: Set<Permission>, target: Set<Permission>): boolean {
  for (const p of target) if (!actor.has(p)) return false;
  return true;
}

export type PermissionItem = { key: Permission; label: string; adminOnly?: true };

/** Every permission by group. What only the system administrators have is shown, but cannot be given to another role. */
export function permissionGroups(): { group: string; items: PermissionItem[] }[] {
  const groups: { group: string; items: PermissionItem[] }[] = [];
  for (const key of ALL_PERMISSIONS) {
    const { group, label } = PERMISSIONS[key];
    let g = groups.find((x) => x.group === group);
    if (!g) groups.push((g = { group, items: [] }));
    g.items.push(ADMIN_ONLY.includes(key) ? { key, label, adminOnly: true } : { key, label });
  }
  return groups;
}
