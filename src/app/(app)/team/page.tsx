import { TEAM_COLUMNS, TeamTable } from "@/components/crm/TeamTable";
import { ColumnPicker } from "@/components/ui/ColumnPicker";
import { hiddenColumns } from "@/lib/columns";
import { teamToday } from "@/lib/crm/team";
import { redirect } from "next/navigation";
import { isManagement, requirePageUser } from "@/lib/session";

export const metadata = { title: "נציגים" };

export default async function TeamPage() {
  // system administrators only: active time and breaks are not for sales managers or agents
  if (!isManagement(await requirePageUser())) redirect("/denied");
  const rows = await teamToday();
  return (
    <section>
      <div className="page-head">
        <div>
          <h1>נציגים</h1>
          <p className="sub">כל הנציגים ומה קורה אצל כל אחד היום. לחיצה על שם פותחת את כל הנתונים שלו. לחיצה על מספר פותחת את הלקוחות או המשימות שמאחוריו.</p>
        </div>
      </div>
      <div className="cols-bar">
        <ColumnPicker table="team" columns={TEAM_COLUMNS} hidden={await hiddenColumns("team")} />
      </div>
      <div className="panel">
        <TeamTable rows={rows} />
      </div>
    </section>
  );
}
