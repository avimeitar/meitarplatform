export const metadata = { title: "מדיניות פרטיות" };

/** Public: the privacy policy that Meta asks for (in Hebrew, and in English for Meta's reviewers). */
export default function PrivacyPage() {
  return (
    <main className="legal" dir="rtl">
      <h1>מדיניות פרטיות: מערכת הלקוחות של קבוצת מיתר</h1>
      <p>המערכת משמשת את קבוצת מיתר נדל״ן והשקעות לניהול פניות של לקוחות שהתעניינו בפרויקטים שלה.</p>
      <h2>איזה מידע נאסף</h2>
      <p>שם, טלפון, אימייל ותשובות לשאלות בטופס, כשאדם ממלא טופס לידים (כולל טפסי לידים בפייסבוק ובאינסטגרם) או פונה אלינו. בנוסף נשמרים פרטי הקמפיין או הטופס שממנו הגיעה הפנייה.</p>
      <h2>למה</h2>
      <p>כדי לחזור לפונים, לתאם פגישות ולטפל בפנייה. המידע לא נמכר. מלבד הדיווח ל-Meta שמתואר כאן למטה, הוא לא מועבר לאחרים, ומשמש רק את קבוצת מיתר.</p>
      <h2>מה נשלח ל-Meta (פייסבוק ואינסטגרם)</h2>
      <p>
        כשפנייה הגיעה מטופס לידים בפייסבוק או באינסטגרם, המערכת מעדכנת את Meta בשלבי הטיפול בה (למשל: נוצר קשר, נקבעה פגישה, נחתמה עסקה), יחד עם מספר הליד ש-Meta נתנה לפנייה,
        והטלפון והאימייל בצורה מוצפנת חד-כיוונית (hash). כך Meta יכולה להציג את המודעות של קבוצת מיתר לאנשים שמתאימים להן. Meta משתמשת במידע הזה לפי התנאים העסקיים שלה. הערות,
        שיחות ושאר פרטי הטיפול לא נשלחים.
      </p>
      <h2>איך הוא נשמר</h2>
      <p>במסד נתונים מאובטח, עם גישה לעובדי קבוצת מיתר בלבד, לפי הרשאות. גישה לפייסבוק נשמרת מוצפנת, ומשמשת לקריאת לידים מטפסי הלידים ולניהול הקמפיינים של קבוצת מיתר.</p>
      <h2>מחיקת מידע</h2>
      <p>
        אפשר לבקש לעיין במידע או למחוק אותו. ההוראות בעמוד <a href="/data-deletion">מחיקת מידע</a>.
      </p>
      <hr />
      <section dir="ltr" lang="en">
        <h2>Privacy policy (English)</h2>
        <p>
          This system is used by Meitar Group (Meitar Real Estate &amp; Investments) to manage inquiries from people interested in its projects. When someone fills out a lead form,
          including Facebook and Instagram Lead Ads forms, we collect the details they submit (name, phone, email and form answers) and the campaign or form it came from.
        </p>
        <p>
          The data is used only to contact the person about their inquiry and to schedule meetings. It is not sold, and apart from the reporting to Meta described below it is not
          shared with third parties. It is stored in a secured database accessible only to Meitar Group staff, by role. Facebook access tokens are stored encrypted and are used to
          read leads from Lead Ads forms and to manage Meitar Group&apos;s own ad campaigns.
        </p>
        <p>
          For inquiries that came from Facebook or Instagram Lead Ads, the system reports to Meta how the inquiry progressed (for example: contacted, meeting scheduled, deal closed),
          together with the lead ID Meta assigned and the phone number and email in hashed (one-way encrypted) form, so that Meta can measure and improve the delivery of Meitar
          Group&apos;s ads (Conversions API). Meta processes this data under its Business Tools Terms. Notes, calls and other handling details are not sent.
        </p>
        <p>
          To access or delete your data, see <a href="/data-deletion">data deletion instructions</a>.
        </p>
      </section>
    </main>
  );
}
