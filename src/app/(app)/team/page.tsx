import { TeamTable } from "@/components/crm/TeamTable";
import { teamToday } from "@/lib/crm/team";
import { requirePageUser } from "@/lib/session";

export const metadata = { title: "נציגים" };

export default async function TeamPage() {
  await requirePageUser("reports.view");
  const rows = await teamToday();
  return (
    <section>
      <div className="page-head">
        <div>
          <h1>נציגים</h1>
          <p className="sub">כל הנציגים ומה קורה אצל כל אחד היום. לחיצה על שם פותחת את כל הנתונים שלו. לחיצה על מספר פותחת את הלקוחות או המשימות שמאחוריו.</p>
        </div>
      </div>
      <div className="panel">
        <TeamTable rows={rows} />
      </div>
    </section>
  );
}
