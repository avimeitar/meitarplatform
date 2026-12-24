import { prisma } from "./db";

export type AuditInput = {
  actorId?: string | null;
  actorName?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  meta?: Record<string, unknown> | null;
  ip?: string | null;
};

export async function audit(e: AuditInput): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: e.actorId ?? null,
        actorName: e.actorName ?? null,
        action: e.action,
        targetType: e.targetType ?? null,
        targetId: e.targetId ?? null,
        targetName: e.targetName ?? null,
        meta: (e.meta ?? undefined) as never,
        ip: e.ip ?? null,
      },
    });
  } catch (err) {
    console.error("[audit] could not write", e.action, err);
  }
}

export const AUDIT_LABELS: Record<string, string> = {
  "auth.login": "כניסה למערכת",
  "auth.login_trusted": "כניסה ממכשיר מוכר",
  "auth.login_failed": "ניסיון כניסה שנכשל",
  "auth.blocked_inactive": "ניסיון כניסה של חשבון לא פעיל",
  "auth.otp_sent": "נשלח קוד כניסה",
  "auth.otp_failed": "הוקלד קוד שגוי",
  "auth.otp_limit": "נחסמה שליחת קוד (יותר מדי בקשות)",
  "auth.otp_error": "שליחת הקוד נכשלה",
  "auth.reset_requested": "בקשה לאיפוס סיסמה",
  "auth.reset_done": "איפוס סיסמה",
  "auth.password_set": "קביעת סיסמה מקישור",
  "auth.password_changed": "החלפת סיסמה",
  "auth.logout": "יציאה מהמערכת",
  "user.create": "הוספת משתמש",
  "user.update": "עדכון פרטי משתמש",
  "user.role": "שינוי תפקיד",
  "user.deactivate": "השבתת משתמש",
  "user.activate": "החזרת משתמש לפעילות",
  "user.delete": "מחיקת משתמש",
  "user.invite": "שליחת קישור כניסה",
  "user.sessions_revoked": "ניתוק מכל המכשירים",
  "role.create": "יצירת תפקיד",
  "role.update": "שינוי הרשאות של תפקיד",
  "role.delete": "מחיקת תפקיד",
  "lead.delete": "מחיקת לקוח",
  "lead.export": "ייצוא לקוחות",
  "lead.import": "ייבוא לקוחות מקובץ",
  "meeting.import": "ייבוא פגישות מקובץ",
  "fireberry.token": "חיבור לפיירברי (טוקן)",
  "fireberry.copy": "העתקת משימות ופגישות מפיירברי",
  "tax.key": "החזרי מס: כתובת קליטה חדשה",
  "tax.import": "החזרי מס: ייבוא לידים מקובץ",
  "tax.owners": "החזרי מס: מי רואה",
  "tax.meta": "החזרי מס: חשבון המודעות בפייסבוק",
  "tax.delete": "החזרי מס: מחיקת ליד",
  "hours.device_added": "הגדרת חתימה בטלפון לשעות עבודה",
  "hours.device_removed": "הסרת טלפון מחתימת שעות העבודה",
  "hours.corrected": "תיקון שעות עבודה",
  "hours.export": "ייצוא שעות עבודה לשכר",
  "settings.lists": "עריכת רשימות והגדרות",
  "lead.bulk_assign": "העברת כמה לקוחות",
  "apikey.create": "יצירת מפתח לקליטת לידים",
  "apikey.revoke": "ביטול מפתח לקליטת לידים",
  "apikey.source_code": "שם למספר מקור",
  "archive.run": "העברה לארכיון",
  "archive.export": "ייצוא מהארכיון",
  "backup.download": "הורדת גיבוי מלא",
  "meta.connect": "חיבור עמוד פייסבוק ללידים",
  "meta.disconnect": "ניתוק עמוד פייסבוק",
  "meta.invite": "קישור חיבור פייסבוק לספק",
  "project.create": "הוספת פרויקט",
  "project.update": "עדכון פרויקט",
  "settings.require_code": "שינוי חובת קוד בכניסה",
  "settings.lock": "נעילה או פתיחה של הכניסה למשתמשים",
  "auth.blocked_locked": "ניסיון כניסה כשהכניסה נעולה",
  "whatsapp.template_submit": "הגשת תבנית וואטסאפ לאישור Meta",
  "whatsapp.template_delete": "מחיקת תבנית וואטסאפ",
  "whatsapp.broadcast_confirm": "אישור דיוור וואטסאפ",
  "whatsapp.broadcast_pause": "עצירת דיוור וואטסאפ",
  "whatsapp.broadcast_resume": "המשך דיוור וואטסאפ",
  "whatsapp.broadcast_cancel": "ביטול דיוור וואטסאפ",
  "whatsapp.rules": "שינוי כללי הדיוורים בוואטסאפ",
  "whatsapp.optout": "סימון או ביטול הסרה מדיוורים",
  "whatsapp.broadcast_export": "ייצוא דוח דיוור לאקסל",
};

export function maskPhone(p: string | null | undefined): string {
  if (!p) return "";
  return p.length > 6 ? `${p.slice(0, 5)}…${p.slice(-3)}` : p;
}
